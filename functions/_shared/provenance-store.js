// Re-export del store de provenance (v21) desde el paquete Node-L0, para que
// functions/ (L5) y mcp-server (L4) compartan LA MISMA implementación D1/SQLite.
export { createProvenanceStore } from "@portaless/trust-storage-adapters/provenance-store";
