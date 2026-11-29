// Public Webmentions read endpoint: GET /api/webmentions?target=/ruta/
// Returns ONLY approved mentions for live public targets.

import { normalizeTargetKey } from "../../src/lib/webmentions.ts";
import { publicOriginFromEnv } from "../_shared/public-origin.js";
import { withSecurityHeaders } from "../_shared/security-headers.js";
import { createWebmentionsStore } from "../_shared/webmentions-store.js";
import { isTargetPublicLive } from "./webmention.js";

function json(body, status = 200, cacheControl = "no-store") {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": cacheControl,
      },
    }),
  );
}

export async function onRequestGet(context) {
  const { request, env = {} } = context;
  const url = new URL(request.url);
  const rawTarget = (url.searchParams.get("target") || "").trim();
  if (!rawTarget) {
    return json({ error: "MISSING_TARGET", message: "Parámetro target requerido." }, 400);
  }

  const store = await createWebmentionsStore(env);
  if (!store) {
    return json({ error: "NOT_CONFIGURED" }, 501);
  }

  try {
    const siteOrigin = (publicOriginFromEnv(env, request) || url.origin).replace(/\/+$/, "");
    const norm = normalizeTargetKey(rawTarget, siteOrigin);
    if (!norm.ok) {
      return json({ error: norm.error }, 400);
    }

    const live = await isTargetPublicLive(norm.targetKey, env);
    if (!live) {
      return json({ error: "TARGET_NOT_FOUND" }, 404);
    }

    const approved = await store.listApprovedByTargetKey(norm.targetKey);
    const items = approved.map((m) => ({
      id: m.id,
      sourceUrl: m.sourceUrl,
      mentionType: m.mentionType,
      authorName: m.authorName,
      authorUrl: m.authorUrl,
      excerpt: m.excerpt,
      verifiedAt: m.verifiedAt,
    }));

    return json({ target: norm.targetKey, items }, 200, "public, max-age=60");
  } finally {
    store.db?.close?.();
  }
}
