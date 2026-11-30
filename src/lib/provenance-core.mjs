// Re-export del motor de provenance declarada (v21). La implementación única
// vive en @portaless/trust-storage-adapters (Node-L0) para que L4 (mcp-server)
// y L5 (src/functions/scripts) la compartan sin duplicar nada.
export * from "@portaless/trust-storage-adapters/provenance-core";
