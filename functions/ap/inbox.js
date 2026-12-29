// POST /ap/inbox -- inbox ActivityPub real del nodo (v0.12.0).
//
// Cadena de admision, en este orden y fail-closed:
//   1. Content-Type ActivityPub (application/activity+json | application/ld+json).
//   2. Rate limit persistente por IP (public_rate_limits, bucket "ap_inbox")
//      ANTES de leer el cuerpo: el costo de parsear y de salir a la red no se
//      puede amplificar desde fuera.
//   3. Cuerpo <= 64 KB (AP_INBOX_MAX_BODY_BYTES).
//   4. HTTP Signature verificada (RSA-SHA256 o Ed25519) con Digest sobre el
//      cuerpo exacto, Date dentro de +/- 300 s y resolucion del actor remoto
//      con anti-SSRF (functions/_shared/ap-http-signature.js).
//   5. Tipos soportados: Follow, Undo, Create, Delete. Cualquier otro, 422.
//   6. Idempotencia por activity.id (replay => 202 sin duplicar registros).
//
// Nunca se sirve ni se guarda material de clave, y el HTML entrante se reduce a
// texto plano antes de persistirse: no hay superficie de XSS estructural.

import { createApInboxStore } from "../_shared/ap-inbox-store.js";
import { deliverAccept } from "../_shared/ap-accept.js";
import { verifyHttpSignature } from "../_shared/ap-http-signature.js";
import { publicOriginFromEnv } from "../_shared/public-origin.js";
import { checkPublicRateLimit } from "../_shared/public-rate-limit-store.js";
import { readBodyLimited, RequestBodyTooLargeError } from "../_shared/read-body-limited.js";
import { withSecurityHeaders } from "../_shared/security-headers.js";
import { extractTrustedClientIp } from "../_shared/preauth-egress-guard.js";
import { allowsInsecureTargets } from "../_shared/url-guard.js";
import { resolveNodeSsrfFetch } from "../_shared/node-ssrf-fetch.js";
import { AP_INBOX_MAX_BODY_BYTES } from "../../src/lib/federation-caps.ts";

export const SUPPORTED_ACTIVITY_TYPES = Object.freeze(["Follow", "Undo", "Create", "Delete"]);

export const AP_INBOX_RATE_BUCKET = "ap_inbox";
const AP_INBOX_RATE_WINDOW_MS = 15 * 60 * 1000;
const AP_INBOX_RATE_LIMIT_MAX = 120;
const MAX_SANITIZED_TEXT = 5000;
const ACCEPTED_MEDIA_RE = /^application\/(activity\+json|ld\+json)\b/i;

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

function normalizeUri(value) {
  return typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
}

/** Id de un objeto que puede venir como string o como `{ id }`. */
function objectIdOf(object) {
  if (typeof object === "string") return normalizeUri(object);
  if (object && typeof object === "object" && typeof object.id === "string") return normalizeUri(object.id);
  return "";
}

/**
 * Reduce HTML entrante a texto plano acotado. No se guarda HTML ni se
 * des-escapan entidades HTML tras el strip (M-13), para evitar que entradas
 * como `&lt;script&gt;` reintroduzcan marcado ejecutable.
 */
export function sanitizeIncomingText(raw) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/<[^>]*>/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SANITIZED_TEXT);
}

/** Vista saneada y persistible de una Note/Article entrante. */
export function sanitizeIncomingNote(note) {
  const inReplyTo = objectIdOf(note?.inReplyTo) || null;
  return {
    id: typeof note?.id === "string" ? note.id : null,
    type: typeof note?.type === "string" ? note.type : "Note",
    attributedTo: objectIdOf(note?.attributedTo) || null,
    content: sanitizeIncomingText(note?.content ?? note?.summary ?? ""),
    published: typeof note?.published === "string" ? note.published : null,
    inReplyTo,
    url: objectIdOf(note?.url) || null,
  };
}

