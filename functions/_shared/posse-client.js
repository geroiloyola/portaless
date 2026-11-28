// Pure POSSE client for AT Protocol (Bluesky) and Mastodon.
// Includes fail-closed SSRF origin validation, UTF-8 byte-offset facet
// calculation, and injectable `fetchImpl` for unit testing.

const DEFAULT_BSKY_PDS = "https://bsky.social";
const BSKY_MAX_CHARS = 300;
const MASTODON_MAX_CHARS = 500;
const enc = new TextEncoder();

function isPrivateIpv4(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const octets = m.slice(1).map(Number);
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  return false;
}

function isPrivateIpv6(rawHost) {
  const host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host.includes(":")) return false;
  if (host === "::" || host === "::1") return true;
  if (host.startsWith("::ffff:")) {
    const v4 = host.slice("::ffff:".length);
    if (isPrivateIpv4(v4)) return true;
  }
  // fc00::/7 (unique local: fc.. or fd..) and fe80::/10 (link-local: fe80..febf)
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

/**
 * Fail-closed SSRF guard for PDS / Mastodon instance origins.
 * Requires https://, rejects embedded credentials, localhost, .local,
 * private/loopback/link-local IPv4 and IPv6 addresses.
 */
export function validatePublicHttpsOrigin(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    return null;
  }
  if (isPrivateIpv4(hostname) || isPrivateIpv6(hostname)) {
    return null;
  }
  return parsed.origin;
}

function truncateText(text, maxLen) {
  const chars = Array.from(text);
  if (chars.length <= maxLen) return text;
  return `${chars.slice(0, Math.max(0, maxLen - 1)).join("")}…`;
}

export function formatBlueskyPostRecord(post, canonicalUrl) {
  const title = String(post?.title || "").trim();
  const excerpt = String(post?.description || post?.excerpt || "").trim();
  const footer = `\n\n${canonicalUrl}`;
  const maxBodyChars = Math.max(20, BSKY_MAX_CHARS - Array.from(footer).length);
  const rawBody = excerpt ? `${title}\n\n${excerpt}` : title;
  const body = truncateText(rawBody, maxBodyChars);
  const text = `${body}${footer}`;

  const byteStart = enc.encode(body + "\n\n").length;
  const byteEnd = byteStart + enc.encode(canonicalUrl).length;

  return {
    $type: "app.bsky.feed.post",
    text,
    createdAt: new Date().toISOString(),
    facets: [
      {
        index: { byteStart, byteEnd },
        features: [
          {
            $type: "app.bsky.richtext.facet#link",
            uri: canonicalUrl,
          },
        ],
      },
    ],
  };
}

export function formatMastodonStatusPayload(post, canonicalUrl) {
  const title = String(post?.title || "").trim();
  const excerpt = String(post?.description || post?.excerpt || "").trim();
  const flairTags = Array.isArray(post?.flairs)
    ? post.flairs
        .map((f) =>
          String(f)
            .trim()
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-zA-Z0-9_]/g, "")
        )
        .filter(Boolean)
        .slice(0, 4)
        .map((t) => `#${t}`)
    : [];
  const tagsLine = flairTags.length > 0 ? `${flairTags.join(" ")} #portaless` : "#portaless";
  const footer = `\n\n${canonicalUrl}\n\n${tagsLine}`;
  const maxBodyChars = Math.max(20, MASTODON_MAX_CHARS - Array.from(footer).length);
  const rawBody = excerpt ? `${title}\n\n${excerpt}` : title;
  const status = `${truncateText(rawBody, maxBodyChars)}${footer}`;

  return {
    status,
    visibility: "public",
  };
}

export class PosseUpstreamError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.name = "PosseUpstreamError";
    this.code = code;
    this.status = status;
  }
}

export async function publishToAtProto({
  pdsUrl = DEFAULT_BSKY_PDS,
  identifier,
  appPassword,
  post,
  canonicalUrl,
  fetchImpl = fetch,
}) {
  const origin = validatePublicHttpsOrigin(pdsUrl || DEFAULT_BSKY_PDS);
  if (!origin) {
    throw new PosseUpstreamError("INVALID_ORIGIN", "URL de PDS AT Protocol inválida o bloqueada por política anti-SSRF.", 400);
  }
  if (!identifier || !appPassword) {
    throw new PosseUpstreamError("NOT_CONFIGURED", "Faltan credenciales de AT Protocol.", 400);
  }

  const sessionRes = await fetchImpl(`${origin}/xrpc/com.atproto.server.createSession`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identifier, password: appPassword }),
  });
  if (!sessionRes.ok) {
    throw new PosseUpstreamError(
      "UPSTREAM_ERROR",
      `AT Protocol createSession falló (HTTP ${sessionRes.status}).`,
      502
    );
  }
  const session = await sessionRes.json();
  const accessJwt = session?.accessJwt;
  const did = session?.did;
  const handle = session?.handle || identifier;
  if (!accessJwt || !did) {
    throw new PosseUpstreamError("UPSTREAM_ERROR", "Respuesta inválida de createSession en AT Protocol.", 502);
  }

  const record = formatBlueskyPostRecord(post, canonicalUrl);
  const createRes = await fetchImpl(`${origin}/xrpc/com.atproto.repo.createRecord`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${accessJwt}`,
    },
    body: JSON.stringify({
      repo: did,
      collection: "app.bsky.feed.post",
      record,
    }),
  });
  if (!createRes.ok) {
    throw new PosseUpstreamError(
      "UPSTREAM_ERROR",
      `AT Protocol createRecord falló (HTTP ${createRes.status}).`,
      502
    );
  }
  const created = await createRes.json();
  const remoteUri = String(created?.uri || "");
  if (!remoteUri) {
    throw new PosseUpstreamError("UPSTREAM_ERROR", "createRecord no devolvió URI.", 502);
  }
  const rkey = remoteUri.split("/").pop() || "";
  const remoteUrl = `https://bsky.app/profile/${encodeURIComponent(handle)}/post/${encodeURIComponent(rkey)}`;
  return { remoteUri, remoteUrl };
}

export async function publishToMastodon({
  instanceUrl,
  accessToken,
  post,
  canonicalUrl,
  idempotencyKey,
  fetchImpl = fetch,
}) {
  const origin = validatePublicHttpsOrigin(instanceUrl);
  if (!origin) {
    throw new PosseUpstreamError("INVALID_ORIGIN", "URL de instancia Mastodon inválida o bloqueada por política anti-SSRF.", 400);
  }
  if (!accessToken) {
    throw new PosseUpstreamError("NOT_CONFIGURED", "Faltan credenciales de Mastodon.", 400);
  }

  const payload = formatMastodonStatusPayload(post, canonicalUrl);
  const res = await fetchImpl(`${origin}/api/v1/statuses`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${accessToken}`,
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new PosseUpstreamError(
      "UPSTREAM_ERROR",
      `Mastodon POST /api/v1/statuses falló (HTTP ${res.status}).`,
      502
    );
  }
  const data = await res.json();
  const remoteUrl = String(data?.url || "");
  const remoteUri = String(data?.uri || remoteUrl || "");
  if (!remoteUrl) {
    throw new PosseUpstreamError("UPSTREAM_ERROR", "Mastodon no devolvió URL del estado.", 502);
  }
  return { remoteUri, remoteUrl };
}
