// Public endpoint: GET & POST /api/newsletter/unsubscribe?token=... or ?u=...
// One-click unsubscribe via SHA-256 token hash or HMAC-signed subscriber param.

import {
  createNewsletterStore,
  hashNewsletterToken,
  verifySignedUnsubscribeParam,
} from "../../_shared/newsletter-store.js";
import { withSecurityHeaders } from "../../_shared/security-headers.js";

function htmlPage(title, heading, message, status = 200) {
  const esc = (s) =>
    String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const body = `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
</head>
<body>
  <main>
    <h1>${esc(heading)}</h1>
    <p>${esc(message)}</p>
    <p><a href="/">Volver al inicio</a></p>
  </main>
</body>
</html>`;
  return withSecurityHeaders(
    new Response(body, {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    }),
  );
}

async function performUnsubscribe(request, env) {
  const url = new URL(request.url);
  const token = (url.searchParams.get("token") || "").trim();
  const signedParam = (url.searchParams.get("u") || "").trim();
  const store = createNewsletterStore(env);

  if (token) {
    const hash = await hashNewsletterToken(token);
    return store.unsubscribeByTokenHash(hash);
  }
  if (signedParam) {
    const subscriberId = await verifySignedUnsubscribeParam(signedParam, env);
    if (!subscriberId) return null;
    return store.unsubscribeById(subscriberId);
  }
  return undefined;
}

export async function onRequestGet(context) {
  const { request, env = {} } = context;
  const result = await performUnsubscribe(request, env);

  if (result === undefined) {
    return htmlPage(
      "Enlace incompleto — Newsletter",
      "Falta el token de baja",
      "No se proporcionó ningún token válido para darse de baja.",
      400,
    );
  }
  if (!result) {
    return htmlPage(
      "Enlace inválido — Newsletter",
      "Suscripción no encontrada",
      "El enlace de baja es inválido o ya no está disponible.",
      404,
    );
  }

  return htmlPage(
    "Baja completada — Newsletter",
    "Te has dado de baja correctamente",
    "Ya no recibirás más envíos de este newsletter.",
    200,
  );
}

export async function onRequestPost(context) {
  const { request, env = {} } = context;
  const result = await performUnsubscribe(request, env);
  if (result === undefined) {
    return withSecurityHeaders(new Response("Missing token", { status: 400 }));
  }
  if (!result) {
    return withSecurityHeaders(new Response("Not found", { status: 404 }));
  }
  return withSecurityHeaders(new Response("Unsubscribed", { status: 200 }));
}
