// Mode 2 (Node Mode) Dual-Repo API Bridge & Return Webhook Verifier.
// Zero external dependencies. Runs the Sanitizer Gate (`exportPublicProjection`)
// before any HTTP call, enforces anti-SSRF on targetUrl, reads `pk_live_*`
// exclusively from env (never CLI args, never logged), and verifies return
// webhooks with constant-time HMAC-SHA256 + timestamp window + replay store.

import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  exportPublicProjection,
  splitFrontmatterDocument,
} from "./public-projection-core.mjs";

const MAX_URL_LENGTH = 2048;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RETRIES = 2; // 1 initial attempt + 2 retries on 5xx/network
const DEFAULT_RETRY_DELAY_MS = 100;
const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,119}$/;

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa",
  ".invalid",
];

const BLOCKED_IPV4_RANGES = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function ipv4ToInt(address) {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

function inIpv4Range(value, base, bits) {
  const baseValue = ipv4ToInt(base);
  if (baseValue === null) return false;
  const size = 2 ** (32 - bits);
  const start = Math.floor(baseValue / size) * size;
  return value >= start && value < start + size;
}

function isBlockedIpv4(address) {
  const value = ipv4ToInt(address);
  if (value === null) return false;
  return BLOCKED_IPV4_RANGES.some(([base, bits]) => inIpv4Range(value, base, bits));
}

function parseIpv6(address) {
  let text = String(address ?? "")
    .toLowerCase()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split("%")[0];
  if (!text.includes(":")) return null;
  const embedded = text.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (embedded) {
    const value = ipv4ToInt(embedded[2]);
    if (value === null) return null;
    text = `${embedded[1]}${(value >>> 16).toString(16)}:${(value & 0xffff).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array(missing).fill("0"), ...tail];
  if (groups.length !== 8) return null;
  const values = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    values.push(Number.parseInt(group, 16));
  }
  return values;
}

function ipv4FromGroups(high, low) {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

function isBlockedIpv6(address) {
  const groups = parseIpv6(address);
  if (!groups) return true; // fail closed on unparseable IPv6
  const first = groups[0];
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return isBlockedIpv4(ipv4FromGroups(groups[6], groups[7]));
  }
  if (groups.slice(0, 6).every((g) => g === 0)) {
    return isBlockedIpv4(ipv4FromGroups(groups[6], groups[7]));
  }
  // NAT64: 64:ff9b::/96 and 64:ff9b:1::/48
  if (first === 0x64 && groups[1] === 0xff9b) {
    if (groups[2] === 0x1) return true;
    if (groups.slice(2, 6).every((g) => g === 0)) {
      return isBlockedIpv4(ipv4FromGroups(groups[6], groups[7]));
    }
  }
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8
  return false;
}

function isLocalLoopbackHostname(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
}

/**
 * Validates target node base URL (fail-closed anti-SSRF aligned with url-guard.js).
 * Only permits `http://localhost` / `http://127.0.0.1` / `http://[::1]` when `allowLocalHttp` is true.
 */
export function validateTargetApiUrl(rawUrl, { allowLocalHttp = false } = {}) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new Error("Invalid target URL: empty_url");
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > MAX_URL_LENGTH) {
    throw new Error("Invalid target URL: url_too_long");
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid target URL: malformed_url");
  }

  if (parsed.username || parsed.password) {
    throw new Error("Invalid target URL: url_has_credentials");
  }
  if (!parsed.hostname) {
    throw new Error("Invalid target URL: missing_host");
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "");

  if (parsed.protocol === "http:") {
    if (!(allowLocalHttp && isLocalLoopbackHostname(hostname))) {
      throw new Error("Invalid target URL: insecure_scheme");
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Invalid target URL: insecure_scheme");
  }

  if (/^(0x[0-9a-f]+|\d+)$/i.test(hostname)) {
    throw new Error("Invalid target URL: private_address");
  }

  if (hostname.startsWith("[") || hostname.includes(":")) {
    if (isBlockedIpv6(hostname)) {
      throw new Error("Invalid target URL: private_address");
    }
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) {
    if (isBlockedIpv4(hostname)) {
      throw new Error("Invalid target URL: private_address");
    }
  } else {
    if (BLOCKED_HOSTNAMES.has(hostname)) {
      throw new Error("Invalid target URL: internal_hostname");
    }
    if (BLOCKED_HOST_SUFFIXES.some((s) => hostname.endsWith(s))) {
      throw new Error("Invalid target URL: internal_hostname");
    }
    if (!hostname.includes(".")) {
      throw new Error("Invalid target URL: internal_hostname");
    }
  }

  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

export function resolveApiKeyFromEnv(env = process.env) {
  const raw = env?.PORTALESS_PUBLIC_API_KEY;
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error("Missing PORTALESS_PUBLIC_API_KEY environment variable");
  }
  const key = raw.trim();
  if (!key.startsWith("pk_live_") || key.length < 12 || /\s/.test(key)) {
    throw new Error("Invalid PORTALESS_PUBLIC_API_KEY format (expected pk_live_* token)");
  }
  return key;
}

export function redactSecrets(message, apiKey = "") {
  let out = String(message ?? "");
  if (apiKey) {
    out = out.split(apiKey).join("[REDACTED_API_KEY]");
  }
  return out.replace(/\bpk_live_[A-Za-z0-9._-]+\b/g, "[REDACTED_API_KEY]");
}

function isSyncableMarkdownPath(relPath) {
  return (
    (relPath.startsWith("src/content/") || /^site-profiles\/[^/]+\/posts\//i.test(relPath)) &&
    /\.(?:md|mdx)$/i.test(relPath)
  );
}

function relPathToSlug(relPath) {
  const withoutPrefix = relPath
    .replace(/^src\/content\/posts\//i, "")
    .replace(/^src\/content\//i, "")
    .replace(/^site-profiles\/[^/]+\/posts\//i, "")
    .replace(/\.(?:md|mdx)$/i, "");
  const slug = withoutPrefix
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
  if (!SLUG_RE.test(slug)) {
    throw new Error(`Cannot derive valid Content API slug from "${relPath}"`);
  }
  return slug;
}

function buildContentApiPayload(relPath, rawContent, nowIso) {
  const { frontmatter, body } = splitFrontmatterDocument(rawContent, relPath);
  const slug = relPathToSlug(relPath);
  const title =
    typeof frontmatter.title === "string" && frontmatter.title.trim().length > 0
      ? frontmatter.title.trim().slice(0, 200)
      : slug;
  const description =
    typeof frontmatter.description === "string" ? frontmatter.description.slice(0, 500) : "";
  const lang = frontmatter.lang === "en" || frontmatter.lang === "es" ? frontmatter.lang : "es";

  let flairs = [];
  if (Array.isArray(frontmatter.flairs)) {
    flairs = frontmatter.flairs
      .filter((f) => typeof f === "string" && f.trim().length > 0)
      .map((f) => f.trim().slice(0, 60))
      .slice(0, 20);
  } else if (typeof frontmatter.flair === "string" && frontmatter.flair.trim().length > 0) {
    flairs = [frontmatter.flair.trim().slice(0, 60)];
  }

  let pubDate = nowIso;
  if (frontmatter.pubDate !== undefined && frontmatter.pubDate !== null) {
    const parsedTs = Date.parse(String(frontmatter.pubDate));
    if (Number.isFinite(parsedTs)) {
      pubDate = new Date(parsedTs).toISOString();
    }
  }

  return {
    slug,
    title,
    description,
    body,
    lang,
    status: "published",
    flairs,
    pubDate,
  };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchWithRetry(fetchImpl, url, init, { apiKey, timeoutMs, maxRetries, retryDelayMs }) {
  let attempt = 0;
  let lastError = null;
  let lastStatus = null;

  while (attempt <= maxRetries) {
    attempt += 1;
    try {
      const response = await fetchImpl(url, {
        ...init,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      lastStatus = response.status;
      if (response.status >= 500 && response.status <= 599 && attempt <= maxRetries) {
        await sleep(retryDelayMs);
        continue;
      }
      return { response, attempts: attempt };
    } catch (err) {
      lastError = redactSecrets(err instanceof Error ? err.message : String(err), apiKey);
      if (attempt <= maxRetries) {
        await sleep(retryDelayMs);
        continue;
      }
    }
  }

  throw new Error(
    `Content API request failed after ${attempt} attempts (${lastStatus ?? lastError ?? "network_error"})`
  );
}

const MAX_RECONCILE_PAGES = 20;

async function listRemotePublishedItems(
  fetchImpl,
  baseUrl,
  headers,
  retryCfg
) {
  const items = [];
  let cursor = "0";
  for (let page = 0; page < MAX_RECONCILE_PAGES; page += 1) {
    const listUrl = `${baseUrl}/api/v1/content?limit=50&cursor=${encodeURIComponent(cursor)}`;
    const res = await fetchWithRetry(fetchImpl, listUrl, { method: "GET", headers }, retryCfg);
    if (res.response.status < 200 || res.response.status >= 300) {
      throw new Error(
        redactSecrets(
          `Content API GET failed during unpublish reconciliation with HTTP ${res.response.status}`,
          retryCfg.apiKey
        )
      );
    }
    let data;
    try {
      data = await res.response.json();
    } catch {
      throw new Error("Content API GET returned invalid JSON during unpublish reconciliation");
    }
    const batch = Array.isArray(data?.items) ? data.items : [];
    items.push(...batch);
    if (!data?.hasMore || !data?.nextCursor || String(data.nextCursor) === cursor) {
      break;
    }
    cursor = String(data.nextCursor);
  }
  return items;
}

/**
 * Runs the Sanitizer Gate and syncs sanitized published content to a remote
 * Portaless node via Content API v1 (`POST /api/v1/content` / `PUT /api/v1/content/:slug`),
 * and cleanly unpublishes remote slugs that are no longer in the projected set.
 */
export async function syncPublicToApi(options = {}) {
  const sourceDir = options.sourceDir ?? process.cwd();
  const dryRun = Boolean(options.dryRun);
  const allowLocalHttp = Boolean(options.allowLocalHttp);
  const reconcileUnpublish = options.reconcileUnpublish !== false;
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const maxRetries =
    options.maxRetries !== undefined ? Math.max(0, Number(options.maxRetries)) : DEFAULT_MAX_RETRIES;
  const retryDelayMs =
    options.retryDelayMs !== undefined ? Math.max(0, Number(options.retryDelayMs)) : DEFAULT_RETRY_DELAY_MS;

  const rawTargetUrl = options.targetUrl ?? env?.PORTALESS_PUBLIC_API_URL;
  const baseUrl = validateTargetApiUrl(rawTargetUrl, { allowLocalHttp });
  const apiKey = resolveApiKeyFromEnv(env);

  if (typeof fetchImpl !== "function") {
    throw new Error("No fetch implementation available");
  }

  const stagingDir = dryRun ? null : mkdtempSync(join(tmpdir(), "portaless-api-sync-"));
  try {
    const projection = await exportPublicProjection({
      sourceDir,
      outDir: stagingDir ?? undefined,
      dryRun,
      clean: !dryRun,
      now: options.now,
    });

    const contentEntries = projection.files.filter((f) => isSyncableMarkdownPath(f.path));

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        targetUrl: baseUrl,
        now: projection.now,
        projectionSummary: projection.summary,
        dispatched: [],
        unpublished: [],
        counts: {
          planned: contentEntries.length,
          created: 0,
          updated: 0,
          unpublished: 0,
          failed: 0,
        },
      };
    }

    const dispatched = [];
    const unpublishedList = [];
    const projectedSlugs = new Set();
    let created = 0;
    let updated = 0;
    let unpublished = 0;

    const retryCfg = { apiKey, timeoutMs, maxRetries, retryDelayMs };
    const authHeaders = { authorization: `Bearer ${apiKey}` };
    const jsonHeaders = {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json; charset=utf-8",
    };

    for (const file of contentEntries) {
      const sanitizedRaw = readFileSync(join(stagingDir, file.path), "utf8");
      const payload = buildContentApiPayload(file.path, sanitizedRaw, projection.now);
      projectedSlugs.add(payload.slug);
      const serializedBody = JSON.stringify(payload);

      const postResult = await fetchWithRetry(
        fetchImpl,
        `${baseUrl}/api/v1/content`,
        { method: "POST", headers: jsonHeaders, body: serializedBody },
        retryCfg
      );

      if (postResult.response.status >= 200 && postResult.response.status < 300) {
        created += 1;
        dispatched.push({
          path: file.path,
          slug: payload.slug,
          method: "POST",
          status: postResult.response.status,
          attempts: postResult.attempts,
        });
        continue;
      }

      if (postResult.response.status === 409) {
        const putResult = await fetchWithRetry(
          fetchImpl,
          `${baseUrl}/api/v1/content/${encodeURIComponent(payload.slug)}`,
          { method: "PUT", headers: jsonHeaders, body: serializedBody },
          retryCfg
        );
        if (putResult.response.status >= 200 && putResult.response.status < 300) {
          updated += 1;
          dispatched.push({
            path: file.path,
            slug: payload.slug,
            method: "PUT",
            status: putResult.response.status,
            attempts: putResult.attempts,
          });
          continue;
        }
        throw new Error(
          redactSecrets(
            `Content API PUT failed for slug "${payload.slug}" with HTTP ${putResult.response.status}`,
            apiKey
          )
        );
      }

      throw new Error(
        redactSecrets(
          `Content API POST failed for slug "${payload.slug}" with HTTP ${postResult.response.status}`,
          apiKey
        )
      );
    }

    if (reconcileUnpublish) {
      const remotePublished = await listRemotePublishedItems(
        fetchImpl,
        baseUrl,
        authHeaders,
        retryCfg
      );
      const seenRemoteSlugs = new Set();
      for (const remote of remotePublished) {
        const slug = typeof remote?.slug === "string" ? remote.slug.trim().toLowerCase() : "";
        if (!slug || !SLUG_RE.test(slug) || seenRemoteSlugs.has(slug) || projectedSlugs.has(slug)) {
          continue;
        }
        if (remote.status !== undefined && remote.status !== "published") {
          continue;
        }
        seenRemoteSlugs.add(slug);

        const unpublishPayload = {
          slug,
          title:
            typeof remote.title === "string" && remote.title.trim().length > 0
              ? remote.title.trim().slice(0, 200)
              : slug,
          description: "",
          body: "",
          lang: remote.lang === "en" || remote.lang === "es" ? remote.lang : "es",
          status: "draft",
          flairs: [],
          pubDate:
            typeof remote.pubDate === "string" && Number.isFinite(Date.parse(remote.pubDate))
              ? remote.pubDate
              : projection.now,
        };

        const putResult = await fetchWithRetry(
          fetchImpl,
          `${baseUrl}/api/v1/content/${encodeURIComponent(slug)}`,
          { method: "PUT", headers: jsonHeaders, body: JSON.stringify(unpublishPayload) },
          retryCfg
        );

        if (putResult.response.status === 404) {
          continue;
        }
        if (putResult.response.status >= 200 && putResult.response.status < 300) {
          unpublished += 1;
          unpublishedList.push({
            slug,
            method: "PUT",
            status: putResult.response.status,
            attempts: putResult.attempts,
          });
          continue;
        }

        throw new Error(
          redactSecrets(
            `Content API unpublish PUT failed for slug "${slug}" with HTTP ${putResult.response.status}`,
            apiKey
          )
        );
      }
    }

    return {
      ok: true,
      dryRun: false,
      targetUrl: baseUrl,
      now: projection.now,
      projectionSummary: projection.summary,
      dispatched,
      unpublished: unpublishedList,
      counts: {
        planned: contentEntries.length,
        created,
        updated,
        unpublished,
        failed: 0,
      },
    };
  } finally {
    if (stagingDir) {
      rmSync(stagingDir, { recursive: true, force: true });
    }
  }
}

// ---------------------------------------------------------------------------
// Public -> Priv Return Webhook Verifier (HMAC-SHA256 + <=300s + anti-replay)
// ---------------------------------------------------------------------------

function readHeaderCaseInsensitive(headers, targetName) {
  if (!headers) return null;
  const lower = targetName.toLowerCase();
  if (typeof headers.get === "function") {
    return headers.get(lower) ?? headers.get(targetName) ?? null;
  }
  if (typeof headers === "object") {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) {
        return Array.isArray(v) ? String(v[0] ?? "") : v == null ? null : String(v);
      }
    }
  }
  return null;
}

/**
 * Verifies an incoming return webhook from Portaless Public (`Public -> Priv`)
 * fail-closed: validates `X-Portaless-Signature-256` (`sha256=<64 hex>`),
 * `X-Portaless-Timestamp` (strict integer within `toleranceSeconds`, default 300 s),
 * and `X-Portaless-Delivery` against `replayStore`.
 */
export function verifyPublicBridgeWebhook({
  secret,
  headers,
  rawBody,
  toleranceSeconds = DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  now = Date.now(),
  replayStore = null,
}) {
  if (typeof secret !== "string" || secret.length === 0) {
    return { ok: false, reason: "MISSING_WEBHOOK_SECRET" };
  }
  if (typeof rawBody !== "string" && !(rawBody instanceof Uint8Array)) {
    return { ok: false, reason: "INVALID_BODY" };
  }

  const signature = readHeaderCaseInsensitive(headers, "x-portaless-signature-256");
  const timestampRaw = readHeaderCaseInsensitive(headers, "x-portaless-timestamp");
  const deliveryId = readHeaderCaseInsensitive(headers, "x-portaless-delivery");
  const event = readHeaderCaseInsensitive(headers, "x-portaless-event");

  if (typeof signature !== "string" || !/^sha256=[0-9a-f]{64}$/i.test(signature.trim())) {
    return { ok: false, reason: "INVALID_SIGNATURE_FORMAT" };
  }
  if (typeof timestampRaw !== "string" || !/^\d{1,15}$/.test(timestampRaw)) {
    return { ok: false, reason: "INVALID_TIMESTAMP" };
  }

  const ts = Number(timestampRaw);
  if (!Number.isSafeInteger(ts) || ts <= 0) {
    return { ok: false, reason: "INVALID_TIMESTAMP" };
  }

  const nowSeconds = Math.floor(Number(now) / 1000);
  if (!Number.isFinite(nowSeconds) || Math.abs(nowSeconds - ts) > toleranceSeconds) {
    return { ok: false, reason: "TIMESTAMP_OUT_OF_WINDOW" };
  }

  if (typeof deliveryId !== "string" || deliveryId.length === 0) {
    return { ok: false, reason: "MISSING_DELIVERY_ID" };
  }
  if (deliveryId.length > 128 || deliveryId !== deliveryId.trim() || /[\x00-\x1f\x7f]/.test(deliveryId)) {
    return { ok: false, reason: "INVALID_DELIVERY_ID" };
  }
  const cleanDeliveryId = deliveryId;

  const bodyStr = typeof rawBody === "string" ? rawBody : Buffer.from(rawBody).toString("utf8");
  const expectedHex = createHmac("sha256", secret).update(`${ts}.${bodyStr}`).digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const receivedBuf = Buffer.from(signature.trim().slice("sha256=".length), "hex");

  if (expectedBuf.length !== receivedBuf.length || !timingSafeEqual(expectedBuf, receivedBuf)) {
    return { ok: false, reason: "INVALID_SIGNATURE" };
  }

  if (replayStore) {
    if (typeof replayStore.has === "function" && replayStore.has(cleanDeliveryId)) {
      return { ok: false, reason: "REPLAY_DETECTED", deliveryId: cleanDeliveryId };
    }
    if (typeof replayStore.mark === "function") {
      replayStore.mark(cleanDeliveryId);
    } else if (typeof replayStore.add === "function") {
      replayStore.add(cleanDeliveryId);
    }
  }

  return {
    ok: true,
    reason: "OK",
    deliveryId: cleanDeliveryId,
    timestamp: ts,
    event: event ? event.trim() : null,
  };
}
