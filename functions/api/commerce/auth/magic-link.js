// M-20A — POST /api/commerce/auth/magic-link
// Inicio de sesion de lectores por magic link (100 % aislado de /admin/):
// rate-limit por IP, token aleatorio de 32 bytes del que SOLO se guarda su
// SHA-256 (TTL 15 min, purpose "magic_link") y despacho de correo via
// @portaless/email-transport. Si el correo no esta configurado responde 503
// claro. NUNCA devuelve el token en la respuesta HTTP en produccion (solo con
// PORTALESS_DEV_MODE explicito, mismo precedente que los tokens de recuperacion).

import { getClientIp } from "../../../_shared/client-ip.js";
import { checkPublicRateLimit } from "../../../_shared/public-rate-limit-store.js";
import { readBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import { commerceGate, commerceJson } from "../../../_shared/commerce-http.js";
import {
  createCommerceStore,
  generateOpaqueToken,
  hashCommerceToken,
  newCommerceId,
  normalizeCommerceEmail,
} from "../../../_shared/commerce-store.js";
import { publicOriginFromEnv } from "../../../_shared/public-origin.js";

const RATE_BUCKET = "commerce-magic-link";
const RATE_WINDOW_MS = 15 * 60 * 1000;
const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
const MAX_BODY_BYTES = 8192;

const NEUTRAL_MESSAGE =
  "Si el correo es válido y tiene acceso, recibirás un enlace de ingreso.";

function isDevMode(env = {}) {
  const raw = String(env?.PORTALESS_DEV_MODE ?? "").trim().toLowerCase();
  return raw === "true" || raw === "1";
}

async function loadEmailSettings(env) {
  try {
    const { createSiteSettingsStore } = await import("@portaless/dashboard/site-settings");
    const { parseEmailSettings } = await import("@portaless/email-transport/config");
    const store = await createSiteSettingsStore(env);
    return await parseEmailSettings(store);
  } catch {
    return null;
  }
}

export async function onRequestPost(context) {
  const { request, env = {} } = context;
  const gate = commerceGate(env);
  if (gate) return gate;

  let body;
  try {
    const raw = await readBodyLimited(request, MAX_BODY_BYTES);
    body = raw ? JSON.parse(raw) : {};
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) {
      return commerceJson({ error: "payload_too_large" }, 413);
    }
    return commerceJson({ error: "invalid_json" }, 400);
  }

  const clientIp = getClientIp(request);
  const maxReqs = Math.max(1, Number(env.COMMERCE_AUTH_RATE_LIMIT_MAX || 5));
  const rl = await checkPublicRateLimit({
    env,
    bucket: RATE_BUCKET,
    key: clientIp,
    max: maxReqs,
    windowMs: RATE_WINDOW_MS,
  });
  if (!rl.allowed) {
    return commerceJson({ error: "rate_limited" }, 429, { "retry-after": String(rl.retryAfterSec) });
  }

  const email = normalizeCommerceEmail(body.email);
  if (!email) return commerceJson({ error: "invalid_email" }, 400);

  const emailSettings = await loadEmailSettings(env);
  const provider = emailSettings?.provider;
  const from = emailSettings?.from;
  if (!provider || provider.kind === "none" || !from) {
    return commerceJson(
      { error: "email_not_configured", message: "El nodo no tiene un transporte de correo configurado (site_settings email.*)." },
      503
    );
  }

  // F-16: origen público fail-closed. Sin PORTALESS_PUBLIC_URL NO se genera el
  // enlace desde el Host arbitrario del request (host-header poisoning): 503
  // antes de crear miembro/sesión, salvo dev local explícito con
  // PORTALESS_ALLOW_REQUEST_ORIGIN=1.
  const configuredOrigin = publicOriginFromEnv(env);
  const allowRequestOrigin = String(env?.PORTALESS_ALLOW_REQUEST_ORIGIN ?? "").trim() === "1";
  if (!configuredOrigin && !allowRequestOrigin) {
    return commerceJson(
      {
        error: "public_origin_not_configured",
        message: "El nodo no tiene PORTALESS_PUBLIC_URL configurada; no se puede generar un enlace de ingreso confiable.",
      },
      503
    );
  }

  const store = await createCommerceStore(env);
  try {
    // Miembro get-or-create: el magic link tambien sirve para activar el correo.
    let member = await store.getMemberByEmail(email);
    const now = new Date();
    if (!member) {
      member = await store.createMember({
        id: newCommerceId("member"),
        email,
        status: "active",
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });
    }
    if (member.status !== "active") {
      // Suspendido/revocado: respuesta neutra, no se envie nada.
      return commerceJson({ ok: true, message: NEUTRAL_MESSAGE }, 202);
    }

    const token = generateOpaqueToken(32);
    const expiresAt = new Date(now.getTime() + MAGIC_LINK_TTL_MS).toISOString();
    await store.createSession({
      id: newCommerceId("sess"),
      memberId: member.id,
      tokenHash: hashCommerceToken(token),
      purpose: "magic_link",
      expiresAt,
      createdAt: now.toISOString(),
    });

    const origin = (configuredOrigin ?? new URL(request.url).origin).replace(/\/+$/, "");
    const verifyUrl = `${origin}/api/commerce/auth/verify?token=${encodeURIComponent(token)}`;

    try {
      // Inyeccion de transporte para tests (mismo patron que
      // env.__PORTALESS_DIRECTORY_FETCHER en el resto del Core). En produccion
      // siempre se usa el transporte real de @portaless/email-transport.
      const injected =
        typeof env.__PORTALESS_COMMERCE_EMAIL_SENDER === "function"
          ? env.__PORTALESS_COMMERCE_EMAIL_SENDER
          : null;
      const sendEmailFn =
        injected ?? (await import("@portaless/email-transport/send")).sendEmail;
      await sendEmailFn(provider, {
        from,
        to: email,
        subject: "Tu enlace de ingreso",
        text: `Hola,\n\nUsa este enlace para ingresar (válido 15 minutos):\n${verifyUrl}\n\nSi no lo pediste, ignora este correo.`,
      });
    } catch (err) {
      return commerceJson(
        { error: "email_delivery_failed", message: "No se pudo despachar el correo de ingreso." },
        503
      );
    }

    // Respuesta neutra anti-enumeracion. El token SOLO aparece en dev mode
    // explicito (nunca en produccion).
    const payload = { ok: true, message: NEUTRAL_MESSAGE };
    if (isDevMode(env)) payload.devToken = token;
    return commerceJson(payload, 202);
  } finally {
    await store.close?.();
  }
}
