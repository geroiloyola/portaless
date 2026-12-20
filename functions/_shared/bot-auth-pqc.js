// v0.9.0 — Verificacion hibrida (Ed25519 + ML-DSA-65) para Web Bot Auth.
// v0.14.0 — Soporte del modo ESTANDAR de RFC 9421: dos labels en el mismo par
// de cabeceras Signature-Input + Signature (sig1 Ed25519 + sig2 ML-DSA-65),
// en lugar del header propietario Signature-Pqc.
//
// Un agente declara clave hibrida cuando su JWK de directorio lleva
// alg "ed25519+ml-dsa-65" con AMBAS claves publicas:
//   { kty: "OKP", crv: "Ed25519", x: <b64u ed25519>, pub: <b64u ml-dsa-65>,
//     alg: "ed25519+ml-dsa-65" }
// La mitad Ed25519 la sigue verificando el verificador existente
// (@verared/trust-layer verifyWebBotAuthRequest); este modulo verifica la
// mitad ML-DSA-65 sobre el MISMO signature base RFC 9421 y, en modo
// multi-label, vuelve a verificar tambien la mitad Ed25519 contra la clave del
// directorio (defensa en profundidad: no dependemos de como proyectamos la
// peticion para el verificador externo).
//
// Dos modos, ambos fail-closed:
//   - multi-label (preferido): Signature-Input con exactamente dos miembros,
//     uno alg="ed25519" y otro alg="ml-dsa-65", cubriendo los MISMOS
//     componentes, y Signature con ambas firmas. Si falta una, si los
//     componentes difieren o si alguna firma no valida => 401.
//   - retrocompatible: header Signature-Pqc con la mitad ML-DSA-65 (clientes
//     v0.9.0-v0.13.0).

import {
  PQC_HYBRID_ALG,
  base64UrlToBytes,
  buildSignatureBase,
  domainSeparatedMessage,
  parseSignatureHeader,
  parseSignatureInput,
  parseSignatureInputList,
  verifyHybrid,
  verifyMlDsa65,
} from "./pqc-hybrid.js";

export const BOT_AUTH_PQC_DOMAIN = "apw-bot-auth";
export const BOT_AUTH_PQC_HEADER = "signature-pqc";
export const HYBRID_BOT_AUTH_ALG = PQC_HYBRID_ALG;

/** Algoritmos de los dos labels del modo multi-firma estandar. */
export const BOT_AUTH_MULTI_ED25519_ALG = "ed25519";
export const BOT_AUTH_MULTI_ML_DSA65_ALG = "ml-dsa-65";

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

