// Re-export del firmante del nodo (v21) desde el paquete compartido Node-L0,
// para que functions/ (L5) y mcp-server (L4) usen LA MISMA implementación.
export { resolveNodeSigner, PROVENANCE_SITE_ID } from "@portaless/trust-storage-adapters/provenance-signer";