function isAbsoluteHttpsUrl(value) {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * IP del cliente para el bucket de rate limit, con la guarda compartida del
 * nodo (v0.13.0): `x-forwarded-for` solo cuenta si el operador declaro un proxy
 * confiable (`PORTALESS_TRUSTED_PROXY`), y `cf-connecting-ip` solo con la ingress
 * de Cloudflare declarada — igual que el Gatekeeper. Leerlas a mano permitia
 * spoofing de IP en self-host (una IP por peticion = bucket por peticion).
 */
function rateLimitKey(request, env = {}) {
  const effectiveEnv =
    env?.PORTALESS_TRUSTED_CLOUDFLARE_INGRESS === "true" && !env?.PORTALESS_TRUSTED_PROXY
      ? { ...env, PORTALESS_TRUSTED_PROXY: "cloudflare" }
      : env;
  try {
    return extractTrustedClientIp(request, effectiveEnv) || "local";
  } catch {
    // PORTALESS_TRUSTED_PROXY invalido: fail-closed a un bucket unico.
    return "local";
  }
}

/**
 * Verifica la actividad entrante. Devuelve
 * { ok:true, activity, actorUri, localActorUrl, origin } o { ok:false, status, error }.
 */
export async function readAndVerifyActivity(context) {
  const { request, env = {} } = context;
  const url = new URL(request.url);
  const origin = (publicOriginFromEnv(env, request) || url.origin).replace(/\/+$/, "");
  const localActorUrl = `${origin}/ap/actor`;

  const contentType = request.headers.get("content-type") || "";
  if (!ACCEPTED_MEDIA_RE.test(contentType.trim())) {
    return { ok: false, status: 415, error: "unsupported_media_type" };
  }

  const maxReqs = Math.max(1, Number(env?.AP_INBOX_RATE_LIMIT_MAX) || AP_INBOX_RATE_LIMIT_MAX);
  const limited = await checkPublicRateLimit({
    env,
    bucket: AP_INBOX_RATE_BUCKET,
    key: rateLimitKey(request, env),
    max: maxReqs,
    windowMs: AP_INBOX_RATE_WINDOW_MS,
  });
  if (!limited.allowed) {
    return { ok: false, status: 429, error: "rate_limited", retryAfter: limited.retryAfterSec };
  }

  let rawBody;
  try {
    rawBody = await readBodyLimited(request, AP_INBOX_MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return { ok: false, status: 413, error: "request_too_large" };
    return { ok: false, status: 400, error: "invalid_body" };
  }

  const allowInsecure = allowsInsecureTargets(env, "PORTALESS_AP_ALLOW_INSECURE");
  const apFetch = await resolveNodeSsrfFetch({
    env,
    envKey: "__apFetch",
    allowInsecure,
  });

  const verification = await verifyHttpSignature({
    request,
    rawBody,
    fetchImpl: apFetch,
    allowInsecure,
  });
  if (!verification.ok) {
    return { ok: false, status: verification.status ?? 401, error: verification.error };
  }

  let activity;
  try {
    activity = JSON.parse(rawBody);
  } catch {
    return { ok: false, status: 400, error: "invalid_json" };
  }
  if (!activity || typeof activity !== "object" || Array.isArray(activity)) {
    return { ok: false, status: 400, error: "invalid_activity" };
  }
  if (!isAbsoluteHttpsUrl(activity.id)) {
    return { ok: false, status: 400, error: "invalid_activity_id" };
  }

  const actorUri = normalizeUri(activity.actor);
  if (!actorUri) return { ok: false, status: 400, error: "missing_actor" };
  // El actor declarado debe ser el dueño de la clave que firmo: sin esto, una
  // firma valida podria reclamar actividades en nombre de un tercero.
  if (normalizeUri(verification.actorUri) !== actorUri) {
    return { ok: false, status: 403, error: "actor_mismatch" };
  }

  if (!SUPPORTED_ACTIVITY_TYPES.includes(activity.type)) {
    return { ok: false, status: 422, error: "unsupported_activity_type" };
  }

  return {
    ok: true,
    activity,
    actorUri,
    localActorUrl,
    origin,
    rawBody,
    actorDocument: verification.actorDocument ?? null,
  };
}

async function handleFollow({ activity, actorUri, localActorUrl, actorDocument, store }) {
  const target = objectIdOf(activity.object);
  if (target !== normalizeUri(localActorUrl)) {
    return { status: 400, error: "follow_target_not_local" };
  }

  // El inbox del seguidor sale del documento del actor (ya resuelto y validado
  // por la firma), nunca del cuerpo de la actividad.
  const inboxUri =
    normalizeUri(actorDocument?.inbox) || normalizeUri(actorDocument?.endpoints?.sharedInbox);
  if (!inboxUri) return { status: 400, error: "follower_without_inbox" };

  const follower = await store.upsertFollower({
    actorUri,
    inboxUri,
    sharedInboxUri: normalizeUri(actorDocument?.endpoints?.sharedInbox) || null,
    followActivityId: normalizeUri(activity.id),
    status: "pending",
  });

  return { status: 202, body: { ok: true, type: "Follow", follower: follower?.actorUri ?? actorUri }, accept: { inboxUri, follower } };
}

async function handleUndo({ activity, actorUri, store }) {
  const inner = activity.object;
  const innerType = typeof inner === "object" && inner !== null ? inner.type : null;
  const innerActor = typeof inner === "object" && inner !== null ? normalizeUri(inner.actor) : "";
  const innerId = objectIdOf(inner);

  if (innerType && innerType !== "Follow") {
    return { status: 422, error: "undo_unsupported_object" };
  }
  if (innerActor && innerActor !== actorUri) {
    return { status: 403, error: "undo_actor_mismatch" };
  }

  const follower = await store.getFollower(actorUri);
  if (!follower) {
    // Undo de un Follow que este nodo nunca acepto: no es un error.
    return { status: 202, body: { ok: true, type: "Undo", revoked: false } };
  }
  if (innerId && follower.followActivityId && innerId !== normalizeUri(follower.followActivityId)) {
    return { status: 403, error: "undo_follow_mismatch" };
  }

  await store.setFollowerStatus(actorUri, "revoked");
  return { status: 202, body: { ok: true, type: "Undo", revoked: true, actor: actorUri } };
}

async function handleCreate({ activity, actorUri, store }) {
  const note = activity.object;
  if (!note || typeof note !== "object" || Array.isArray(note)) {
    return { status: 400, error: "create_without_object" };
  }
  if (!["Note", "Article"].includes(note.type)) {
    return { status: 422, error: "unsupported_object_type" };
  }
  const attributedTo = objectIdOf(note.attributedTo);
  if (attributedTo !== actorUri) {
    return { status: 403, error: "create_actor_mismatch" };
  }
  if (!isAbsoluteHttpsUrl(note.id)) {
    return { status: 400, error: "create_object_without_id" };
  }

  const sanitized = sanitizeIncomingNote(note);
  const recorded = await store.recordActivity({
    activityId: normalizeUri(activity.id),
    actorUri,
    activityType: "Create",
    objectId: normalizeUri(note.id),
    payloadJson: JSON.stringify(sanitized),
    receivedAt: new Date().toISOString(),
  });

  return {
    status: 202,
    body: { ok: true, type: "Create", duplicate: recorded.duplicate === true, object: sanitized.id },
  };
}

async function handleDelete({ activity, actorUri, store }) {
  const targetId = objectIdOf(activity.object);
  if (!targetId) return { status: 400, error: "delete_without_object" };

  const existing = await store.findByObject(targetId);
  if (!existing) {
    // Borrar algo que este nodo nunca tuvo no es un error ni revela nada.
    return { status: 202, body: { ok: true, type: "Delete", deleted: false } };
  }
  // Solo el autor original puede borrar su objeto.
  if (normalizeUri(existing.actorUri) !== actorUri) {
    return { status: 403, error: "delete_forbidden" };
  }

  const tombstoned = await store.tombstone(existing.activityId);
  return {
    status: 202,
    body: { ok: true, type: "Delete", deleted: tombstoned, object: targetId },
  };
}

export async function onRequestPost(context) {
  const verified = await readAndVerifyActivity(context);
  if (!verified.ok) {
    const headers = verified.retryAfter ? { "retry-after": String(verified.retryAfter) } : {};
    return json({ error: verified.error }, verified.status, headers);
  }

  const { activity, actorUri, localActorUrl, origin, actorDocument } = verified;
  const store = await createApInboxStore(context?.env ?? {});
  if (!store) return json({ error: "not_configured" }, 501);

  const activityId = normalizeUri(activity.id);
  const seen = await store.getActivity(activityId);
  if (seen) {
    // Replay: mismo id ya procesado. 202 idempotente sin duplicar nada.
    return json({ ok: true, duplicate: true, type: seen.activityType }, 202);
  }

  if (activity.type === "Follow") {
    // El documento del actor lo dejo el verificador de firma; el inbox del
    // seguidor se toma de ahi.
    const handler = await handleFollow({ activity, actorUri, localActorUrl, actorDocument, store });
    if (handler.error) return json({ error: handler.error }, handler.status);

    await store.recordActivity({
      activityId,
      actorUri,
      activityType: "Follow",
      objectId: localActorUrl,
      payloadJson: JSON.stringify({ id: activity.id, type: "Follow", actor: actorUri, object: localActorUrl }),
      receivedAt: new Date().toISOString(),
    });

    // Accept firmado, sin bloquear la respuesta al seguidor.
    const acceptAllowInsecure = allowsInsecureTargets(context?.env ?? {}, "PORTALESS_AP_ALLOW_INSECURE");
    const acceptFetch = await resolveNodeSsrfFetch({
      env: context?.env ?? {},
      envKey: "__apFetch",
      allowInsecure: acceptAllowInsecure,
    });
    const delivery = deliverAccept({
      env: context?.env ?? {},
      origin,
      followActivity: activity,
      inboxUri: handler.accept.inboxUri,
      fetchImpl: acceptFetch,
      allowInsecure: acceptAllowInsecure,
    }).then(async (result) => {
      if (result.delivered) {
        try {
          await store.setFollowerStatus(actorUri, "accepted");
        } catch {
          // best-effort: el seguidor queda 'pending' y se reintenta en el
          // siguiente Follow del mismo actor.
        }
      }
      return result;
    }).catch(() => ({ delivered: false, error: "delivery_failed" }));

    if (typeof context?.waitUntil === "function") context.waitUntil(delivery);

    return json(
      { ok: true, type: "Follow", follower: actorUri, acceptQueued: true },
      202
    );
  }

  const handler =
    activity.type === "Undo"
      ? await handleUndo({ activity, actorUri, store })
      : activity.type === "Create"
        ? await handleCreate({ activity, actorUri, store })
        : await handleDelete({ activity, actorUri, store });

  if (handler.error) return json({ error: handler.error }, handler.status);

  // Create ya reclamo su id al insertar; el resto se registra aqui.
  if (activity.type !== "Create") {
    await store.recordActivity({
      activityId,
      actorUri,
      activityType: activity.type,
      objectId: objectIdOf(activity.object) || null,
      payloadJson: JSON.stringify({
        id: activity.id,
        type: activity.type,
        actor: actorUri,
        object: objectIdOf(activity.object) || null,
      }),
      receivedAt: new Date().toISOString(),
    });
  }

  return json(handler.body, handler.status);
}

// El inbox es un endpoint de escritura: un GET no revela nada.
export async function onRequestGet() {
  return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
}
