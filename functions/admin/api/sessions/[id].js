// DELETE /admin/api/sessions/:id -- revoca una sesion concreta del usuario.
//
// La revocacion es un `revoked_at` (soft): el guard de sesion
// (AuthService.validateSession -> SessionStore.get) descarta la fila en el
// mismo request siguiente, sin esperar a que expire. Solo se puede revocar una
// sesion propia: el id se busca siempre acotado por `username`.

import { canReadAdmin } from "../../../../src/lib/rbac.ts";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";
import { createSessionStore } from "@portaless/auth/store-factory";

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

export async function onRequestDelete(context) {
  const user = context?.data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canReadAdmin(user.role)) return json({ error: "forbidden" }, 403);

  const id = typeof context?.params?.id === "string" ? context.params.id.trim() : "";
  if (!id || id.length > 64) return json({ error: "invalid_session_id" }, 400);

  const store = await createSessionStore(context?.env ?? {});
  if (typeof store.revokeById !== "function") return json({ error: "not_configured" }, 501);

  const revoked = await store.revokeById(id, user.username);
  if (!revoked) return json({ error: "not_found" }, 404);
  return json({ ok: true, message: "Sesión revocada." });
}
