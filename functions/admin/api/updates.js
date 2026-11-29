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

const OFFICIAL_LATEST_RELEASE_URL =
  "https://api.github.com/repos/geroiloyola/portaless/releases/latest";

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

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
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
  const meta = await readLocalMetadata();
  const dbSchemaVersion = await readDbSchemaVersion(env);
  const mode = env?.DB ? "cloudflare-d1" : env?.PORTALESS_SQLITE_PATH ? "node-sqlite" : "node";

  let latestVersion = null;
  let releaseUrl = "https://github.com/geroiloyola/portaless/releases";
  let publishedAt = null;
  let releaseCheckError = null;

  try {
    const res = await fetchImpl(OFFICIAL_LATEST_RELEASE_URL, {
      method: "GET",
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "portaless-admin-updates",
      },
      signal: AbortSignal.timeout(4500),
    });
    if (res.ok) {
      const payload = await res.json();
      const rawTag = typeof payload?.tag_name === "string" ? payload.tag_name.trim() : "";
      if (isValidReleaseTag(rawTag)) {
        latestVersion = rawTag.replace(/^v/, "");
      }
      if (typeof payload?.html_url === "string" && payload.html_url.startsWith("https://github.com/")) {
        releaseUrl = payload.html_url;
      }
      if (typeof payload?.published_at === "string") {
        publishedAt = payload.published_at;
      }
    } else {
      releaseCheckError = `HTTP ${res.status}`;
    }
  } catch (err) {
    releaseCheckError = err?.name === "TimeoutError" ? "timeout" : "unavailable";
  }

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
    200
  );
}

export async function onRequestGet(context) {
  return handleUpdatesGet(context);
}
