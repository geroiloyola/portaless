// API keys de scopes minimos (v0.11.0, Fase 1B).
//
//   GET  /admin/api/api-keys  -> keys del nodo (solo prefijo, jamas el token)
//   POST /admin/api/api-keys  -> alta; el token se devuelve UNA sola vez
//
// Solo una sesion admin del nodo puede gestionar API keys: una API key no
// puede crear ni listar otras API keys (sin escalada de privilegios).
// Scopes validos: content:read, content:write, webhooks:manage, metrics:read.

import { canManageNodeAdmin, resolveUserId } from "../../../src/lib/rbac.ts";
import { configErrorPayload } from "../../_shared/config-errors.js";
import { withSecurityHeaders } from "../../_shared/security-headers.js";
import { readJsonBodyLimited, RequestBodyTooLargeError } from "../../_shared/read-body-limited.js";
import {
  API_KEY_SCOPES,
  createApiKeyRecord,
  createApiKeysStore,
} from "../../_shared/api-keys.js";

const MAX_BODY_BYTES = 4 * 1024;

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

function requireNodeAdmin(context) {
  const user = context?.data?.user;
  if (!user) return { ok: false, status: 401, error: "unauthenticated" };
  if (!canManageNodeAdmin(user.role)) return { ok: false, status: 403, error: "forbidden" };
  return { ok: true, user };
}

export async function onRequestGet(context) {
  const auth = requireNodeAdmin(context);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const store = await createApiKeysStore(context?.env ?? {});
  if (!store) return json(configErrorPayload("not_configured"), 501);

  const apiKeys = await store.list();
  return json({ apiKeys, supportedScopes: [...API_KEY_SCOPES] });
}

export async function onRequestPost(context) {
  const auth = requireNodeAdmin(context);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  let body;
  try {
    body = await readJsonBodyLimited(context.request, MAX_BODY_BYTES, { requireObject: true });
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return json({ error: "request_too_large" }, 413);
    return json({ error: "invalid_json_body" }, 400);
  }

  const store = await createApiKeysStore(context?.env ?? {});
  if (!store) return json(configErrorPayload("not_configured"), 501);

  const created = await createApiKeyRecord(store, {
    name: body?.name,
    scopes: body?.scopes,
    createdBy: resolveUserId(auth.user),
    expiresAt: body?.expiresAt ?? null,
  });
  if (!created.ok) return json({ error: created.error }, created.status);

  // El token completo solo existe en esta respuesta.
  return json({ ...created.apiKey, token: created.token }, 201);
}
