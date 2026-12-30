// M-20A — GET /api/commerce/auth/verify?token=...
// Canjea un magic link: verifica hash no expirado ni consumido, marca
// consumed_at atomicamente (anti-replay), marca el email como verificado y
// emite una sesion de lector (purpose "session", TTL 30 dias) en la cookie
// portaless_member_session con HttpOnly; Secure; SameSite=Lax; Path=/.
// Responde 302 a "next" (solo paths same-origin; default "/").

import { getCookie } from "../../../_shared/request-security.js";
import { commerceGate, commerceJson } from "../../../_shared/commerce-http.js";
import {
  createCommerceStore,
  generateOpaqueToken,
  hashCommerceToken,
  newCommerceId,
} from "../../../_shared/commerce-store.js";

export const MEMBER_SESSION_COOKIE = "portaless_member_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function safeNextParam(raw) {
  if (typeof raw !== "string" || raw === "") return "/";
  // Solo paths same-origin: sin esquema, sin //, sin backslashes ni control.
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || /[\x00-\x1f]/.test(raw)) return "/";
  return raw.slice(0, 500);
}

export function buildMemberSessionCookie(token, { maxAgeSec }) {
  const parts = [
    `${MEMBER_SESSION_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
  ];
  if (typeof maxAgeSec === "number") parts.push(`Max-Age=${maxAgeSec}`);
  return parts.join("; ");
}

export async function onRequestGet(context) {
  const { request, env = {} } = context;
  const gate = commerceGate(env);
  if (gate) return gate;

  const url = new URL(request.url);
  const token = url.searchParams.get("token") ?? "";
  const next = safeNextParam(url.searchParams.get("next"));
  if (!token) return commerceJson({ error: "missing_token" }, 400);

  const store = await createCommerceStore(env);
  try {
    const tokenHash = hashCommerceToken(token);
    const magicSession = await store.getSessionByTokenHash(tokenHash);
    const now = new Date();
    const valid =
      magicSession &&
      magicSession.purpose === "magic_link" &&
      !magicSession.consumedAt &&
      !magicSession.revokedAt &&
      Date.parse(magicSession.expiresAt) > now.getTime();
    if (!valid) {
      return commerceJson({ error: "invalid_or_expired_token" }, 401);
    }

    // Consumo atomico anti-replay: si otro request ya lo consumio, falla.
    const consumed = await store.consumeSession(magicSession.id, now.toISOString());
    if (!consumed) {
      return commerceJson({ error: "invalid_or_expired_token" }, 401);
    }

    // Email verificado + sesion de lector de 30 dias.
    await store.updateMember(magicSession.memberId, {
      emailVerifiedAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    const member = await store.getMemberById(magicSession.memberId);
    if (!member || member.status !== "active") {
      return commerceJson({ error: "member_not_active" }, 403);
    }

    const sessionToken = generateOpaqueToken(32);
    await store.createSession({
      id: newCommerceId("sess"),
      memberId: member.id,
      tokenHash: hashCommerceToken(sessionToken),
      purpose: "session",
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
      createdAt: now.toISOString(),
    });

    return new Response(null, {
      status: 302,
      headers: {
        location: next,
        "set-cookie": buildMemberSessionCookie(sessionToken, { maxAgeSec: Math.floor(SESSION_TTL_MS / 1000) }),
        "cache-control": "no-store",
      },
    });
  } finally {
    await store.close?.();
  }
}

// Re-export para los endpoints hermanos (logout / content delivery).
export { getCookie };
