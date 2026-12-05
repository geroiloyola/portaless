// v0.9.0 — Adaptador node-side de ML-DSA-65 (FIPS 204) para los scripts del
// Core. Este modulo NO es zero-deps y NO se envia a satélites (no está en los
// corePaths): importa @noble/post-quantum directamente. Los scripts zero-deps
// (sign-release-manifest.mjs, upgrade-core.mjs) lo cargan de forma perezosa
// via import dinamico, de modo que siguen arrancando en checkouts sin
// node_modules; sin este adaptador disponible, la verificación híbrida falla
// de forma cerrada ("pqc_unavailable").
//
// PORTALESS_PQC_ML_DSA_IMPL permite apuntar a un adaptador alternativo.

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

/** Genera un par ML-DSA-65 determinista a partir de una semilla de 32 bytes. */
export function keygenMlDsa65(seedBytes) {
  return ml_dsa65.keygen(seedBytes);
}

/** Firma payload con la clave secreta ML-DSA-65 (forma expandida de @noble). */
export function signMlDsa65(payloadBytes, secretKey) {
  return ml_dsa65.sign(payloadBytes, secretKey);
}

/** Verifica una firma ML-DSA-65 cruda (bytes). true/false, nunca lanza. */
export function verifyMlDsa65(payloadBytes, signatureBytes, publicKeyBytes) {
  try {
    return ml_dsa65.verify(signatureBytes, payloadBytes, publicKeyBytes);
  } catch {
    return false;
  }
}

function decodeB64Url(input) {
  const b64 = String(input).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(Buffer.from(b64, "base64"));
}

/**
 * Adaptador para `options.verifyMlDsa65` de verifyReleaseManifestSignature
 * (src/lib/core-upgrade-core.mjs): recibe base64url y devuelve boolean.
 */
export function verifyMlDsa65B64u(payloadBytes, signatureB64u, publicKeyB64u) {
  const sig = decodeB64Url(signatureB64u);
  const pub = decodeB64Url(publicKeyB64u);
  if (!sig.length || !pub.length) return false;
  return verifyMlDsa65(payloadBytes, sig, pub);
}
