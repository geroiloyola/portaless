// Pure W3C Webmention engine (incoming verification + outgoing discovery/delivery).
// Zero Node/functions imports so it stays compatible with Cloudflare Workers,
// Astro static builds, and public-export boundary checks.

export type WebmentionType = "mention" | "reply" | "like" | "repost";
export type WebmentionStatus = "pending" | "approved" | "rejected" | "spam";

const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 5000;
const MAX_SOURCE_BODY_BYTES = 512 * 1024; // 512 KiB
const MAX_OUTGOING_LINKS = 20;
const MAX_EXCERPT_LEN = 500;

function isPrivateIpv4(host: string): boolean {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const octets = m.slice(1).map(Number);
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateIpv6(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host.includes(":")) return false;
  if (host === "::" || host === "::1") return true;
  if (host.startsWith("::ffff:")) {
    const v4 = host.slice("::ffff:".length);
    if (isPrivateIpv4(v4)) return true;
  }
  const firstHex = host.split(":")[0];
  if (firstHex) {
    const val = parseInt(firstHex, 16);
    if (!Number.isNaN(val)) {
      if ((val & 0xfe00) === 0xfc00) return true; // fc00::/7
      if ((val & 0xffc0) === 0xfe80) return true; // fe80::/10
    }
  }
  return false;
}

export function validatePublicHttpsUrl(rawUrl: string): URL | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local")
  ) {
    return null;
  }
  if (isPrivateIpv4(hostname) || isPrivateIpv6(hostname)) return null;
  return parsed;
}

export function normalizeTargetKey(rawTarget: string, siteOrigin: string): { ok: true; targetUrl: string; targetKey: string } | { ok: false; error: string } {
  let targetParsed: URL;
  let originParsed: URL;
  try {
    originParsed = new URL(siteOrigin);
    targetParsed = new URL(rawTarget.trim(), originParsed.origin);
  } catch {
    return { ok: false, error: "target_invalid_url" };
  }

  if (targetParsed.origin.toLowerCase() !== originParsed.origin.toLowerCase()) {
    return { ok: false, error: "target_wrong_origin" };
  }
  if (targetParsed.protocol !== "https:" && targetParsed.protocol !== "http:") {
    return { ok: false, error: "target_invalid_protocol" };
  }

  let pathname = targetParsed.pathname || "/";
  if (!pathname.startsWith("/")) pathname = `/${pathname}`;
  if (pathname !== "/" && !pathname.endsWith("/") && !pathname.includes(".")) {
    pathname = `${pathname}/`;
  }
  targetParsed.pathname = pathname;
  targetParsed.hash = "";
  targetParsed.search = "";

  return {
    ok: true,
    targetUrl: targetParsed.toString(),
    targetKey: pathname,
  };
}

async function readResponseTextLimited(res: Response, maxBytes = MAX_SOURCE_BODY_BYTES): Promise<string> {
  if (!res.body || typeof res.body.getReader !== "function") {
    const text = await res.text();
    return text.slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - total;
      if (remaining <= 0) break;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

export async function safeFetchPublicHttps(
  initialUrl: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; response: Response; finalUrl: string } | { ok: false; error: string }> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const validated = validatePublicHttpsUrl(currentUrl);
    if (!validated) {
      return { ok: false, error: "ssrf_blocked" };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetchImpl(validated.toString(), {
        ...init,
        redirect: "manual",
        signal: controller.signal,
      });
    } catch {
      return { ok: false, error: "fetch_failed" };
    } finally {
      clearTimeout(timer);
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        return { ok: false, error: "redirect_missing_location" };
      }
      if (hop === MAX_REDIRECTS) {
        return { ok: false, error: "too_many_redirects" };
      }
      try {
        currentUrl = new URL(location, validated.toString()).toString();
      } catch {
        return { ok: false, error: "invalid_redirect_url" };
      }
      continue;
    }

    return { ok: true, response: res, finalUrl: validated.toString() };
  }
  return { ok: false, error: "too_many_redirects" };
}

function stripTagsAndEntities(html: string): string {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function urlsMatchTarget(candidateHref: string, baseUrl: string, targetUrl: string): boolean {
  try {
    const resolved = new URL(candidateHref.trim(), baseUrl);
    resolved.hash = "";
    const target = new URL(targetUrl);
    target.hash = "";

    const norm = (u: URL) => {
      const p = u.pathname === "/" ? "/" : u.pathname.replace(/\/+$/, "");
      return `${u.origin.toLowerCase()}${p}${u.search}`;
    };
    return norm(resolved) === norm(target);
  } catch {
    return false;
  }
}

function htmlLinksToTarget(html: string, sourceUrl: string, targetUrl: string): boolean {
  const attrRe = /\b(?:href|src)\s*=\s*(?:"([^"]{1,2048})"|'([^']{1,2048})'|([^\s>"']{1,2048}))/gi;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(html)) !== null) {
    const raw = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (!raw) continue;
    if (urlsMatchTarget(raw, sourceUrl, targetUrl)) {
      return true;
    }
  }
  return false;
}

