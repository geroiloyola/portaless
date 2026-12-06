// GET /admin/api/sessions -- sesiones activas del usuario autenticado.
//
// Nunca devuelve el token de sesion ni su hash: la vista se arma con el id
// publico de cada fila (columna `sessions.id`), mas created_at, last_seen_at,
// expires_at y un user_agent saneado. `current` marca la sesion de la request.
//
// Modo GitHub Directo / estatico: esta ruta no existe (no hay Functions), asi
// que el panel no la consulta y no se generan 404 en consola.

import { canReadAdmin } from "../../../src/lib/rbac.ts";
import { configErrorPayload } from "../../_shared/config-errors.js";
import { withSecurityHeaders } from "../../_shared/security-headers.js";
import { createSessionStore } from "@portaless/auth/store-factory";
import { SESSION_COOKIE_NAME } from "../../_shared/api-auth.js";
import { getCookie } from "../../_shared/request-security.js";

const MAX_USER_AGENT_LENGTH = 180;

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

/** Sanea el user agent: sin caracteres de control y acotado en longitud. */
export function sanitizeUserAgent(raw) {
  if (typeof raw !== "string") return null;
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return null;
  return clean.slice(0, MAX_USER_AGENT_LENGTH);
}

export async function onRequestGet(context) {
  const { request, env = {} } = context;
  const user = context?.data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canReadAdmin(user.role)) return json({ error: "forbidden" }, 403);

  const store = await createSessionStore(env);
  if (typeof store.listForUser !== "function") {
    return json(configErrorPayload("not_configured"), 501);
  }

  const token = getCookie(request, SESSION_COOKIE_NAME);
  const sessions = await store.listForUser(user.username, token);

  // La sesion en curso se marca tambien por comparacion directa: si el store
  // no pudo identificar el hash (p. ej. cookie ya rotada) queda sin marcar.
  const payload = sessions
    .filter((session) => session.id)
    .map((session) => ({
      id: session.id,
      createdAt: session.createdAt,
      lastSeenAt: session.lastSeenAt ?? null,
      expiresAt: session.expiresAt,
      userAgent: sanitizeUserAgent(session.userAgent),
      current: Boolean(session.current),
    }));

  return json({ sessions: payload });
}
