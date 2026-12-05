// DELETE /admin/api/api-keys/:id -- revoca una API key.
//
// La revocacion es un `revoked_at`: verifyApiKey() la rechaza de inmediato.
// Solo una sesion admin del nodo puede revocar keys.

import { canManageNodeAdmin } from "../../../../src/lib/rbac.ts";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";
import { createApiKeysStore } from "../../../_shared/api-keys.js";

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
  if (!canManageNodeAdmin(user.role)) return json({ error: "forbidden" }, 403);

  const raw = context?.params?.id;
  const id = typeof raw === "string" ? raw.trim() : "";
  if (!id || id.length > 64) return json({ error: "invalid_api_key_id" }, 400);

  const store = await createApiKeysStore(context?.env ?? {});
  if (!store) return json({ error: "not_configured" }, 501);

  const revoked = await store.revoke(id);
  if (!revoked) return json({ error: "not_found" }, 404);
  return json({ ok: true, message: "API key revocada." });
}
