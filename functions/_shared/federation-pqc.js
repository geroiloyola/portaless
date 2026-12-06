// v0.9.0 — Firmas hibridas (Ed25519 + ML-DSA-65) para el feed de federacion.
// Capa del nodo (functions/): src/lib/content-federation.ts sigue siendo el
// nucleo satelite zero-deps que firma/verifica la mitad Ed25519; este modulo
// anade la mitad ML-DSA-65 con separacion de dominio (apw-federation) y
// verificacion fail-closed: si el sobre declara hibrido, AMBAS firmas deben
// verificar; los feeds legados Ed25519-only siguen verificando igual.

import {
  canonicalizeFederationPayload,
  signFederationFeed,
  verifyFederationFeed,
} from "../../src/lib/content-federation.ts";
import {
  PQC_HYBRID_ALG,
  base64UrlToBytes,
  domainSeparatedMessage,
} from "./pqc-hybrid.js";

let mlDsa65Module = null;

async function loadMlDsa() {
  if (mlDsa65Module) return mlDsa65Module;
  const mod = await import("@noble/post-quantum/ml-dsa.js");
  mlDsa65Module = mod.ml_dsa65;
  return mlDsa65Module;
}

function bufferToB64u(bytes) {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Emite el feed con sobre hibrido: `signature` conserva la forma Ed25519
 * clasica (retrocompatible con peers v0.8) y anade `signature.pqc` con la
 * firma ML-DSA-65 sobre el MISMO payload canonico (sin `signature`).
 */
export async function signFederationFeedHybrid(input) {
  const signed = await signFederationFeed(input.feedBody, input.ed25519PrivateKeyJwk, input.publicKeyB64);
  const { signature: _ignored, ...payloadWithoutSig } = signed;
  const canonical = canonicalizeFederationPayload(payloadWithoutSig);
  const secretKey = base64UrlToBytes(input.mlDsa65SecretKeyB64u);
  if (!secretKey) throw new Error("Invalid ML-DSA-65 secret key (base64url expected)");
  const mlDsa = await loadMlDsa();
  const mlSig = mlDsa.sign(domainSeparatedMessage("apw-federation", canonical), secretKey);
  return {
    ...signed,
    signature: {
      ...signed.signature,
      pqc: {
        alg: PQC_HYBRID_ALG,
        mlDsa65: bufferToB64u(mlSig),
      },
    },
  };
}

/**
 * Verificacion fail-closed del feed: primero la mitad Ed25519 (nucleo
 * existente), luego — solo si el sobre declara `signature.pqc` hibrido — la
 * mitad ML-DSA-65 sobre el mismo payload canonico. Un sobre hibrido con la
 * mitad PQC ausente, alterada o con clave no coincidente RECHAZA el feed.
 *
 * v0.13.0 pinning: cuando el peer ya tiene clave ML-DSA-65 registrada
 * (`expectedMlDsa65PublicKeyB64u`), un feed sin `signature.pqc` tambien
 * RECHAZA: aceptar solo Ed25519 permitiria a un CRQC sustituir el feed.
 */
export async function verifyFederationFeedHybrid(input) {
  const base = await verifyFederationFeed(
    input.rawFeed,
    input.expectedOrigin,
    input.expectedDid,
    input.expectedPublicKeyB64
  );
  if (!base.ok) {
    return { ok: false, code: base.code, message: base.message };
  }
  const feed = base.feed;
  const pqc = feed.signature?.pqc;

  if (!pqc) {
    // v0.13.0 pinning: si el peer ya tiene una clave ML-DSA-65 registrada (trust
    // anchor), un feed sin sobre PQC es un downgrade: se rechaza fail-closed en
    // vez de "verificar" solo la mitad Ed25519, que un CRQC podria haber roto.
    if (input.expectedMlDsa65PublicKeyB64u) {
      return {
        ok: false,
        code: "INVALID_SIGNATURE",
        message: "El peer tiene una clave ML-DSA-65 pineada y el feed no trae sobre PQC: fail-closed.",
      };
    }
    // Feed legado Ed25519-only de un peer sin clave PQC registrada.
    return { ok: true, feed, hybridVerified: false };
  }

  if (pqc.alg !== PQC_HYBRID_ALG || typeof pqc.mlDsa65 !== "string" || !pqc.mlDsa65) {
    return {
      ok: false,
      code: "INVALID_SIGNATURE",
      message: "Sobre PQC hibrido declarado pero incompleto: fail-closed.",
    };
  }
  if (!input.expectedMlDsa65PublicKeyB64u) {
    return {
      ok: false,
      code: "INVALID_SIGNATURE",
      message: "El peer declara firma hibrida pero no hay clave ML-DSA-65 registrada.",
    };
  }
  const { signature: _ignored, ...payloadWithoutSig } = feed;
  const canonical = canonicalizeFederationPayload(payloadWithoutSig);
  const pub = base64UrlToBytes(input.expectedMlDsa65PublicKeyB64u);
  const sig = base64UrlToBytes(pqc.mlDsa65);
  if (!pub || !sig) {
    return { ok: false, code: "INVALID_SIGNATURE", message: "Clave o firma ML-DSA-65 ilegibles." };
  }
  try {
    const mlDsa = await loadMlDsa();
    if (!mlDsa.verify(sig, domainSeparatedMessage("apw-federation", canonical), pub)) {
      return { ok: false, code: "INVALID_SIGNATURE", message: "Firma ML-DSA-65 del feed inválida (fail-closed)." };
    }
  } catch {
    return {
      ok: false,
      code: "INVALID_SIGNATURE",
      message: "La cripto poscuántica no está disponible para verificar el sobre híbrido.",
    };
  }
  return { ok: true, feed, hybridVerified: true };
}
