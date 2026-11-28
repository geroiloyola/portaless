// Admin POSSE syndication endpoint:
//   GET  /admin/api/publications/:slug/syndicate -> list mirrors for slug
//   POST /admin/api/publications/:slug/syndicate -> syndicate published post (idempotent & non-blocking)

import { canReadAdmin, canTriggerPosseSyndication } from "../../../../../src/lib/rbac.ts";
import { withSecurityHeaders } from "../../../../_shared/security-headers.js";
import { publicOriginFromEnv } from "../../../../_shared/public-origin.js";
import { isPublicationLive, PUBLICATION_SLUG_RE } from "../../../../_shared/publications.js";
import { createPublicationsStore } from "../../../../_shared/publications-store.js";
import { publishToAtProto, publishToMastodon } from "../../../../_shared/posse-client.js";
import {
  createPosseSyndicationStore,
  getDecryptedPosseSecrets,
} from "../../../../_shared/posse-store.js";

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    })
  );
}

function parseSlug(params) {
  const slug = typeof params?.slug === "string" ? params.slug.trim().toLowerCase() : "";
  return slug && PUBLICATION_SLUG_RE.test(slug) ? slug : null;
}

export async function onRequestGet(context) {
  const { data, env, params } = context;
  if (!data?.user) return json({ error: "unauthenticated" }, 401);
  if (!canReadAdmin(data.user.role)) return json({ error: "forbidden" }, 403);

  const slug = parseSlug(params);
  if (!slug) return json({ error: "invalid_slug" }, 400);

  const store = await createPosseSyndicationStore(env);
  if (!store) return json({ error: "storage_not_configured" }, 503);

  try {
    const syndications = await store.listBySlug(slug);
    return json({ slug, syndications }, 200);
  } finally {
    store.db?.close?.();
  }
}

export async function handleSyndicatePost(context, opts = {}) {
  const { request, data, env, params } = context;
  const fetchImpl = opts.fetchImpl || fetch;

  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canTriggerPosseSyndication(user.role)) {
    return json({ error: "forbidden", message: "Se requiere rol 'editor' o 'admin' para sindicar publicaciones." }, 403);
  }

  const slug = parseSlug(params);
  if (!slug) return json({ error: "invalid_slug" }, 400);

  let body = {};
  try {
    const raw = await request.text();
    if (raw.trim()) body = JSON.parse(raw);
  } catch {
    return json({ error: "invalid_json_body" }, 400);
  }

  const requestedProviders = Array.isArray(body?.providers)
    ? body.providers.filter((p) => p === "atproto" || p === "mastodon")
    : ["atproto", "mastodon"];
  const force = Boolean(body?.force);

  const pubStore = await createPublicationsStore(env);
  const posseStore = await createPosseSyndicationStore(env);
  if (!pubStore || !posseStore) {
    pubStore?.db?.close?.();
    posseStore?.db?.close?.();
    return json({ error: "storage_not_configured" }, 503);
  }

  try {
    const pub = await pubStore.getBySlug(slug);
    if (!pub) return json({ error: "not_found" }, 404);
    if (pub.status !== "published") {
      return json(
        { error: "draft_not_syndicatable", message: "Solo se pueden sindicar publicaciones con estado 'published'." },
        409
      );
    }
    if (!isPublicationLive(pub)) {
      return json(
        {
          error: "publication_scheduled",
          message: `La publicación está programada para ${pub.publishAt} y no puede sindicarse antes de esa fecha.`,
          publishAt: pub.publishAt,
        },
        409
      );
    }

    const origin = publicOriginFromEnv(env, request) || new URL(request.url).origin;
    const canonicalUrl = `${origin.replace(/\/$/, "")}/blog/${encodeURIComponent(slug)}/`;
    const secrets = await getDecryptedPosseSecrets(env);
    const results = {};

    for (const provider of requestedProviders) {
      const existing = await posseStore.getBySlugAndProvider(slug, provider);
      if (existing && existing.status === "synced" && !force) {
        results[provider] = { status: "synced", deduplicated: true, mirror: existing };
        continue;
      }

      if (provider === "atproto") {
        if (!secrets.atproto) {
          results.atproto = { status: "not_configured", code: "NOT_CONFIGURED" };
          continue;
        }
        try {
          const published = await publishToAtProto({
            ...secrets.atproto,
            post: pub,
            canonicalUrl,
            fetchImpl,
          });
          const mirror = await posseStore.upsert({
            slug,
            provider: "atproto",
            remoteUri: published.remoteUri,
            remoteUrl: published.remoteUrl,
            status: "synced",
            errorMessage: null,
          });
          results.atproto = { status: "synced", deduplicated: false, mirror };
        } catch (err) {
          const mirror = await posseStore.upsert({
            slug,
            provider: "atproto",
            remoteUri: "",
            remoteUrl: "",
            status: "failed",
            errorMessage: err?.message || "Upstream error",
          });
          results.atproto = {
            status: "failed",
            code: err?.code || "UPSTREAM_ERROR",
            message: err?.message || "No se pudo sindicar en Bluesky.",
            mirror,
          };
        }
      } else if (provider === "mastodon") {
        if (!secrets.mastodon) {
          results.mastodon = { status: "not_configured", code: "NOT_CONFIGURED" };
          continue;
        }
        try {
          const published = await publishToMastodon({
            ...secrets.mastodon,
            post: pub,
            canonicalUrl,
            idempotencyKey: `portaless-${slug}-mastodon`,
            fetchImpl,
          });
          const mirror = await posseStore.upsert({
            slug,
            provider: "mastodon",
            remoteUri: published.remoteUri,
            remoteUrl: published.remoteUrl,
            status: "synced",
            errorMessage: null,
          });
          results.mastodon = { status: "synced", deduplicated: false, mirror };
        } catch (err) {
          const mirror = await posseStore.upsert({
            slug,
            provider: "mastodon",
            remoteUri: "",
            remoteUrl: "",
            status: "failed",
            errorMessage: err?.message || "Upstream error",
          });
          results.mastodon = {
            status: "failed",
            code: err?.code || "UPSTREAM_ERROR",
            message: err?.message || "No se pudo sindicar en Mastodon.",
            mirror,
          };
        }
      }
    }

    const syndications = await posseStore.listBySlug(slug);
    return json({ ok: true, slug, results, syndications }, 200);
  } finally {
    pubStore.db?.close?.();
    posseStore.db?.close?.();
  }
}

export async function onRequestPost(context) {
  return handleSyndicatePost(context);
}
