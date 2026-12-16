/* Portaless lightweight offline Service Worker (zero-deps, strict network-only for APIs/auth) */
const CACHE_NAME = "portaless-v1.2.0";
const OFFLINE_URL = "/offline/";

const STATIC_EXT_RE = /\.(?:css|js|mjs|woff2?|svg|png|jpe?g|webp|avif|ico)$/i;

function isNeverCacheRequest(request, url) {
  if (request.method !== "GET") return true;
  if (request.headers && request.headers.has("Authorization")) return true;
  if (url.hostname === "api.github.com") return true;
  if (url.origin !== self.location.origin) return true;
  if (/(?:^|\/)admin(?:\/|$)/i.test(url.pathname)) return true;
  if (/(?:^|\/)api(?:\/|$)/i.test(url.pathname)) return true;
  return false;
}

function isStaticAsset(url) {
  if (url.pathname.startsWith("/_astro/")) return true;
  if (url.pathname === "/manifest.webmanifest") return true;
  return STATIC_EXT_RE.test(url.pathname);
}

function isCacheableResponse(response) {
  if (!response || !response.ok || response.type !== "basic") return false;
  const cc = (response.headers && response.headers.get("Cache-Control")) || "";
  if (/\b(?:no-store|private)\b/i.test(cc)) return false;
  return true;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.add(new Request(OFFLINE_URL, { cache: "reload" })))
      .catch(() => undefined)
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Hard security rule: /admin/*, APIs, GitHub API, authenticated requests, and non-GET are strictly network-only.
  // Segment-boundary match (SEC-09) so subpath deployments (/portaless/admin/,
  // /portaless/api/votes) are network-only too, without treating a public slug
  // like /blog/guia-administracion/ as /admin/.
  if (isNeverCacheRequest(request, url)) {
    return;
  }

  // Public HTML navigation: network-first, cache visited public pages, fallback to /offline/.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (isCacheableResponse(response)) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => undefined);
          }
          return response;
        })
        .catch(() =>
          caches.match(request).then((cached) => cached || caches.match(OFFLINE_URL))
        )
    );
    return;
  }

  // Public same-origin static assets: stale-while-revalidate.
  if (isStaticAsset(url)) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((cached) => {
          const networkPromise = fetch(request)
            .then((response) => {
              if (isCacheableResponse(response)) {
                cache.put(request, response.clone()).catch(() => undefined);
              }
              return response;
            })
            .catch(() => cached);
          return cached || networkPromise;
        })
      )
    );
  }
});
