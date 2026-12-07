/**
 * CSP-safe Service Worker registration helper for Portaless PWA.
 * Registers /sw.js only on HTTPS or localhost when supported by the browser.
 */

export function canRegisterServiceWorker(loc: Pick<Location, "protocol" | "hostname">): boolean {
  if (loc.protocol === "https:") return true;
  return loc.hostname === "localhost" || loc.hostname === "127.0.0.1";
}

export function registerPwaServiceWorker(baseUrl = "/"): void {
  if (typeof window === "undefined" || typeof navigator === "undefined") return;
  if (!("serviceWorker" in navigator)) return;
  if (!canRegisterServiceWorker(window.location)) return;

  const cleanBase = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const swUrl = `${cleanBase}/sw.js`;
  const scope = cleanBase ? `${cleanBase}/` : "/";

  window.addEventListener("load", () => {
    navigator.serviceWorker.register(swUrl, { scope }).catch(() => {
      // Fail quietly when SW registration is blocked by browser privacy settings or subpaths.
    });
  });
}