function detectMentionType(html: string, targetUrl: string): WebmentionType {
  const tagRe = /<(?:a|link|data)\b[^>]{1,1024}>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[0];
    const hrefMatch = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const href = hrefMatch?.[1] ?? hrefMatch?.[2] ?? "";
    if (!href || !urlsMatchTarget(href, targetUrl, targetUrl)) {
      // Check also without exact base if relative didn't match
      if (!href.includes(new URL(targetUrl).pathname)) continue;
    }
    const classMatch = tag.match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const cls = (classMatch?.[1] ?? classMatch?.[2] ?? "").toLowerCase();
    if (cls.includes("u-like-of")) return "like";
    if (cls.includes("u-repost-of")) return "repost";
    if (cls.includes("u-in-reply-to")) return "reply";
  }
  return "mention";
}

function extractMetadata(html: string, sourceUrl: string): {
  authorName: string;
  authorUrl: string;
  excerpt: string;
} {
  let authorName = "";
  const pAuthorMatch = html.match(/class\s*=\s*["'][^"']*\bp-author\b[^"']*["'][^>]*>([\s\S]{1,400}?)<\/[a-z0-9]+>/i);
  if (pAuthorMatch) {
    authorName = stripTagsAndEntities(pAuthorMatch[1]).slice(0, 100);
  }
  if (!authorName) {
    const titleMatch = html.match(/<title[^>]*>([\s\S]{1,200}?)<\/title>/i);
    if (titleMatch) {
      authorName = stripTagsAndEntities(titleMatch[1]).slice(0, 100);
    }
  }
  if (!authorName) {
    try {
      authorName = new URL(sourceUrl).hostname;
    } catch {
      authorName = "Sitio externo";
    }
  }

  let authorUrl = "";
  try {
    authorUrl = new URL(sourceUrl).origin;
  } catch {
    authorUrl = "";
  }

  let excerpt = "";
  const eContentMatch = html.match(/class\s*=\s*["'][^"']*\be-content\b[^"']*["'][^>]*>([\s\S]{1,4000}?)<\/(?:div|article|section|p)>/i);
  if (eContentMatch) {
    excerpt = stripTagsAndEntities(eContentMatch[1]).slice(0, MAX_EXCERPT_LEN);
  } else {
    const bodyMatch = html.match(/<body[^>]*>([\s\S]{1,6000})/i);
    excerpt = stripTagsAndEntities(bodyMatch ? bodyMatch[1] : html).slice(0, MAX_EXCERPT_LEN);
  }

  return { authorName, authorUrl, excerpt };
}

export type IncomingVerifyResult =
  | {
      ok: true;
      action: "upsert";
      sourceUrl: string;
      targetUrl: string;
      targetKey: string;
      mentionType: WebmentionType;
      authorName: string;
      authorUrl: string;
      excerpt: string;
    }
  | {
      ok: true;
      action: "delete";
      sourceUrl: string;
      targetUrl: string;
      targetKey: string;
    }
  | {
      ok: false;
      status: number;
      error: string;
    };

export async function verifyIncomingWebmention(input: {
  source: string;
  target: string;
  siteOrigin: string;
  fetchImpl?: typeof fetch;
}): Promise<IncomingVerifyResult> {
  const sourceParsed = validatePublicHttpsUrl(input.source);
  if (!sourceParsed) {
    return { ok: false, status: 400, error: "invalid_source_url" };
  }

  const targetNorm = normalizeTargetKey(input.target, input.siteOrigin);
  if (!targetNorm.ok) {
    return { ok: false, status: 400, error: targetNorm.error };
  }

  if (sourceParsed.toString().replace(/\/+$/, "") === targetNorm.targetUrl.replace(/\/+$/, "")) {
    return { ok: false, status: 400, error: "source_equals_target" };
  }

  const fetchRes = await safeFetchPublicHttps(
    sourceParsed.toString(),
    {
      method: "GET",
      headers: {
        accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
        "user-agent": "Portaless-Webmention/1.0",
      },
    },
    input.fetchImpl,
  );

  if (!fetchRes.ok) {
    return { ok: false, status: 400, error: fetchRes.error };
  }

  const { response, finalUrl } = fetchRes;
  if (response.status === 410) {
    return {
      ok: true,
      action: "delete",
      sourceUrl: sourceParsed.toString(),
      targetUrl: targetNorm.targetUrl,
      targetKey: targetNorm.targetKey,
    };
  }

  if (!response.ok) {
    return { ok: false, status: 400, error: `source_http_${response.status}` };
  }

  const html = await readResponseTextLimited(response, MAX_SOURCE_BODY_BYTES);
  if (!htmlLinksToTarget(html, finalUrl, targetNorm.targetUrl)) {
    return { ok: false, status: 400, error: "link_not_found" };
  }

  const mentionType = detectMentionType(html, targetNorm.targetUrl);
  const meta = extractMetadata(html, finalUrl);

  return {
    ok: true,
    action: "upsert",
    sourceUrl: sourceParsed.toString(),
    targetUrl: targetNorm.targetUrl,
    targetKey: targetNorm.targetKey,
    mentionType,
    authorName: meta.authorName,
    authorUrl: meta.authorUrl,
    excerpt: meta.excerpt,
  };
}

export function extractExternalLinks(
  markdownOrHtml: string,
  siteOrigin: string,
  maxLinks = MAX_OUTGOING_LINKS,
): string[] {
  let originHost = "";
  try {
    originHost = new URL(siteOrigin).origin.toLowerCase();
  } catch {
    originHost = "";
  }
  const urlRe = /https:\/\/[^\s<>"')\]]+/gi;
  const seen = new Set<string>();
  const matches = String(markdownOrHtml || "").match(urlRe) ?? [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?]+$/, "");
    const parsed = validatePublicHttpsUrl(cleaned);
    if (!parsed) continue;
    if (originHost && parsed.origin.toLowerCase() === originHost) continue;
    seen.add(parsed.toString());
    if (seen.size >= maxLinks) break;
  }
  return [...seen];
}

function parseLinkHeaderWebmention(headerValue: string, baseUrl: string): string | null {
  if (!headerValue) return null;
  const parts = headerValue.split(",");
  for (const part of parts) {
    const urlMatch = part.match(/<([^>]+)>/);
    if (!urlMatch) continue;
    const relMatch = part.match(/\brel\s*=\s*(?:"([^"]*)"|([^;\s]+))/i);
    const rels = (relMatch?.[1] ?? relMatch?.[2] ?? "").toLowerCase().split(/\s+/);
    if (rels.includes("webmention")) {
      try {
        const resolved = new URL(urlMatch[1].trim(), baseUrl).toString();
        return validatePublicHttpsUrl(resolved)?.toString() ?? null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function parseHtmlWebmentionEndpoint(html: string, baseUrl: string): string | null {
  const tagRe = /<(?:link|a)\b[^>]{1,1024}>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[0];
    const relMatch = tag.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/i);
    const relRaw = (relMatch?.[1] ?? relMatch?.[2] ?? relMatch?.[3] ?? "").toLowerCase();
    const rels = relRaw.split(/\s+/).filter(Boolean);
    if (!rels.includes("webmention")) continue;

    const hrefMatch = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/i);
    const href = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? "").trim();
    if (!href) continue;
    try {
      const resolved = new URL(href, baseUrl).toString();
      return validatePublicHttpsUrl(resolved)?.toString() ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

export async function discoverWebmentionEndpoint(
  targetUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const res = await safeFetchPublicHttps(
    targetUrl,
    {
      method: "GET",
      headers: {
        accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
        "user-agent": "Portaless-Webmention/1.0",
      },
    },
    fetchImpl,
  );
  if (!res.ok || !res.response.ok) return null;

  const linkHeader = res.response.headers.get("link") || "";
  const fromHeader = parseLinkHeaderWebmention(linkHeader, res.finalUrl);
  if (fromHeader) return fromHeader;

  const html = await readResponseTextLimited(res.response, MAX_SOURCE_BODY_BYTES);
  return parseHtmlWebmentionEndpoint(html, res.finalUrl);
}

export async function sendWebmention(input: {
  source: string;
  target: string;
  endpoint: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status: number; error?: string }> {
  const validEndpoint = validatePublicHttpsUrl(input.endpoint);
  if (!validEndpoint) {
    return { ok: false, status: 400, error: "ssrf_blocked" };
  }
  const body = new URLSearchParams({
    source: input.source,
    target: input.target,
  }).toString();

  const res = await safeFetchPublicHttps(
    validEndpoint.toString(),
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "user-agent": "Portaless-Webmention/1.0",
      },
      body,
    },
    input.fetchImpl,
  );
  if (!res.ok) {
    return { ok: false, status: 0, error: res.error };
  }
  return {
    ok: res.response.ok || res.response.status === 201 || res.response.status === 202,
    status: res.response.status,
  };
}

export async function sendOutgoingWebmentions(input: {
  sourceUrl: string;
  markdownOrHtml: string;
  siteOrigin: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  totalLinks: number;
  sent: Array<{ target: string; endpoint: string; status: number }>;
  skipped: Array<{ target: string; reason: string }>;
  failed: Array<{ target: string; endpoint?: string; status: number; error: string }>;
}> {
  const links = extractExternalLinks(input.markdownOrHtml, input.siteOrigin, MAX_OUTGOING_LINKS);
  const sent: Array<{ target: string; endpoint: string; status: number }> = [];
  const skipped: Array<{ target: string; reason: string }> = [];
  const failed: Array<{ target: string; endpoint?: string; status: number; error: string }> = [];

  for (const target of links) {
    const endpoint = await discoverWebmentionEndpoint(target, input.fetchImpl);
    if (!endpoint) {
      skipped.push({ target, reason: "no_webmention_endpoint" });
      continue;
    }
    const result = await sendWebmention({
      source: input.sourceUrl,
      target,
      endpoint,
      fetchImpl: input.fetchImpl,
    });
    if (result.ok) {
      sent.push({ target, endpoint, status: result.status });
    } else {
      failed.push({
        target,
        endpoint,
        status: result.status,
        error: result.error || `http_${result.status}`,
      });
    }
  }

  return {
    totalLinks: links.length,
    sent,
    skipped,
    failed,
  };
}
