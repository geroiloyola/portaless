// v0.9.0 — Adjunta y verifica evidencia PQC en la cadena de provenance:
//   1. Firma hibrida Ed25519 + ML-DSA-65 (dominio apw-provenance) sobre el
//      event_hash del evento — liga la evidencia al evento exacto de la cadena.
//   2. Sello de larga vida SLH-DSA (FIPS 205) sobre (subjectDid + contentHash
//      + gt-*), usando la matematica determinista GUS del nucleo.
// Verificacion fail-closed: si el evento declara sobre hibrido o sello,
// cualquier mitad ausente/alterada RECHAZA. Eventos legados (columnas NULL)
// siguen verificando como hoy (retrocompatible, sin downgrade silencioso:
// el evento no esta marcado como hibrido).

import {
  PQC_HYBRID_ALG,
  signHybrid,
  verifyHybrid,
  sealGusTimestamp,
  verifySlhTimestampSeal,
} from "./pqc-hybrid.js";
import { formatGusTimestamp } from "../../src/lib/lineage-summary.ts";

export const PROVENANCE_PQC_DOMAIN = "apw-provenance";

/**
 * Construye la evidencia PQC de un evento de provenance recien firmado.
 * `event` es el evento canonico retornado por appendProvenanceEvent (usa su
 * event_hash como payload de la firma hibrida).
 */
export async function buildProvenancePqc(input) {
  const { event, ed25519PrivateKeyJwk, mlDsa65SecretKeyB64u, slh } = input;
  if (!event?.event_hash) throw new Error("buildProvenancePqc: event.event_hash is required");
  const pqc = { hybridAlg: null, hybridSignature: null, slhSeal: null };

  if (ed25519PrivateKeyJwk && mlDsa65SecretKeyB64u) {
    const envelope = await signHybrid({
      domain: PROVENANCE_PQC_DOMAIN,
      payload: event.event_hash,
      ed25519PrivateKeyJwk,
      mlDsa65SecretKeyB64u,
    });
    pqc.hybridAlg = envelope.alg;
    pqc.hybridSignature = JSON.stringify(envelope);
  }

  if (slh?.secretKeyB64u) {
    const gusTimestamp =
      typeof slh.gusTimestamp === "string" && slh.gusTimestamp
        ? slh.gusTimestamp
        : formatGusTimestamp(slh.utcTimestamp ?? new Date());
    if (!gusTimestamp) throw new Error("buildProvenancePqc: could not derive a canonical gt-* timestamp");
    const seal = await sealGusTimestamp({
      subjectDid: slh.subjectDid,
      contentHash: slh.contentHash,
      gusTimestamp,
      utcTimestamp: typeof slh.utcTimestamp === "string" ? slh.utcTimestamp : new Date(slh.utcTimestamp ?? Date.now()).toISOString(),
      version: slh.version ?? 1,
      keyId: slh.keyId ?? "slh-node-1",
      secretKeyB64u: slh.secretKeyB64u,
    });
    pqc.slhSeal = JSON.stringify(seal);
  }

  return pqc;
}

/**
 * Verifica la evidencia PQC persistida de un evento (fail-closed).
 * `evidence` es lo retornado por store.getEventPqcEvidence(eventId).
 */
export async function verifyProvenancePqc(input) {
  const { evidence, ed25519PublicKey, mlDsa65PublicKeyB64u, slhPublicKeyB64u, expected } = input;
  if (!evidence) return { ok: false, reason: "missing_evidence" };
  const result = { hybrid: false, seal: false };

  if (evidence.hybridAlg) {
    if (evidence.hybridAlg !== PQC_HYBRID_ALG) {
      return { ok: false, reason: "hybrid_alg_unknown" };
    }
    let envelope = null;
    try {
      envelope = JSON.parse(evidence.hybridSignature ?? "null");
    } catch {
      return { ok: false, reason: "hybrid_signature_unreadable" };
    }
    // El evento esta marcado como hibrido: un sobre degradado a Ed25519-only
    // (sin mlDsa65) no puede colarse como si la mitad PQC no existiera.
    if (envelope?.alg !== PQC_HYBRID_ALG) {
      return { ok: false, reason: "hybrid_alg_downgrade" };
    }
    const verified = await verifyHybrid({
      domain: PROVENANCE_PQC_DOMAIN,
      payload: evidence.eventHash,
      envelope,
      ed25519PublicKey,
      mlDsa65PublicKeyB64u,
      requirePqc: true,
    });
    if (!verified.valid) {
      return { ok: false, reason: `hybrid_${verified.reason}` };
    }
    result.hybrid = true;
  }

  if (evidence.slhSeal) {
    let seal = null;
    try {
      seal = JSON.parse(evidence.slhSeal);
    } catch {
      return { ok: false, reason: "slh_seal_unreadable" };
    }
    if (!slhPublicKeyB64u) return { ok: false, reason: "slh_public_key_missing" };
    const verifiedSeal = await verifySlhTimestampSeal({
      seal,
      publicKeyB64u: slhPublicKeyB64u,
      expected,
    });
    if (!verifiedSeal.valid) {
      return { ok: false, reason: `slh_${verifiedSeal.reason}` };
    }
    result.seal = true;
  }

  return { ok: true, ...result };
}
