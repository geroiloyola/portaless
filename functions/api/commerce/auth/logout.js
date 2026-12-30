// M-20A — POST /api/commerce/auth/logout
// Revoca la sesion de lector actual y limpia la cookie portaless_member_session.
// Mutacion por cookie: mismo chequeo de origen anti-CSRF que el resto del Core.

import { isCrossSiteCookieMutation } from "../../../_shared/api-auth.js";
import { getCookie } from "../../../_shared/request-security.js";
import { commerceGate, commerceJson } from "../../../_shared/commerce-http.js";
import { createCommerceStore, hashCommerceToken } from "../../../_shared/commerce-store.js";
import { MEMBER_SESSION_COOKIE, buildMemberSessionCookie } from "./verify.js";

export async function onRequestPost(context) {
  const { request, env = {} } = context;
  const gate = commerceGate(env);
  if (gate) return gate;

  if (isCrossSiteCookieMutation(request, env)) {
    return commerceJson({ error: "invalid_request_origin" }, 403);
  }

  const token = getCookie(request, MEMBER_SESSION_COOKIE);
  const store = await createCommerceStore(env);
  try {
    if (token) {
      const session = await store.getSessionByTokenHash(hashCommerceToken(token));
      if (session) {
        await store.revokeSession(session.id, new Date().toISOString());
      }
    }
  } finally {
    await store.close?.();
  }

  return commerceJson(
    { ok: true },
    200,
    { "set-cookie": buildMemberSessionCookie("", { maxAgeSec: 0 }) }
  );
}
