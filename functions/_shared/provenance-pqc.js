// v0.9.0 — Adjunta y verifica evidencia PQC en la cadena de provenance:
//   1. Firma hibrida Ed25519 + ML-DSA-65 (dominio apw-provenance) sobre el
//      event_hash del evento — liga la evidencia al evento exacto de la cadena.
//   2. Sello de larga vida SLH-DSA (FIPS 205) sobre (subjectDid + contentHash
//      + gt-*), usando la matematica determinista GUS del nucleo.
// Verificacion fail-closed: si el evento declara sobre hibrido o sello,
// cualquier mitad ausente/alterada RECHAZA. Eventos legados (columnas NULL)
// siguen verificando como hoy (retrocompatible, sin downgrade silencioso:
// el evento no esta marcado como hibrido).
//
// v1.9.0 (Fase 2, Lote 2.2): el sello se despacha por su campo `schema`:
//   - "portaless-gus-seal/v1" (o ausencia legacy en filas historicas v1)
//     -> verificador SLH-DSA actual, intacto e inmutable.
//   - "gst-v2" -> verificacion offline GST v2 (@verared/gerarion-time,
//     import lazy solo en esta rama) + anti-replay opcional sobre
//     gst_replay_nonces (migracion v28) via SQLiteReplayStore.
//   - cualquier otro schema (desconocido, vacio, tipo invalido)
//     -> UNSUPPORTED_SEAL_SCHEMA (fail-closed). NUNCA hay un flag global
//     allowLegacyV1 ni fallback silencioso entre esquemas.

import {
  PQC_HYBRID_ALG,
  SLH_SEAL_SCHEMA,
  signHybrid,
  verifyHybrid,
  sealGusTimestamp,
  verifySlhTimestampSeal,
} from "./pqc-hybrid.js";
import { formatGusTimestamp } from "../../src/lib/lineage-summary.ts";
import { GST_REPLAY_SCOPE } from "@portaless/persistence-migrations/replay-store";

export const PROVENANCE_PQC_DOMAIN = "apw-provenance";
export const GST_V2_SEAL_SCHEMA = "gst-v2";
export const GST_V2_DEFAULT_REPLAY_TTL_SEC = 300;

/**
 * Construye la evidencia PQC de un evento de provenance recien firmado.
 * `event` es el evento canonico retornado por appendProvenanceEvent (usa su
 * event_hash como payload de la firma hibrida).
 */
export async function buildProvenancePqc(input) {
  const { event, ed25519PrivateKeyJwk, mlDsa65SecretKeyB64u, slh, gstV2 } = input;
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

  // Emision opcional del sello GST v2 (schema "gst-v2"); por defecto sigue
  // la emision v1 (SLH-DSA) sin cambios.
  if (gstV2?.envelope && typeof gstV2.envelope === "object") {
    pqc.slhSeal = JSON.stringify({ schema: GST_V2_SEAL_SCHEMA, envelope: gstV2.envelope });
    return pqc;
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
    if (!seal || typeof seal !== "object" || Array.isArray(seal)) {
      return { ok: false, reason: "slh_seal_unreadable" };
    }
    const schema = seal.schema;
    if (schema === GST_V2_SEAL_SCHEMA) {
      const gst = await verifyGstV2Seal(seal, input);
      if (!gst.ok) return gst;
      result.seal = true;
    } else if (schema === undefined || schema === null || schema === SLH_SEAL_SCHEMA) {
      // v1 historico (ausencia legacy de schema incluida): verificador actual
      // intacto, que ademas exige su propio schema cuando esta presente.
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
    } else {
      // Schema desconocido, vacio o de tipo invalido: fail-closed, sin
      // fallback a v1 ni a ningun otro esquema.
      return { ok: false, reason: "UNSUPPORTED_SEAL_SCHEMA" };
    }
  }

  return { ok: true, ...result };
}

/**
 * Rama gst-v2 del sello: verificacion offline del sobre GST v2 con
 * @verared/gerarion-time (import lazy: la ruta v1 nunca lo carga) exigiendo
 * emisor autorizado (trustedIssuers obligatorio, fail-closed) y event_hash
 * exacto, seguida de anti-replay opcional sobre gst_replay_nonces (v28).
 */
async function verifyGstV2Seal(seal, input) {
  const envelope = seal.envelope;
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    return { ok: false, reason: "gst_v2_envelope_missing" };
  }
  if (typeof envelope.kid !== "string" || envelope.kid.trim().length === 0) {
    return { ok: false, reason: "gst_v2_kid_missing" };
  }
  const eventHash = input.evidence?.eventHash;
  if (typeof eventHash !== "string" || !eventHash) {
    return { ok: false, reason: "gst_v2_event_hash_missing" };
  }
  let verifyGstV2Offline = null;
  try {
    ({ verifyGstV2Offline } = await import("@verared/gerarion-time"));
  } catch {
    return { ok: false, reason: "gst_v2_backend_unavailable" };
  }
  if (typeof verifyGstV2Offline !== "function") {
    return { ok: false, reason: "gst_v2_backend_unavailable" };
  }
  const trustedIssuers =
    input.trustedIssuers && typeof input.trustedIssuers === "object" ? input.trustedIssuers : {};
  const res = await verifyGstV2Offline(envelope, eventHash, { trustedIssuers });
  if (!res || res.sealed !== true) {
    const code = typeof res?.code === "string" && res.code ? res.code : "invalid";
    return { ok: false, reason: `gst_v2_${code}` };
  }
  const replayStore = input.replayStore ?? null;
  if (replayStore) {
    const nonce = envelope.nonce;
    const issuerId = envelope.issuer;
    if (typeof nonce !== "string" || !nonce || typeof issuerId !== "string" || !issuerId) {
      return { ok: false, reason: "gst_v2_replay_input_missing" };
    }
    const nowSec = Number.isFinite(input.nowSec) ? input.nowSec : Math.floor(Date.now() / 1000);
    const ttlSec =
      Number.isFinite(input.replayTtlSec) && input.replayTtlSec > 0
        ? input.replayTtlSec
        : GST_V2_DEFAULT_REPLAY_TTL_SEC;
    const consumed = await replayStore.consumeNonce({
      scope: GST_REPLAY_SCOPE,
      issuerId,
      nonce,
      nowSec,
      ttlSec,
    });
    if (!consumed || consumed.ok !== true) {
      const code = consumed?.code === "REPLAY_DETECTED" ? "REPLAY_DETECTED" : `replay_${consumed?.code ?? "error"}`;
      return { ok: false, reason: code };
    }
  }
  return { ok: true };
}
