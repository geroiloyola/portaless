// Public W3C Webmention receiver: POST /api/webmention
// Accepts application/x-www-form-urlencoded (W3C standard) or application/json.
// Enforces rate-limiting, live public target check, strict anti-SSRF verification,
// and fail-closed 'pending' moderation state.

import { isPublicationLive } from "../../src/lib/publications.ts";
import { normalizeTargetKey, verifyIncomingWebmention } from "../../src/lib/webmentions.ts";
import { createPublicationsStore } from "../_shared/publications-store.js";
import { publicOriginFromEnv } from "../_shared/public-origin.js";
import { getClientIp } from "../_shared/client-ip.js";
import { checkPublicRateLimit } from "../_shared/public-rate-limit-store.js";
import { readBodyLimited, RequestBodyTooLargeError } from "../_shared/read-body-limited.js";
import { withSecurityHeaders } from "../_shared/security-headers.js";
import { dispatchWebhookEventInBackground } from "../_shared/webhooks.js";
import { createWebmentionsStore } from "../_shared/webmentions-store.js";

const WEBMENTION_RATE_BUCKET = "webmentions";
const WEBMENTION_RATE_WINDOW_MS = 15 * 60 * 1000;

function json(body, status = 200, extraHeaders = {}) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        ...extraHeaders,
      },
    }),
  );
}

export async function isTargetPublicLive(targetKey, env) {
  if (!targetKey || targetKey.startsWith("/admin/") || targetKey.startsWith("/api/")) {
    return false;
  }
  const blogMatch = targetKey.match(/^\/blog\/([^/]+)\/?$/);
  if (blogMatch) {
    const slug = decodeURIComponent(blogMatch[1]).toLowerCase();
    let pubStore = null;
    try {
      pubStore = await createPublicationsStore(env);
      if (pubStore) {
        const pub = await pubStore.getBySlug(slug);
        if (pub) {
          return pub.status === "published" && isPublicationLive(pub);
        }
      }
    } finally {
      pubStore?.db?.close?.();
    }
  }
  return true;
}

export async function onRequestPost(context) {
  const { request, env = {} } = context;

  // SEC-10b: un solo helper de IP (x-portaless-client-ip > cf-connecting-ip >
  // x-forwarded-for > "unknown"), en vez de leer los headers a mano.
  const clientIp = getClientIp(request);
  const maxReqs = Math.max(1, Number(env.WEBMENTION_RATE_LIMIT_MAX || 20));
  const rl = await checkPublicRateLimit({
    env,
    bucket: WEBMENTION_RATE_BUCKET,
    key: clientIp,
    max: maxReqs,
    windowMs: WEBMENTION_RATE_WINDOW_MS,
  });
  if (!rl.allowed) {
    return json(
      { error: "RATE_LIMITED", message: "Demasiadas solicitudes." },
      429,
      { "retry-after": String(rl.retryAfterSec) }
    );
  }

  let rawBody;
  try {
    rawBody = await readBodyLimited(request, 8192);
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) {
      return json({ error: "PAYLOAD_TOO_LARGE" }, 413);
    }
    return json({ error: "INVALID_BODY" }, 400);
  }

  let source = "";
  let target = "";
  const ct = (request.headers.get("content-type") || "").toLowerCase();
  if (ct.includes("application/json")) {
    try {
      const parsed = JSON.parse(rawBody || "{}");
      source = typeof parsed.source === "string" ? parsed.source.trim() : "";
      target = typeof parsed.target === "string" ? parsed.target.trim() : "";
    } catch {
      return json({ error: "INVALID_JSON" }, 400);
    }
  } else {
    const params = new URLSearchParams(rawBody || "");
    source = (params.get("source") || "").trim();
    target = (params.get("target") || "").trim();
  }

  if (!source || !target) {
    return json({ error: "MISSING_PARAMETERS", message: "Se requieren source y target." }, 400);
  }

  const store = await createWebmentionsStore(env);
  if (!store) {
    return json({ error: "NOT_CONFIGURED", message: "Webmentions no está configurado en este nodo." }, 501);
  }

  try {
    const reqUrl = new URL(request.url);
    const siteOrigin = (publicOriginFromEnv(env, request) || reqUrl.origin).replace(/\/+$/, "");
    const norm = normalizeTargetKey(target, siteOrigin);
    if (!norm.ok) {
      return json({ error: norm.error }, 400);
    }

    const live = await isTargetPublicLive(norm.targetKey, env);
    if (!live) {
      return json({ error: "TARGET_NOT_FOUND", message: "El destino no está disponible públicamente." }, 404);
    }

    const fetchImpl = typeof env.__webmentionFetch === "function" ? env.__webmentionFetch : fetch;
    const verification = await verifyIncomingWebmention({
      source,
      target: norm.targetUrl,
      siteOrigin,
      fetchImpl,
    });

    if (!verification.ok) {
      return json({ error: verification.error }, verification.status || 400);
    }

    if (verification.action === "delete") {
      await store.deleteBySourceAndTarget(verification.sourceUrl, verification.targetKey);
      return json({ ok: true, action: "deleted" }, 200);
    }

    const record = await store.upsertVerifiedMention(verification);

    // v0.11.0: la webmention verificada se despacha a los webhooks suscritos
    // sin bloquear la respuesta al emisor.
    dispatchWebhookEventInBackground(context, env, "webmention", {
      id: record.id,
      source: verification.sourceUrl,
      target: record.targetKey,
      status: record.status,
    });

    return json(
      {
        ok: true,
        status: record.status,
        id: record.id,
        target: record.targetKey,
      },
      202,
    );
  } finally {
    store.db?.close?.();
  }
}
