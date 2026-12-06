// Webhooks salientes firmados (v0.11.0, Fase 1B).
//
//   GET  /admin/api/webhooks  -> webhooks configurados (nunca el secreto)
//   POST /admin/api/webhooks  -> alta; el secreto se devuelve UNA sola vez
//
// Autorizacion: sesion admin del nodo, o API key con scope `webhooks:manage`.
// La URL se valida con la misma guarda anti-SSRF que usa el despacho, tanto al
// registrar como antes de cada entrega. Sin PORTALESS_WEBHOOK_SECRET_KEY el
// alta falla cerrada (501): un secreto sin proteger no se guarda nunca.

import { randomBytes, randomUUID } from "node:crypto";
import { configErrorPayload } from "../../_shared/config-errors.js";
import { withSecurityHeaders } from "../../_shared/security-headers.js";
import { requireNodeAdminOrApiKey } from "../../_shared/api-auth.js";
import { readJsonBodyLimited, RequestBodyTooLargeError } from "../../_shared/read-body-limited.js";
import {
  WEBHOOK_EVENTS,
  WebhookUrlError,
  assertDeliverableWebhookUrl,
  allowsInsecureWebhookTargets,
  canSealWebhookSecrets,
  createWebhooksStore,
  isValidWebhookEvent,
  sealWebhookSecret,
} from "../../_shared/webhooks.js";

const MAX_BODY_BYTES = 8 * 1024;
const MIN_SECRET_BYTES = 32;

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

/** Valida la lista de eventos: no vacia, solo conocidos, sin duplicados. */
export function normalizeWebhookEvents(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  if (raw.some((event) => !isValidWebhookEvent(event))) return null;
  return [...new Set(raw)].sort();
}

export async function onRequestGet(context) {
  const auth = await requireNodeAdminOrApiKey(context, "webhooks:manage");
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const store = await createWebhooksStore(context?.env ?? {});
  if (!store) return json(configErrorPayload("not_configured"), 501);

  const webhooks = await store.list();
  return json({ webhooks, supportedEvents: [...WEBHOOK_EVENTS] });
}

export async function onRequestPost(context) {
  const auth = await requireNodeAdminOrApiKey(context, "webhooks:manage");
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const env = context?.env ?? {};
  if (!canSealWebhookSecrets(env)) {
    // Fail-closed: sin llave de sellado no hay forma de guardar el secreto
    // protegido, y guardarlo en claro esta prohibido.
    return json(configErrorPayload("webhook_secret_key_not_configured"), 501);
  }

  let body;
  try {
    body = await readJsonBodyLimited(context.request, MAX_BODY_BYTES, { requireObject: true });
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return json({ error: "request_too_large" }, 413);
    return json({ error: "invalid_json_body" }, 400);
  }

  let url;
  try {
    url = assertDeliverableWebhookUrl(body?.url, { allowInsecure: allowsInsecureWebhookTargets(env) });
  } catch (error) {
    return json({ error: error instanceof WebhookUrlError ? error.reason : "invalid_url" }, 400);
  }

  const events = normalizeWebhookEvents(body?.events);
  if (!events) return json({ error: "invalid_events" }, 400);

  const store = await createWebhooksStore(env);
  if (!store) return json(configErrorPayload("not_configured"), 501);

  // Secreto de firma: 32 bytes (256 bits). Se devuelve una unica vez.
  const secret = randomBytes(MIN_SECRET_BYTES).toString("base64url");
  const sealed = await sealWebhookSecret(env, secret);
  const now = new Date().toISOString();

  const created = await store.create({
    id: randomUUID(),
    url,
    secretEnc: sealed.secretEnc,
    secretIv: sealed.secretIv,
    events,
    enabled: body?.enabled === undefined ? true : Boolean(body.enabled),
    createdBy: auth.actor?.type === "session" ? (auth.actor.username ?? null) : null,
    createdAt: now,
    updatedAt: now,
  });

  return json({ ...created, secret }, 201);
}