function signatureValueB64u(headerValue, label) {
  const bytes = parseSignatureHeader(headerValue, label);
  if (!bytes || !bytes.length) return null;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function sameComponents(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  const left = [...a].map((item) => String(item).toLowerCase()).sort();
  const right = [...b].map((item) => String(item).toLowerCase()).sort();
  return left.every((item, index) => item === right[index]);
}

/**
 * Clasifica la cabecera `Signature-Input` de la peticion.
 *   { mode: "single" }                       -> flujo historico (Signature-Pqc)
 *   { mode: "multi", ok: true, ed25519, mlDsa65 }
 *   { mode: "multi", ok: false, reason }     -> fail-closed
 */
export function selectMultiLabelBotAuth(request) {
  const header = request?.headers?.get?.("signature-input");
  const members = parseSignatureInputList(typeof header === "string" ? header : "");
  if (members.length <= 1) return { mode: "single" };
  if (members.length !== 2) {
    return { mode: "multi", ok: false, reason: "multiple_signatures_unsupported" };
  }
  const ed25519 = members.find((member) => (member.algorithm ?? "").toLowerCase() === BOT_AUTH_MULTI_ED25519_ALG);
  const mlDsa65 = members.find((member) =>
    [BOT_AUTH_MULTI_ML_DSA65_ALG, PQC_HYBRID_ALG].includes((member.algorithm ?? "").toLowerCase())
  );
  if (!ed25519 || !mlDsa65) {
    return { mode: "multi", ok: false, reason: "multi_label_algorithms_incomplete" };
  }
  if (!sameComponents(ed25519.coveredComponents, mlDsa65.coveredComponents)) {
    return { mode: "multi", ok: false, reason: "multi_label_components_mismatch" };
  }
  if (ed25519.keyId !== mlDsa65.keyId) {
    // Un atacante no puede colgar su propia firma ML-DSA de la clave declarada
    // por el agente: ambos labels tienen que apuntar al mismo keyid.
    return { mode: "multi", ok: false, reason: "multi_label_keyid_mismatch" };
  }
  return { mode: "multi", ok: true, ed25519, mlDsa65 };
}

/**
 * Proyecta la peticion al miembro Ed25519 para el verificador externo, que
 * hoy solo acepta un miembro por cabecera. Los demas headers no se tocan: el
 * signature base resultante es el mismo que firmo el cliente para ese label.
 */
export function projectMultiLabelRequest(request, member) {
  const signatureHeader = request.headers.get("signature") ?? "";
  const label = member?.label ?? "";
  const raw = signatureHeader.match(
    new RegExp(`(?:^|,\\s*)${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}=:[A-Za-z0-9+/=]+:`)
  );
  if (!raw) return null;
  const headers = new Headers(request.headers);
  headers.set("signature-input", `${label}=${member.signatureParams}`);
  headers.set("signature", raw[0].replace(/^,\s*/, "").trim());
  // Sin cuerpo a proposito: el verificador solo lee cabeceras y componentes
  // derivados de la URL/Metodo, y re-envolver un stream ya consumido rompe el
  // fetch del runtime.
  return new Request(request.url, { method: request.method, headers });
}

async function verifyMultiLabelHalves({ request, keyRecordJwk, multiLabel }) {
  if (!multiLabel?.ok) {
    return { ok: false, reason: multiLabel?.reason ?? "multi_label_invalid" };
  }
  const signatureHeader = request.headers.get("signature");
  if (typeof signatureHeader !== "string" || !signatureHeader.trim()) {
    return { ok: false, reason: "hybrid_signature_missing" };
  }
  const edSignature = signatureValueB64u(signatureHeader, multiLabel.ed25519.label);
  if (!edSignature) return { ok: false, reason: "hybrid_signature_missing" };
  const mlSignature = signatureValueB64u(signatureHeader, multiLabel.mlDsa65.label);
  if (!mlSignature) return { ok: false, reason: "hybrid_signature_missing" };

  const edBase = buildSignatureBase(request, multiLabel.ed25519);
  if (edBase === null) return { ok: false, reason: "hybrid_signature_base_unbuildable" };
  const mlBase = buildSignatureBase(request, multiLabel.mlDsa65);
  if (mlBase === null) return { ok: false, reason: "hybrid_signature_base_unbuildable" };

  // Ed25519 half only here; adjacent verifyMlDsa65() below enforces the PQC half of the multi-label check.
  const edVerified = await verifyHybrid({
    domain: BOT_AUTH_PQC_DOMAIN,
    payload: edBase,
    envelope: { alg: "ed25519", ed25519: edSignature },
    ed25519PublicKey: keyRecordJwk.x,
    requirePqc: false,
  });
  if (!edVerified.valid) return { ok: false, reason: "multi_label_ed25519_invalid" };

  const mlVerified = await verifyMlDsa65(
    domainSeparatedMessage(BOT_AUTH_PQC_DOMAIN, mlBase),
    mlSignature,
    keyRecordJwk.pub
  );
  if (mlVerified === null) return { ok: false, reason: "pqc_unavailable" };
  if (mlVerified !== true) return { ok: false, reason: "hybrid_signature_invalid" };
  return { ok: true, reason: "ok" };
}

/**
 * Verifica la mitad ML-DSA-65 del agente hibrido. Solo se invoca cuando el
 * directorio declara clave hibrida (isHybridAgentKeyJwk) — para agentes
 * Ed25519-only o ML-DSA-only el flujo existente no cambia.
 * Devuelve { ok, reason, mode? }.
 */
export async function verifyHybridBotAuth({ request, keyRecordJwk, multiLabel }) {
  if (!isHybridAgentKeyJwk(keyRecordJwk)) {
    return { ok: false, reason: "hybrid_key_not_declared" };
  }
  const selection = multiLabel ?? selectMultiLabelBotAuth(request);
  if (selection.mode === "multi") {
    return verifyMultiLabelHalves({ request, keyRecordJwk, multiLabel: selection });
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
  const signatureB64u = signatureValueB64u(pqcHeaderValue, parsed.label);
  if (!signatureB64u) {
    return { ok: false, reason: "hybrid_signature_missing" };
  }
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
