// Re-export de la guarda anti-SSRF desde el paquete Node-L0, para que
// functions/ (L5), plugin-sandbox (L3) y mcp-server (L4) compartan LA MISMA
// implementacion (mismo patron que provenance-store.js). La implementacion
// viva en packages/trust-storage-adapters/src/url-guard.mjs: las fronteras de
// capas (scripts/check-architecture-boundaries.mjs) prohíben que los paquetes
// importen L5, y duplicar esta logica es como se cuelan los bypass.
export * from "@portaless/trust-storage-adapters/url-guard";
