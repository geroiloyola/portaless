// Admin-only Core Updates status API:
//   GET /admin/api/updates
//
// Security invariants:
//   - Strictly requires admin role (canManageNodeAdmin -> 401/403 fail-closed).
//   - Never executes shell commands (exec/spawn) or git pull.
//   - Anti-SSRF: only queries the fixed official upstream GitHub releases URL
//     (timeout <= 5s) with graceful degradation when offline or rate-limited.

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openSqlite } from "@portaless/sqlite-driver";
import { canManageNodeAdmin } from "../../../src/lib/rbac.ts";
import { compareSemver, isValidReleaseTag } from "../../../src/lib/core-upgrade.ts";
import { withSecurityHeaders } from "../../_shared/security-headers.js";

const DEFAULT_UPSTREAM_REPO = "geroiloyola/portaless";

// U3: in-memory, per-process/per-isolate cache for upstream release checks.
// Indexed by upstreamRepo; entries expire after UPDATES_CACHE_TTL_MS and only
// successful lookups are cached (errors are never cached).
export const UPDATES_CACHE_TTL_MS = 60_000;

const updatesCache = new Map(); // upstreamRepo -> { expiresAt: number, payload: object }

export function clearUpdatesCacheForTest() {
  updatesCache.clear();
}

function getCachedUpstream(upstreamRepo, now) {
  const entry = updatesCache.get(upstreamRepo);
  if (entry && now < entry.expiresAt) {
    return { hit: true, payload: entry.payload };
  }
  if (entry) updatesCache.delete(upstreamRepo);
  return { hit: false, payload: null };
}

function setCachedUpstream(upstreamRepo, now, payload) {
  updatesCache.set(upstreamRepo, { expiresAt: now + UPDATES_CACHE_TTL_MS, payload });
}

const FALLBACK_USER_OWNED = [
  "src/content/",
  "src/config/header.json",
  "public/images/",
  "public/uploads/",
  "CNAME",
  "astro.config.mjs",
  "astro.config.ts",
  "plugins/",
  ".env",
  ".env.*",
  "wrangler.toml",
  "wrangler.jsonc",
];

function json(body, status = 200, extraHeaders = {}) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        ...extraHeaders,
      },
    })
  );
}

async function readLocalMetadata() {
  let currentVersion = "0.1.0-rc.2";
  let corePathsCount = 16;
  let userOwnedPaths = FALLBACK_USER_OWNED;

  try {
    const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
    const pkgRaw = await readFile(join(root, "package.json"), "utf8");
    const pkg = JSON.parse(pkgRaw);
    if (typeof pkg?.version === "string" && pkg.version.trim()) {
      currentVersion = pkg.version.trim();
    }
    const manifestRaw = await readFile(join(root, "core-manifest.json"), "utf8");
    const manifest = JSON.parse(manifestRaw);
    if (Array.isArray(manifest?.corePaths)) corePathsCount = manifest.corePaths.length;
    if (Array.isArray(manifest?.userOwnedPaths)) userOwnedPaths = manifest.userOwnedPaths;
    if (typeof manifest?.appliedVersion === "string" && manifest.appliedVersion.trim() && !pkg?.version) {
      currentVersion = manifest.appliedVersion.trim();
    }
  } catch {
    // Graceful fallback in non-filesystem runtimes (e.g. Cloudflare Workers).
  }

  return { currentVersion, corePathsCount, userOwnedPaths };
}

async function readDbSchemaVersion(env) {
  if (env?.DB) {
    try {
      const row = await env.DB.prepare("SELECT MAX(version) AS v FROM schema_migrations").bind().first();
      const v = Number(row?.v ?? 0);
      return Number.isFinite(v) && v > 0 ? v : null;
    } catch {
      return null;
    }
  }

  if (env?.PORTALESS_SQLITE_PATH) {
    let db = null;
    try {
      db = await openSqlite(env.PORTALESS_SQLITE_PATH);
      const row = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get();
      const v = Number(row?.v ?? 0);
      return Number.isFinite(v) && v > 0 ? v : null;
    } catch {
      return null;
    } finally {
      db?.close?.();
    }
  }

  return null;
}

