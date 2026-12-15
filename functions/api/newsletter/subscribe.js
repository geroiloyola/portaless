// Public endpoint: POST /api/newsletter/subscribe
// Double opt-in subscription with honeypot, rate-limit, SHA-256 hashed tokens,
// and neutral 202 Accepted response without email enumeration.

import {
  buildConfirmationNewsletterEmail,
  normalizeSubscriberEmail,
  sendEmailViaProvider,
} from "../../../src/lib/newsletter.ts";
import {
  createNewsletterStore,
  generateOpaqueToken,
  getNewsletterProviderConfig,
  hashNewsletterToken,
} from "../../_shared/newsletter-store.js";
import { checkPublicRateLimit } from "../../_shared/public-rate-limit-store.js";
import { getClientIp } from "../../_shared/client-ip.js";
import { readBodyLimited, RequestBodyTooLargeError } from "../../_shared/read-body-limited.js";
import { withSecurityHeaders } from "../../_shared/security-headers.js";

const NEWSLETTER_RATE_BUCKET = "newsletter-subscribe";
const NEWSLETTER_RATE_WINDOW_MS = 15 * 60 * 1000;

function json(body, status = 200, extraHeaders = {}) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        ...extraHeaders,
      },
    }),
  );
}

const NEUTRAL_MESSAGE =
  "Si el correo es válido y aún no está confirmado, recibirás un enlace de confirmación.";

export async function onRequestPost(context) {
  const { request, env = {} } = context;

  let body;
  try {
    const raw = await readBodyLimited(request, 8192);
    body = raw ? JSON.parse(raw) : {};
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) {
      return json({ error: "PAYLOAD_TOO_LARGE", message: "Cuerpo demasiado grande." }, 413);
    }
    return json({ error: "INVALID_JSON", message: "JSON inválido." }, 400);
  }

  // Honeypot anti-bot: responder 202 silenciosamente sin tocar DB ni enviar correo
  if (
    (typeof body.website === "string" && body.website.trim() !== "") ||
    (typeof body.hp === "string" && body.hp.trim() !== "") ||
    (typeof body.company === "string" && body.company.trim() !== "")
  ) {
    return json({ ok: true, message: NEUTRAL_MESSAGE }, 202);
  }

  // SEC-10b: un solo helper de IP (x-portaless-client-ip > cf-connecting-ip >
  // x-forwarded-for > "unknown"), en vez de leer los headers a mano.
  const clientIp = getClientIp(request);
  const maxReqs = Math.max(1, Number(env.NEWSLETTER_RATE_LIMIT_MAX || 10));
  const rl = await checkPublicRateLimit({
    env,
    bucket: NEWSLETTER_RATE_BUCKET,
    key: clientIp,
    max: maxReqs,
    windowMs: NEWSLETTER_RATE_WINDOW_MS,
  });
  if (!rl.allowed) {
    return json(
      { error: "RATE_LIMITED", message: "Demasiadas solicitudes. Intenta más tarde." },
      429,
      { "retry-after": String(rl.retryAfterSec) }
    );
  }

  const email = normalizeSubscriberEmail(body.email);
  if (!email) {
    return json({ error: "INVALID_EMAIL", message: "Dirección de correo inválida." }, 400);
  }

  let config;
  try {
    config = await getNewsletterProviderConfig(env);
  } catch (err) {
    return json({ error: "CONFIG_ERROR", message: err?.message || "Error de configuración." }, 500);
  }

  if (
    !config ||
    !config.provider ||
    !config.fromEmail ||
    (config.provider !== "webhook" && !config.apiKey)
  ) {
    return json(
      {
        error: "NOT_CONFIGURED",
        message: "El servicio de newsletter no está configurado en este nodo.",
      },
      501,
    );
  }

  const confirmToken = generateOpaqueToken(24);
  const unsubToken = generateOpaqueToken(24);
  const confirmTokenHash = await hashNewsletterToken(confirmToken);
  const unsubTokenHash = await hashNewsletterToken(unsubToken);

  const store = createNewsletterStore(env);
  const { outcome } = await store.upsertPendingSubscriber(email, confirmTokenHash, unsubTokenHash);

  if (outcome === "pending") {
    const reqUrl = new URL(request.url);
    const origin = (env.SITE_URL || reqUrl.origin).replace(/\/+$/, "");
    const siteTitle = env.SITE_TITLE || "Portaless";
    const confirmUrl = `${origin}/api/newsletter/confirm?token=${encodeURIComponent(confirmToken)}`;
    const unsubscribeUrl = `${origin}/api/newsletter/unsubscribe?token=${encodeURIComponent(unsubToken)}`;

    const mail = buildConfirmationNewsletterEmail({
      siteTitle,
      siteUrl: origin,
      confirmUrl,
      unsubscribeUrl,
    });

    const fetchImpl = typeof env.__newsletterFetch === "function" ? env.__newsletterFetch : fetch;
    const delivery = await sendEmailViaProvider(
      config,
      {
        to: email,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        headers: mail.headers,
      },
      fetchImpl,
    );
    if (!delivery.ok) {
      return json(
        {
          error: "DELIVERY_FAILED",
          message: "No se pudo enviar el correo de confirmación.",
        },
        502,
      );
    }
  }

  return json({ ok: true, message: NEUTRAL_MESSAGE }, 202);
}
