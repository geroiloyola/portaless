// Resolucion del actor para las superficies nuevas de v0.11.0.
//
// Dos credenciales validas:
//   - Cookie de sesion del panel (/admin/*), con rol RBAC.
//   - API key `pk_live_...` con el scope minimo requerido.
//
// Fail-closed: sin credencial valida no hay actor. Una API key con scope
// insuficiente es 403 (la key existe y es valida), nunca 401.

import { AuthService } from "@portaless/auth/service";
import { createUsersStore, createSessionStore } from "@portaless/auth/store-factory";
import { canManageNodeAdmin, canPublishOrSchedule } from "../../src/lib/rbac.ts";
import { bearerTokenFromRequest, parseApiKeyToken, verifyApiKey } from "./api-keys.js";
import { getCookie } from "./request-security.js";
import { isTrustedRequestOrigin } from "./request-origin.js";

export const SESSION_COOKIE_NAME = "portaless_session";

/** Metodos que mutan estado: la cookie de sesion los expone a CSRF. */
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * v0.13.0: una mutacion autenticada por COOKIE es CSRF-able; una por
 * `Authorization: Bearer pk_live_...` no (el navegador no la adjunta sola).
 * Se exige el mismo chequeo de origen que functions/admin/_middleware.js y se
 * falla cerrado (403) ante un origen cross-site o ausente.
 */
export function isCrossSiteCookieMutation(request, env = {}) {
  const method = String(request?.method ?? "GET").toUpperCase();
  if (!MUTATING_METHODS.has(method)) return false;
  return !isTrustedRequestOrigin(request, env, { requireOrigin: true });
}

/** True cuando la request trae un Bearer con forma de API key de Portaless. */
export function hasApiKeyBearer(request) {
  const token = bearerTokenFromRequest(request);
  return token !== null && parseApiKeyToken(token) !== null;
}

/** Actor de sesion desde la cookie, o null. Nunca lanza. */
export async function readSessionActor(request, env = {}) {
  const token = getCookie(request, SESSION_COOKIE_NAME);
  if (!token) return null;
  try {
    const usersStore = await createUsersStore(env);
    const sessionStore = await createSessionStore(env);
    const session = await new AuthService(usersStore, sessionStore).validateSession(token);
    if (!session) return null;
    return { type: "session", username: session.username, role: session.role, token };
  } catch {
    return null;
  }
}

/**
 * Actor para endpoints de contenido (Content API v1): sesion admin/editor o
 * API key con `requiredScope`.
 */
export async function requireContentActor(context, requiredScope) {
  const { request, env = {} } = context;
  const session = await readSessionActor(request, env);
  if (session) {
    if (isCrossSiteCookieMutation(request, env)) {
      return { ok: false, status: 403, error: "invalid_request_origin" };
    }
    if (!canPublishOrSchedule(session.role)) {
      return { ok: false, status: 403, error: "forbidden" };
    }
    return { ok: true, actor: session };
  }
  const verified = await verifyApiKey(request, requiredScope, env);
  if (!verified.ok) return { ok: false, status: verified.status, error: verified.error };
  return { ok: true, actor: { type: "api_key", id: verified.apiKey.id, scopes: verified.apiKey.scopes } };
}

/**
 * Actor para endpoints del panel que tambien aceptan API key
 * (webhooks:manage). La sesion debe ser admin del nodo.
 */
export async function requireNodeAdminOrApiKey(context, requiredScope) {
  const { request, env = {} } = context;
  const user = context?.data?.user;
  if (user) {
    if (!canManageNodeAdmin(user.role)) return { ok: false, status: 403, error: "forbidden" };
    return { ok: true, actor: { type: "session", username: user.username, role: user.role } };
  }
  const session = await readSessionActor(request, env);
  if (session) {
    if (!canManageNodeAdmin(session.role)) return { ok: false, status: 403, error: "forbidden" };
    return { ok: true, actor: session };
  }
  const verified = await verifyApiKey(request, requiredScope, env);
  if (!verified.ok) return { ok: false, status: verified.status, error: verified.error };
  return { ok: true, actor: { type: "api_key", id: verified.apiKey.id, scopes: verified.apiKey.scopes } };
}