// U3: fetches the latest upstream release for a repo. Sends GITHUB_TOKEN as
// Bearer when configured, and falls back to the releases/latest redirect on
// 403/429 (rate limit) before giving up. Never throws.
async function fetchUpstreamRelease({ upstreamRepo, fetchImpl, token }) {
  const apiUrl = `https://api.github.com/repos/${upstreamRepo}/releases/latest`;
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": "portaless-admin-updates",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  try {
    const res = await fetchImpl(apiUrl, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(4500),
    });
    if (res.ok) {
      const payload = await res.json();
      const rawTag = typeof payload?.tag_name === "string" ? payload.tag_name.trim() : "";
      return {
        ok: true,
        latestVersion: isValidReleaseTag(rawTag) ? rawTag.replace(/^v/, "") : null,
        releaseUrl:
          typeof payload?.html_url === "string" && payload.html_url.startsWith("https://github.com/")
            ? payload.html_url
            : `https://github.com/${upstreamRepo}/releases`,
        publishedAt: typeof payload?.published_at === "string" ? payload.published_at : null,
        error: null,
      };
    }
    if (res.status === 403 || res.status === 429) {
      // Rate-limited: resolve the latest tag via the public redirect.
      const webRes = await fetchImpl(`https://github.com/${upstreamRepo}/releases/latest`, {
        method: "GET",
        headers: { "user-agent": "portaless-admin-updates" },
        redirect: "manual",
        signal: AbortSignal.timeout(4500),
      });
      const targetUrl = webRes.headers?.get?.("location") || webRes.url || "";
      const match = /\/releases\/tag\/([^/?#]+)/.exec(targetUrl);
      const fallbackTag = match ? decodeURIComponent(match[1]).trim() : "";
      if (isValidReleaseTag(fallbackTag)) {
        return {
          ok: true,
          latestVersion: fallbackTag.replace(/^v/, ""),
          releaseUrl: `https://github.com/${upstreamRepo}/releases/tag/${encodeURIComponent(fallbackTag)}`,
          publishedAt: null,
          error: null,
        };
      }
      return { ok: false, latestVersion: null, releaseUrl: null, publishedAt: null, error: `HTTP ${res.status}` };
    }
    return { ok: false, latestVersion: null, releaseUrl: null, publishedAt: null, error: `HTTP ${res.status}` };
  } catch (err) {
    return {
      ok: false,
      latestVersion: null,
      releaseUrl: null,
      publishedAt: null,
      error: err?.name === "TimeoutError" ? "timeout" : "unavailable",
    };
  }
}

export async function handleUpdatesGet(context, options = {}) {
  const { data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) {
    return json(
      { error: "forbidden", message: "Solo los administradores pueden consultar actualizaciones del núcleo." },
      403
    );
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const upstreamRepo = String(
    options.upstreamRepo ?? env?.PORTALESS_UPSTREAM_REPO ?? DEFAULT_UPSTREAM_REPO
  ).trim() || DEFAULT_UPSTREAM_REPO;
  const token = String(env?.GITHUB_TOKEN ?? process.env?.GITHUB_TOKEN ?? "").trim();

  const meta = await readLocalMetadata();
  const dbSchemaVersion = await readDbSchemaVersion(env);
  const mode = env?.DB ? "cloudflare-d1" : env?.PORTALESS_SQLITE_PATH ? "node-sqlite" : "node";

  // U3: 60 s in-memory cache per upstream repo (only successful lookups).
  let cacheStatus = "MISS";
  let upstream = null;
  const cached = getCachedUpstream(upstreamRepo, now());
  if (cached.hit) {
    cacheStatus = "HIT";
    upstream = cached.payload;
  } else {
    upstream = await fetchUpstreamRelease({ upstreamRepo, fetchImpl, token });
    if (upstream.ok && upstream.latestVersion) {
      setCachedUpstream(upstreamRepo, now(), {
        latestVersion: upstream.latestVersion,
        releaseUrl: upstream.releaseUrl,
        publishedAt: upstream.publishedAt,
      });
    }
  }

  const latestVersion = upstream.latestVersion ?? null;
  const releaseUrl = upstream.releaseUrl || `https://github.com/${upstreamRepo}/releases`;
  const publishedAt = upstream.publishedAt ?? null;
  const releaseCheckError = upstream.error ?? null;

  const updateAvailable = Boolean(
    latestVersion && compareSemver(meta.currentVersion, latestVersion) < 0
  );

  return json(
    {
      currentVersion: meta.currentVersion,
      latestVersion,
      updateAvailable,
      releaseUrl,
      publishedAt,
      dbSchemaVersion,
      corePathsCount: meta.corePathsCount,
      userOwnedPaths: meta.userOwnedPaths,
      mode,
      ...(releaseCheckError ? { releaseCheckError } : {}),
    },
    200,
    { "x-portaless-updates-cache": cacheStatus }
  );
}

export async function onRequestGet(context) {
  return handleUpdatesGet(context);
}
