// M-20A — Helpers HTTP compartidos por los endpoints de comercio neutrales:
// respuestas JSON consistentes, gate ENABLE_COMMERCE, autenticacion de
// administracion/integracion (sesion admin del panel o API key pk_live_* con
// scope commerce:read / commerce:write) y resolucion de la identidad del sitio
// para el catalogo de agentes.

import { canManageNodeAdmin } from "../../src/lib/rbac.ts";
import { readSessionActor, isCrossSiteCookieMutation } from "./api-auth.js";
import { verifyApiKey } from "./api-keys.js";
import { commerceDisabledResponse, isCommerceEnabled } from "./commerce-store.js";
import { withSecurityHeaders } from "./security-headers.js";

export function commerceJson(body, status = 200, extraHeaders = {}) {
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

/**
 * Gatefail-closed de activacion: si ENABLE_COMMERCE no esta en "true"/"1",
 * devuelve la respuesta 404 commerce_disabled (o null si esta activo).
 */
export function commerceGate(env = {}) {
  return isCommerceEnabled(env) ? null : commerceDisabledResponse();
}

/**
 * Actor para endpoints de administracion/integracion de comercio:
 *   - sesion del panel con rol admin (canManageNodeAdmin), con chequeo CSRF
 *     de origen en mutaciones por cookie (mismo patron que Content API);
 *   - API key pk_live_* con el scope requerido (commerce:read / commerce:write).
 * Devuelve { ok:true, actor } o { ok:false, response }.
 */
export async function requireCommerceActor(context, requiredScope) {
  const { request, env = {} } = context;
  const session = await readSessionActor(request, env);
  if (session) {
    if (isCrossSiteCookieMutation(request, env)) {
      return { ok: false, response: commerceJson({ error: "invalid_request_origin" }, 403) };
    }
    if (!canManageNodeAdmin(session.role)) {
      return { ok: false, response: commerceJson({ error: "forbidden" }, 403) };
    }
    return { ok: true, actor: { type: "session", id: session.username, role: session.role } };
  }
  const verified = await verifyApiKey(request, requiredScope, env);
  if (!verified.ok) {
    return { ok: false, response: commerceJson({ error: verified.error }, verified.status) };
  }
  return { ok: true, actor: { type: "api_key", id: verified.apiKey.id, scopes: verified.apiKey.scopes } };
}

/** grant_source auditado: origen opaco del otorgamiento (api_key:<id> / admin:<id>). */
export function commerceGrantSource(actor) {
  if (!actor) return "unknown";
  return actor.type === "api_key" ? `api_key:${actor.id}` : `admin:${actor.id}`;
}

/**
 * Identidad publica del sitio para el catalogo: nombre, URL y did:apw (null si
 * el nodo todavia no tiene identidad generada — el catalogo lo declara null,
 * nunca inventa una).
 */
export async function resolveCommerceSiteInfo(env = {}, request = null) {
  let did = null;
  try {
    const { createSiteIdentityStore } = await import("@portaless/trust-storage-adapters");
    const store = await createSiteIdentityStore(env);
    const identity = await store?.get?.("default");
    if (identity?.did) did = identity.did;
  } catch {
    did = null;
  }

  let url = "";
  try {
    if (request) {
      const { publicOriginFromEnv } = await import("./public-origin.js");
      url = (publicOriginFromEnv(env, request) || new URL(request.url).origin).replace(/\/+$/, "");
    }
  } catch {
    url = "";
  }

  return {
    name: env?.PORTALESS_SITE_NAME || "Portaless",
    url,
    did,
  };
}
