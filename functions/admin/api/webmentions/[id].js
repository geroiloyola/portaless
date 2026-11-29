// Admin/Editor Webmentions moderation & deletion API:
//   PATCH  /admin/api/webmentions/[id] -> editor | admin
//   DELETE /admin/api/webmentions/[id] -> admin only

import { canManageNodeAdmin, canPublishOrSchedule } from "../../../../src/lib/rbac.ts";
import { readBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";
import { createWebmentionsStore } from "../../../_shared/webmentions-store.js";

const MODERATABLE_STATUSES = new Set(["approved", "rejected", "spam", "pending"]);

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
  if (!canPublishOrSchedule(user.role)) {
    return json(
      { error: "forbidden", message: "Se requiere rol 'editor' o 'admin' para moderar webmentions." },
      403,
    );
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

  const nextStatus = typeof body.status === "string" ? body.status.trim().toLowerCase() : "";
  if (!MODERATABLE_STATUSES.has(nextStatus)) {
    return json({ error: "INVALID_STATUS", message: "Usa approved, rejected o spam." }, 400);
  }

  const store = await createWebmentionsStore(env);
  if (!store) return json({ error: "NOT_CONFIGURED" }, 501);

  try {
    const updated = await store.updateStatus(id, nextStatus);
    if (!updated) return json({ error: "NOT_FOUND" }, 404);
    return json({ ok: true, item: updated }, 200);
  } finally {
    store.db?.close?.();
  }
}

export async function onRequestDelete(context) {
  const { params, data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) {
    return json(
      { error: "forbidden", message: "Solo 'admin' puede eliminar webmentions definitivamente." },
      403,
    );
  }

  const id = String(params?.id || "").trim();
  if (!id) return json({ error: "INVALID_ID" }, 400);

  const store = await createWebmentionsStore(env);
  if (!store) return json({ error: "NOT_CONFIGURED" }, 501);

  try {
    const deleted = await store.deleteById(id);
    if (!deleted) return json({ error: "NOT_FOUND" }, 404);
    return json({ ok: true, id }, 200);
  } finally {
    store.db?.close?.();
  }
}
