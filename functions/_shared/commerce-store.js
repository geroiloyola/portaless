// Re-export del store de commerce (M-20A/B) desde el paquete Node-L0, para que
// functions/ (L5), plugin-sandbox (L3) y mcp-server (L4) compartan LA MISMA
// implementacion D1/SQLite/InMemory (mismo patron que provenance-store.js).
// La implementacion viva en packages/trust-storage-adapters/src/commerce-store.mjs.
export * from "@portaless/trust-storage-adapters/commerce-store";
