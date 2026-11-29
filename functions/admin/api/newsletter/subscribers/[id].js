// Admin-only endpoint: DELETE /admin/api/newsletter/subscribers/[id]

import { canManageNodeAdmin } from "../../../../../src/lib/rbac.ts";
import { createNewsletterStore } from "../../../../_shared/newsletter-store.js";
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

export async function onRequestDelete(context) {
  const { params, data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) {
    return json(
      { error: "forbidden", message: "Se requiere rol 'admin' para eliminar suscriptores." },
      403,
    );
  }

  const id = String(params?.id || "").trim();
  if (!id) {
    return json({ error: "INVALID_ID", message: "ID requerido." }, 400);
  }

  const store = createNewsletterStore(env);
  const deleted = await store.deleteSubscriber(id);
  if (!deleted) {
    return json({ error: "NOT_FOUND", message: "Suscriptor no encontrado." }, 404);
  }

  return json({ ok: true, id }, 200);
}
