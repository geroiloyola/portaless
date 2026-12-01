// Re-export del nucleo de politicas de trust (Node-L0) para que functions/,
// src/ y tests compartan LA MISMA implementacion. La regla de cero-dependencias
// aplica solo a los 4 archivos del updater (sign-release-manifest/upgrade-core),
// no a este shim (los consumers corren con node_modules o bundle).
export * from "@portaless/trust-storage-adapters/trust-policy-core";
