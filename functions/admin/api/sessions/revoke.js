// POST /admin/api/sessions/revoke -- revoca sesiones del usuario.
//
//   { "scope": "others" }  -> cierra todas las demas, conserva la actual
//   { "scope": "current" } -> cierra solo la actual
//
// Cualquier otro valor se rechaza fail-closed (400). La revocacion es un
// `revoked_at`: el guard de sesion la descarta en el siguiente request.

import { canReadAdmin } from "../../../../src/lib/rbac.ts";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";
import { SESSION_COOKIE_NAME } from "../../../_shared/api-auth.js";
import { getCookie } from "../../../_shared/request-security.js";
import { readJsonBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import { createSessionStore } from "@portaless/auth/store-factory";

const VALID_SCOPES = new Set(["current", "others"]);
const MAX_BODY_BYTES = 4 * 1024;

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

export async function onRequestPost(context) {
  const { request, env = {} } = context;
  const user = context?.data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canReadAdmin(user.role)) return json({ error: "forbidden" }, 403);

  let body;
  try {
    body = await readJsonBodyLimited(request, MAX_BODY_BYTES, { requireObject: true });
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return json({ error: "request_too_large" }, 413);
    return json({ error: "invalid_json_body" }, 400);
  }

  const scope = typeof body?.scope === "string" ? body.scope.trim() : "";
  if (!VALID_SCOPES.has(scope)) return json({ error: "invalid_scope" }, 400);

  const store = await createSessionStore(env);
  const token = getCookie(request, SESSION_COOKIE_NAME);

  if (scope === "current") {
    if (typeof store.destroy !== "function" || !token) return json({ error: "not_configured" }, 501);
    await store.destroy(token);
    // La cookie deja de ser valida: se borra en el cliente.
    return json({ ok: true, revoked: 1, message: "Sesión actual cerrada." }, 200, {
      "set-cookie": `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
    });
  }

  if (typeof store.listForUser !== "function" || typeof store.revokeOthers !== "function") {
    return json({ error: "not_configured" }, 501);
  }
  const sessions = await store.listForUser(user.username, token);
  const current = sessions.find((session) => session.current);
  const revoked = await store.revokeOthers(user.username, current?.id ?? null);
  return json({ ok: true, revoked, message: "Las demás sesiones fueron cerradas." });
}
