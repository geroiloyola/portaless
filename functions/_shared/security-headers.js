// A-07: one policy for Node and Cloudflare (mirrored in public/_headers).
// All public/admin scripts are served from 'self' (bundled /_astro/*.js or
// static public/*.js); external analytics scripts are operator-configured over https:.
export const SECURITY_HEADERS = Object.freeze({
  "content-security-policy": [
    "default-src 'self'",
    "script-src 'self' https:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "media-src 'self' https:",
    "connect-src 'self' https:",
    "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com https://player.vimeo.com https://www.openstreetmap.org",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
});

// SEC-02 (v1.3.2): política estricta para /admin/* (coincidencia por segmento,
// case-insensitive, para despliegues en subruta como /portaless/admin/).
// script-src 'self' SIN https: — en el panel no se admite ningún script de
// terceros; connect-src solo abre api.github.com, imprescindible para el
// Modo GitHub Direct $0 (el Fine-Grained PAT vive solo en sessionStorage y
// esta política es la segunda capa que lo protege en despliegues estáticos).
// frame-ancestors 'none' se mantiene en el header HTTP (en <meta> se ignora).
const ADMIN_PATH_RE = /(?:^|\/)admin(?:\/|$)/i;

export const ADMIN_SECURITY_HEADERS = Object.freeze({
  ...SECURITY_HEADERS,
  "content-security-policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "media-src 'self' https:",
    "connect-src 'self' https://api.github.com",
    "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com https://player.vimeo.com https://www.openstreetmap.org",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
});

export function isAdminPath(pathname) {
  return typeof pathname === "string" && ADMIN_PATH_RE.test(pathname);
}

export function securityHeadersFor(pathname) {
  return isAdminPath(pathname) ? ADMIN_SECURITY_HEADERS : SECURITY_HEADERS;
}

export function withSecurityHeaders(response, request) {
  if (!response || typeof response !== "object") return response;
  const headers = new Headers(response.headers);
  let pathname = "";
  try {
    if (request?.url) pathname = new URL(request.url).pathname;
  } catch {
    pathname = "";
  }
  const policy = securityHeadersFor(pathname);
  for (const [name, value] of Object.entries(policy)) {
    // El CSP siempre se fija con la política resuelta para la ruta: la única
    // fuente de un CSP previo es esta misma función (los handlers internos
    // llaman sin request y dejan la política pública), y en /admin/* debe
    // prevalecer la estricta aunque el handler ya hubiera puesto la pública.
    if (name === "content-security-policy" || !headers.has(name)) headers.set(name, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
