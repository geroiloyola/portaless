// v0.9.0 — Verificacion hibrida (Ed25519 + ML-DSA-65) para Web Bot Auth.
//
// Un agente declara clave hibrida cuando su JWK de directorio lleva
// alg "ed25519+ml-dsa-65" con AMBAS claves publicas:
//   { kty: "OKP", crv: "Ed25519", x: <b64u ed25519>, pub: <b64u ml-dsa-65>,
//     alg: "ed25519+ml-dsa-65" }
// La mitad Ed25519 la verifica el verificador existente
// (@verared/trust-layer verifyWebBotAuthRequest, sin cambios); este modulo
// verifica la mitad ML-DSA-65 sobre el MISMO signature base RFC 9421
// (reconstruido con la logica estandar del RFC) exigida en el header
// adicional `Signature-Pqc`. Fail-closed: si el directorio declara hibrido,
// la mitad PQC ausente, alterada o con clave no coincidente RECHAZA con 401.

import {
  PQC_HYBRID_ALG,
  base64UrlToBytes,
  buildSignatureBase,
  domainSeparatedMessage,
  parseSignatureInput,
  parseSignatureHeader,
  verifyMlDsa65,
} from "./pqc-hybrid.js";

export const BOT_AUTH_PQC_DOMAIN = "apw-bot-auth";
export const BOT_AUTH_PQC_HEADER = "signature-pqc";
export const HYBRID_BOT_AUTH_ALG = PQC_HYBRID_ALG;

/** true cuando el JWK del directorio del agente declara clave hibrida. */
export function isHybridAgentKeyJwk(jwk) {
  return (
    !!jwk &&
    typeof jwk === "object" &&
    jwk.alg === PQC_HYBRID_ALG &&
    typeof jwk.x === "string" &&
    !!jwk.x &&
    typeof jwk.pub === "string" &&
    !!jwk.pub
  );
}

/**
 * Verifica la mitad ML-DSA-65 del sobre hibrido del agente. Solo se invoca
 * cuando el directorio declara clave hibrida (isHybridAgentKeyJwk) — para
 * agentes Ed25519-only o ML-DSA-only el flujo existente no cambia.
 * Devuelve { ok, reason }.
 */
export async function verifyHybridBotAuth({ request, keyRecordJwk }) {
  if (!isHybridAgentKeyJwk(keyRecordJwk)) {
    return { ok: false, reason: "hybrid_key_not_declared" };
  }
  const signatureInputHeader = request.headers.get("signature-input");
  const parsed = parseSignatureInput(signatureInputHeader ?? "");
  if (!parsed) {
    return { ok: false, reason: "hybrid_signature_input_missing" };
  }
  const base = buildSignatureBase(request, parsed);
  if (base === null) {
    return { ok: false, reason: "hybrid_signature_base_unbuildable" };
  }
  const pqcHeaderValue = request.headers.get(BOT_AUTH_PQC_HEADER);
  if (typeof pqcHeaderValue !== "string" || !pqcHeaderValue.trim()) {
    return { ok: false, reason: "hybrid_signature_missing" };
  }
  const pqcSignature = parseSignatureHeader(pqcHeaderValue, parsed.label);
  if (!pqcSignature || !pqcSignature.length) {
    return { ok: false, reason: "hybrid_signature_missing" };
  }
  // b64u -> verifyMlDsa65 espera b64u; parseSignatureHeader ya entrego bytes.
  let b64u = "";
  for (const b of pqcSignature) b64u += String.fromCharCode(b);
  const signatureB64u = btoa(b64u).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const verified = await verifyMlDsa65(
    domainSeparatedMessage(BOT_AUTH_PQC_DOMAIN, base),
    signatureB64u,
    keyRecordJwk.pub
  );
  if (verified === null) return { ok: false, reason: "pqc_unavailable" };
  if (verified !== true) return { ok: false, reason: "hybrid_signature_invalid" };
  return { ok: true, reason: "ok" };
}

export { base64UrlToBytes };
