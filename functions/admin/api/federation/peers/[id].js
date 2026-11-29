// Admin-only Federation peer management API:
//   PATCH  /admin/api/federation/peers/[id]
//   DELETE /admin/api/federation/peers/[id]

import { sanitizePlainText } from "../../../../../src/lib/content-federation.ts";
import { canManageNodeAdmin } from "../../../../../src/lib/rbac.ts";
import { createFederationStore } from "../../../../_shared/federation-store.js";
import { readBodyLimited, RequestBodyTooLargeError } from "../../../../_shared/read-body-limited.js";
import { withSecurityHeaders } from "../../../../_shared/security-headers.js";

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    }),
  );
}

export async function onRequestPatch(context) {
  const { params, request, data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) {
    return json({ error: "forbidden", message: "Solo 'admin' puede modificar nodos federados." }, 403);
  }

  const id = String(params?.id || "").trim();
  if (!id) return json({ error: "INVALID_ID" }, 400);

  let body;
  try {
    const raw = await readBodyLimited(request, 4096);
    body = raw ? JSON.parse(raw) : {};
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) return json({ error: "PAYLOAD_TOO_LARGE" }, 413);
    return json({ error: "INVALID_JSON" }, 400);
  }

  if (body.status !== undefined && body.status !== "active" && body.status !== "paused") {
    return json({ error: "INVALID_STATUS", message: "Usa active o paused." }, 400);
  }

  const store = await createFederationStore(env);
  if (!store) return json({ error: "NOT_CONFIGURED" }, 501);

  try {
    const updated = await store.updatePeer(id, {
      status: body.status,
      displayName: body.displayName !== undefined ? sanitizePlainText(body.displayName, 80) : undefined,
    });
    if (!updated) return json({ error: "NOT_FOUND" }, 404);
    return json({ ok: true, peer: updated }, 200);
  } finally {
    store.db?.close?.();
  }
}

export async function onRequestDelete(context) {
  const { params, data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) {
    return json({ error: "forbidden", message: "Solo 'admin' puede eliminar nodos federados." }, 403);
  }

  const id = String(params?.id || "").trim();
  if (!id) return json({ error: "INVALID_ID" }, 400);

  const store = await createFederationStore(env);
  if (!store) return json({ error: "NOT_CONFIGURED" }, 501);

  try {
    const deleted = await store.deletePeer(id);
    if (!deleted) return json({ error: "NOT_FOUND" }, 404);
    return json({ ok: true, id }, 200);
  } finally {
    store.db?.close?.();
  }
}
