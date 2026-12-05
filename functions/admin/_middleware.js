// Cloudflare Pages Function -- middleware exclusivo de las rutas
// /admin/*. Protege el dashboard verificando la cookie de sesion antes de
// servir cualquier ruta bajo este prefijo. Las rutas que se usan ANTES de
// tener sesion (login, 2FA, recuperacion de contrasena, OAuth de login) estan
// en una allowlist de coincidencia exacta: packages/auth/src/public-admin-paths.ts.
//
// ACTUALIZADO: ya no usa stores en memoria hardcodeados. Resuelve el
// backend de persistencia real (D1 en Cloudflare, o SQLite self-hosted)
// via store-factory.ts, coherente con el endpoint de login
// (functions/admin/login.js).

import { AuthService } from "@portaless/auth/service";
import { createUsersStore, createSessionStore } from "@portaless/auth/store-factory";
import { isPublicAdminPath } from "@portaless/auth/public-admin-paths";
import { isTrustedRequestOrigin } from "../_shared/request-origin.js";
import { assertBodySizeLimited, RequestBodyTooLargeError } from "../_shared/read-body-limited.js";
import { getCookie } from "../_shared/request-security.js";
import { hasApiKeyBearer } from "../_shared/api-auth.js";

import { isValidRole, resolveUserId } from "../../src/lib/rbac.ts";

const MAX_ADMIN_MUTATION_BODY_BYTES = 8 * 1024 * 1024;

/**
 * v0.11.0: rutas de /admin/api/ que tambien aceptan API key con scope
 * `webhooks:manage`. La lista es explicita y corta a proposito: cualquier otra
 * ruta de /admin/ sigue exigiendo cookie de sesion. El endpoint de cada ruta
 * valida la API key y su scope (requireNodeAdminOrApiKey), asi que omitir aqui
 * el redirect no abre nada: solo traslada la decision al handler, que falla
 * cerrado.
 */
const API_KEY_CAPABLE_ADMIN_PATHS = Object.freeze(["/admin/api/webhooks"]);

function isApiKeyCapablePath(pathname) {
  return API_KEY_CAPABLE_ADMIN_PATHS.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

function jsonError(error, status) {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export async function onRequest(context) {
  const { request, next, env } = context;
  const url = new URL(request.url);

  if (
    isPublicAdminPath(url.pathname) ||
    (request.method.toUpperCase() === "GET" && url.pathname === "/admin/theme-canvas.css")
  ) {
    return next();
  }

  // Una API key no puede ser CSRF-able (no viaja en cookie), asi que en estas
  // rutas el chequeo de Origin no aplica y la credencial se valida en el
  // handler contra el scope requerido.
  const apiKeyRequest = isApiKeyCapablePath(url.pathname) && hasApiKeyBearer(request);

  if (!apiKeyRequest && ["POST", "PUT", "PATCH", "DELETE"].includes(request.method.toUpperCase())) {
    if (!isTrustedRequestOrigin(request, env, { requireOrigin: true })) {
      return jsonError("invalid_request_origin", 403);
    }
    try {
      // Clone + drain before auth/store work. Endpoint handlers retain the
      // original body, while chunked requests receive the same hard ceiling.
      await assertBodySizeLimited(request.clone(), MAX_ADMIN_MUTATION_BODY_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) return jsonError("request_too_large", 413);
      return jsonError("invalid_request_body", 400);
    }
  }

  const usersStore = await createUsersStore(env);
  const sessionStore = await createSessionStore(env);
  const authService = new AuthService(usersStore, sessionStore);

  const token = getCookie(request, "portaless_session");
  const session = await authService.validateSession(token);

  if (!session) {
    // Sin sesion pero con API key: el handler decide (401/403/200).
    if (apiKeyRequest) return next();
    return new Response(null, {
      status: 302,
      headers: {
        Location: new URL("/admin/login?error=1", url.origin).toString(),
        "Cache-Control": "no-store",
      },
    });
  }

  if (!isValidRole(session.role)) {
    return jsonError("forbidden", 403);
  }

  // v0.11.0: registra last_seen_at y el user agent de la sesion para el
  // listado de sesiones activas. El store lo acota a una escritura por minuto
  // y un fallo aqui nunca invalida la sesion.
  if (typeof sessionStore.touch === "function" && token) {
    try {
      await sessionStore.touch(token, { userAgent: request.headers.get("user-agent") });
    } catch {
      // best-effort
    }
  }

  const enrichedUser = {
    ...session,
    userId: resolveUserId(session),
  };

  // Expuesto como `user` (no solo `session`) porque los endpoints de
  // escritura bajo /admin/* (ver functions/admin/pages/[slug].js) leen
  // context.data.user.role para el guard de permisos server-side. Se
  // mantiene tambien `session` como alias por compatibilidad con codigo
  // existente que ya lo consuma.
  context.data = { ...(context.data || {}), user: enrichedUser, session: enrichedUser };

  return next();
}
