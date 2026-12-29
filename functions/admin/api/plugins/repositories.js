// Admin Applins Repositories API (F-Droid style, v1.3.0):
//   GET    /admin/api/plugins/repositories -> list official + community repos
//   POST   /admin/api/plugins/repositories -> fetch (anti-SSRF) + verify v2 hybrid index + TOFU pin
//   DELETE /admin/api/plugins/repositories -> remove community repo by repoId or url
//
// Persists in existing `site_settings` table (key: "applins.repositories") — ZERO new migrations.
// Fails cleanly with configErrorPayload("storage_not_configured") when no DB is configured.

import {
  verifyApplinsIndex,
} from "../../../../src/lib/plugin-trust.ts";
import { OFFICIAL_APPLINS_ROOT } from "../../../../src/lib/trust-roots.mjs";
import { verifyMlDsa65 } from "../../../_shared/pqc-hybrid.js";
import { canManageNodeAdmin } from "../../../../src/lib/rbac.ts";
import { createSiteSettingsStore } from "../../../_shared/site-settings.js";
import { configErrorPayload } from "../../../_shared/config-errors.js";
import { readBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";
import {
  ApplinsFetchError,
  fetchSafeApplinsJson,
  validateApplinsRepoUrl,
} from "../../../_shared/applins-fetch.js";

const REPOS_SETTINGS_KEY = "applins.repositories";
const MAX_BODY_BYTES = 64 * 1024;
const MAX_COMMUNITY_REPOS = 25;

// M-11 (Ola 4 PR-1): el repositorio oficial se consume desde la SSOT
// src/lib/trust-roots.mjs (OFFICIAL_APPLINS_ROOT). Se eliminaron las copias
// desincronizadas (url verared.org/applins/index.v1.json, fingerprint
// "official-core-pinned" y publisherDid copiado a mano).
export const OFFICIAL_APPLINS_REPO = Object.freeze({
  repoId: OFFICIAL_APPLINS_ROOT.repoId,
  name: OFFICIAL_APPLINS_ROOT.name,
  url: OFFICIAL_APPLINS_ROOT.indexUrl,
  publisherDid: OFFICIAL_APPLINS_ROOT.publisherDid,
  fingerprint: OFFICIAL_APPLINS_ROOT.fingerprint,
  status: "verified_v2_hybrid",
  official: true,
  entriesCount: 0,
  updatedAt: null,
});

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

function requireAdmin(context) {
  const user = context.data?.user;
  if (!user) return { error: json({ error: "unauthenticated" }, 401) };
  if (!canManageNodeAdmin(user.role)) {
    return {
      error: json(
        { error: "forbidden", message: "Only administrators can manage Applins repositories." },
        403
      ),
    };
  }
  return { user };
}

async function readStoredRepos(store) {
  if (!store) return [];
  try {
    const row = await store.get(REPOS_SETTINGS_KEY);
    if (!row?.value) return [];
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function onRequestGet(context) {
  const auth = requireAdmin(context);
  if (auth.error) return auth.error;

  const store = await createSiteSettingsStore(context.env ?? {});
  const community = await readStoredRepos(store);

  return json(
    {
      ok: true,
      storageConfigured: Boolean(store),
      repositories: [OFFICIAL_APPLINS_REPO, ...community],
    },
    200
  );
}

export async function onRequestPost(context) {
  const auth = requireAdmin(context);
  if (auth.error) return auth.error;

  const store = await createSiteSettingsStore(context.env ?? {});
  if (!store) {
    return json(configErrorPayload("storage_not_configured"), 503);
  }

  let rawBody;
  try {
    rawBody = await readBodyLimited(context.request, MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) {
      return json({ error: "payload_too_large", message: "Request body exceeds 64 KiB." }, 413);
    }
    return json({ error: "bad_request" }, 400);
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return json({ error: "invalid_json", message: "Request body must be valid JSON." }, 400);
  }

  if (!payload || typeof payload !== "object" || typeof payload.url !== "string" || !payload.url.trim()) {
    return json({ error: "missing_url", message: "A valid HTTPS repository URL is required." }, 400);
  }

  let safeUrl;
  let fetchedIndex;
  try {
    safeUrl = validateApplinsRepoUrl(payload.url);
    // SEC-06 (v1.3.2): en self-host se inyecta env.__PORTALESS_DIRECTORY_FETCHER
    // (DNS pinning del runtime Node); en workerd cae al fetch global.
    const fetched = await fetchSafeApplinsJson(safeUrl, {
      env: context.env,
      fetchImpl: context.env?.__PORTALESS_DIRECTORY_FETCHER,
    });
    safeUrl = fetched.url;
    fetchedIndex = fetched.data;
  } catch (err) {
    if (err instanceof ApplinsFetchError) {
      return json({ error: err.code, message: err.message }, err.status);
    }
    return json({ error: "fetch_failed", message: "Could not fetch repository index." }, 502);
  }

  const expectedPublisherDid =
    typeof payload.expectedPublisherDid === "string" && payload.expectedPublisherDid.trim()
      ? payload.expectedPublisherDid.trim()
      : null;
  const expectedFingerprint =
    typeof payload.expectedFingerprint === "string" && payload.expectedFingerprint.trim()
      ? payload.expectedFingerprint.trim()
      : null;

  const verified = await verifyApplinsIndex(fetchedIndex, {
    expectedPublisherDid,
    expectedFingerprint,
    verifyMlDsa65: async (bytes, sig, pub) => verifyMlDsa65(bytes, sig, pub),
  });

  if (!verified.ok) {
    return json(
      {
        ok: false,
        error: verified.reason,
        message: `Repository index failed hybrid PQC verification (${verified.reason}).`,
        verification: verified,
      },
      400
    );
  }

  const existing = await readStoredRepos(store);
  const filtered = existing.filter(
    (r) => r.repoId !== verified.repoId && r.url !== safeUrl
  );
  if (filtered.length >= MAX_COMMUNITY_REPOS) {
    return json(
      { error: "too_many_repositories", message: `Maximum of ${MAX_COMMUNITY_REPOS} community repositories reached.` },
      400
    );
  }

  const customName =
    typeof payload.name === "string" && payload.name.trim()
      ? payload.name.trim().slice(0, 80)
      : verified.name;

  const entry = {
    repoId: verified.repoId,
    name: customName,
    url: safeUrl,
    publisherDid: verified.publisherDid,
    fingerprint: verified.fingerprint,
    status: "verified_v2_hybrid",
    official: false,
    entriesCount: verified.validEntries,
    invalidEntriesCount: verified.invalidEntries,
    updatedAt: verified.updatedAt ?? new Date().toISOString(),
    addedAt: new Date().toISOString(),
  };

  await store.set(REPOS_SETTINGS_KEY, JSON.stringify([...filtered, entry]));

  return json(
    {
      ok: true,
      repository: entry,
      verification: verified,
      repositories: [OFFICIAL_APPLINS_REPO, ...filtered, entry],
    },
    201
  );
}

export async function onRequestDelete(context) {
  const auth = requireAdmin(context);
  if (auth.error) return auth.error;

  const store = await createSiteSettingsStore(context.env ?? {});
  if (!store) {
    return json(configErrorPayload("storage_not_configured"), 503);
  }

  let body = {};
  try {
    const raw = await readBodyLimited(context.request, 8192);
    if (raw.trim()) body = JSON.parse(raw);
  } catch {
    return json({ error: "invalid_json", message: "Request body must be valid JSON." }, 400);
  }

  const urlObj = new URL(context.request.url);
  const targetId = String(body.repoId ?? urlObj.searchParams.get("repoId") ?? "").trim();
  const targetUrl = String(body.url ?? urlObj.searchParams.get("url") ?? "").trim();

  if (!targetId && !targetUrl) {
    return json({ error: "missing_target", message: "Provide repoId or url to remove." }, 400);
  }
  if (targetId === OFFICIAL_APPLINS_REPO.repoId || targetUrl === OFFICIAL_APPLINS_REPO.url) {
    return json({ error: "cannot_remove_official", message: "The official repository cannot be removed." }, 400);
  }

  const existing = await readStoredRepos(store);
  const next = existing.filter(
    (r) => (targetId ? r.repoId !== targetId : true) && (targetUrl ? r.url !== targetUrl : true)
  );
  if (next.length === existing.length) {
    return json({ error: "not_found", message: "Repository not found." }, 404);
  }

  await store.set(REPOS_SETTINGS_KEY, JSON.stringify(next));
  return json({ ok: true, repositories: [OFFICIAL_APPLINS_REPO, ...next] }, 200);
}
