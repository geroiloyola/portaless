// Re-export del núcleo criptográfico compartido. La implementación única vive
// en @portaless/trust-storage-adapters (Node-L0) para que tanto L5
// (src/functions/scripts) como L4 (mcp-server) la reutilicen sin duplicar
// primitivas: canonical JSON, did:key, base58/base64url, Ed25519, SHA-256.
export * from "@portaless/trust-storage-adapters/ed25519-signing-core";
