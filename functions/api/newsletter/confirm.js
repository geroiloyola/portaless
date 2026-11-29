// Public endpoint: GET /api/newsletter/confirm?token=...
// Verifies SHA-256 hash of confirmation token, activates subscriber, clears token hash.

import { createNewsletterStore, hashNewsletterToken } from "../../_shared/newsletter-store.js";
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

export async function onRequestGet(context) {
  const { request, env = {} } = context;
  const url = new URL(request.url);
  const token = url.searchParams.get("token") || "";

  if (!token.trim()) {
    return htmlPage(
      "Token requerido — Newsletter",
      "Enlace de confirmación incompleto",
      "Falta el token de confirmación.",
      400,
    );
  }

  const tokenHash = await hashNewsletterToken(token.trim());
  const store = createNewsletterStore(env);
  const subscriber = await store.confirmByTokenHash(tokenHash);

  if (!subscriber) {
    return htmlPage(
      "Enlace inválido — Newsletter",
      "Enlace inválido o expirado",
      "No encontramos una suscripción pendiente asociada a este enlace.",
      404,
    );
  }

  return htmlPage(
    "Suscripción confirmada — Newsletter",
    "¡Suscripción confirmada!",
    "Tu correo ha sido confirmado y recibirás las próximas publicaciones.",
    200,
  );
}
