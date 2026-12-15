// Cloudflare Pages Function -- segundo paso de login cuando el usuario
// tiene 2FA activo. POST /admin/login-mfa recibe { code } y lee el challenge
// de la cookie HttpOnly portaless_mfa_challenge (SEC-10a, v1.3.2): antes
// llegaba como query param ?challenge=<token> en el redirect de /admin/login
// y como campo challengeToken del body, exponiendo el token en URLs, logs e
// historial del navegador.
//
// Solo exporta POST: GET /admin/login-mfa cae a la pagina estatica
// (src/pages/admin/login-mfa.astro), igual en Cloudflare Pages y en el runtime Node.
//
// La cookie lleva Secure solo en HTTPS, igual que login.js: en self-hosted por
// HTTP en una IP de red local el navegador descartaria una cookie Secure.
//
// El challenge se lee de createMfaChallengeStore(env), el mismo store donde
// login.js lo guardo. Los fallos se cuentan ahi (maximo MFA_MAX_ATTEMPTS),
// asi que repartir intentos entre isolates no saltea el limite. La cookie
// se limpia al completar la verificacion y cuando el challenge ya no existe
// en el store (invalido, expirado o consumido).

import { AuthService } from "@portaless/auth/service";
import {
  createUsersStore,
  createSessionStore,
  createMfaChallengeStore,
  createRateLimitStore,
} from "@portaless/auth/store-factory";
import {
  LOGIN_WINDOW_MS,
  mfaVerifyLimit,
  recordMfaVerifyAttempt,
} from "@portaless/auth/login-rate-limit";
import { clientIpFromHeaders } from "@portaless/auth/password-reset-rate-limit";
import {
  InvalidContentLengthError,
  InvalidJsonBodyError,
  readJsonBodyLimited,
  RequestBodyTooLargeError,
} from "../_shared/read-body-limited.js";
import { isTrustedRequestOrigin } from "../_shared/request-origin.js";
import {
  sessionCookie,
  getCookie,
  clearMfaChallengeCookie,
  MFA_CHALLENGE_COOKIE_NAME,
} from "../_shared/request-security.js";
import { createBackupCodeVerifier } from "../_shared/totp-backup-codes.js";

function json(body, status, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function retryAfterSeconds(windowStart) {
  return Math.max(1, Math.ceil((windowStart + LOGIN_WINDOW_MS - Date.now()) / 1000));
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!isTrustedRequestOrigin(request, env, { requireOrigin: true })) {
    return json({ success: false, error: "Origen de solicitud inválido." }, 403);
  }

  let body;
  try {
    body = await readJsonBodyLimited(request, 8 * 1024, { requireObject: true });
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return json({ success: false, error: "La solicitud supera el tamaño permitido." }, 413);
    }
    if (error instanceof InvalidContentLengthError || error instanceof InvalidJsonBodyError) {
      return json({ success: false, error: "Cuerpo de la solicitud inválido." }, 400);
    }
    return json({ success: false, error: "Cuerpo de la solicitud inválido." }, 400);
  }

  // SEC-10a: el challenge llega en la cookie HttpOnly, no en el body ni en la URL.
  const challengeToken = getCookie(request, MFA_CHALLENGE_COOKIE_NAME);
  const { code } = body || {};
  if (typeof challengeToken !== "string" || !challengeToken || typeof code !== "string" || !code) {
    return json({ success: false, error: "Faltan challenge o code." }, 400);
  }

  // N-03: presupuesto dedicado por IP para verificacion de codigos MFA.
  const rateLimitStore = await createRateLimitStore(env);
  const clientIp = clientIpFromHeaders(request.headers, env);
  const mfaAttempt = await recordMfaVerifyAttempt(rateLimitStore, clientIp, Date.now(), mfaVerifyLimit(env));
  if (mfaAttempt.overLimit) {
    return json(
      { success: false, error: "rate_limited" },
      429,
      { "Retry-After": String(retryAfterSeconds(mfaAttempt.windowStart)) }
    );
  }

  const usersStore = await createUsersStore(env);
  const sessionStore = await createSessionStore(env);
  const mfaChallengeStore = await createMfaChallengeStore(env);
  const authService = new AuthService(usersStore, sessionStore, undefined, undefined, mfaChallengeStore);

  // v0.11.0: un codigo de respaldo de un solo uso vale como segundo factor
  // cuando el usuario no tiene la app TOTP a mano. El consumo es atomico y el
  // limite de intentos por IP (recordMfaVerifyAttempt, arriba) sigue aplicando.
  const result = await authService.completeMfaLogin(challengeToken, code, {
    userAgent: request.headers.get("user-agent"),
    backupCodes: createBackupCodeVerifier(env),
  });

  if (!result.success || !result.session) {
    // Si el challenge ya no existe en el store (invalido, expirado o ya
    // consumido), la cookie no tiene sentido: se limpia de inmediato.
    const stillValid = await mfaChallengeStore.get(challengeToken, Date.now());
    const extra = stillValid ? {} : { "Set-Cookie": clearMfaChallengeCookie(request, env) };
    return json({ success: false, error: result.error }, 401, extra);
  }

  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  headers.append("Set-Cookie", sessionCookie(result.session.token, request, env));
  // SEC-10a: la verificacion completa consume el challenge -> se limpia la cookie.
  headers.append("Set-Cookie", clearMfaChallengeCookie(request, env));

  return new Response(JSON.stringify({ success: true }), { status: 200, headers });
}
