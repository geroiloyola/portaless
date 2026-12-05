// Detalle de un webhook saliente (v0.11.0, Fase 1B).
//
//   PATCH  /admin/api/webhooks/:id  -> cambia url, events o enabled
//   DELETE /admin/api/webhooks/:id  -> elimina el webhook y su historial
//
// Autorizacion: sesion admin del nodo, o API key con scope `webhooks:manage`.
// El secreto de firma no se rota aqui: para rotarlo se crea otro webhook. La
// respuesta nunca incluye secret_enc ni secret_iv.

import { withSecurityHeaders } from "../../../_shared/security-headers.js";
import { requireNodeAdminOrApiKey } from "../../../_shared/api-auth.js";
import { readJsonBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import {
  WebhookUrlError,
  assertDeliverableWebhookUrl,
  allowsInsecureWebhookTargets,
  createWebhooksStore,
} from "../../../_shared/webhooks.js";
import { normalizeWebhookEvents } from "../webhooks.js";

const MAX_BODY_BYTES = 8 * 1024;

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

function readId(context) {
  const raw = context?.params?.id;
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return id.length > 0 && id.length <= 64 ? id : null;
}

export async function onRequestPatch(context) {
  const auth = await requireNodeAdminOrApiKey(context, "webhooks:manage");
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const id = readId(context);
  if (!id) return json({ error: "invalid_webhook_id" }, 400);

  const env = context?.env ?? {};
  let body;
  try {
    body = await readJsonBodyLimited(context.request, MAX_BODY_BYTES, { requireObject: true });
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return json({ error: "request_too_large" }, 413);
    return json({ error: "invalid_json_body" }, 400);
  }

  const patch = { updatedAt: new Date().toISOString() };

  if (body?.url !== undefined) {
    try {
      patch.url = assertDeliverableWebhookUrl(body.url, { allowInsecure: allowsInsecureWebhookTargets(env) });
    } catch (error) {
      return json({ error: error instanceof WebhookUrlError ? error.reason : "invalid_url" }, 400);
    }
  }
  if (body?.events !== undefined) {
    const events = normalizeWebhookEvents(body.events);
    if (!events) return json({ error: "invalid_events" }, 400);
    patch.events = events;
  }
  if (body?.enabled !== undefined) patch.enabled = Boolean(body.enabled);

  const store = await createWebhooksStore(env);
  if (!store) return json({ error: "not_configured" }, 501);

  const updated = await store.update(id, patch);
  if (!updated) return json({ error: "not_found" }, 404);
  return json(updated);
}

export async function onRequestDelete(context) {
  const auth = await requireNodeAdminOrApiKey(context, "webhooks:manage");
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const id = readId(context);
  if (!id) return json({ error: "invalid_webhook_id" }, 400);

  const store = await createWebhooksStore(context?.env ?? {});
  if (!store) return json({ error: "not_configured" }, 501);

  const removed = await store.remove(id);
  if (!removed) return json({ error: "not_found" }, 404);
  return json({ ok: true, message: "Webhook eliminado." });
}
