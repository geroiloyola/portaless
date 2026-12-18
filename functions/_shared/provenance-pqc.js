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
  PQC_HYBRID_SCHEMA_V2,
  SLH_SEAL_SCHEMA,
  signHybrid,
  verifyHybrid,
  sealGusTimestamp,
  verifySlhTimestampSeal,
  jcsCanonicalize,
  sha256Hex,
  bytesToBase64Url,
  base64UrlToBytes,
} from "./pqc-hybrid.js";
import { formatGusTimestampV1Utc } from "../../src/lib/lineage-summary.ts";
import { unixSecondsToTcjSeconds, formatGusCanonicalV2Tcj } from "../../src/lib/gus-time.ts";
import { GST_REPLAY_SCOPE } from "@portaless/persistence-migrations/replay-store";

export const PROVENANCE_PQC_DOMAIN = "apw-provenance";
export const GST_V2_SEAL_SCHEMA = "gst-v2";
export const GST_V2_DEFAULT_REPLAY_TTL_SEC = 300;
/**
 * Corte de Fase 3 / Lote 3.1: las firmas híbridas emitidas por identidades
 * enroladas/pineadas tras esta fecha deben ser sobre v2 (minVersion: 2).
 * Los artefactos anteriores siguen verificando como v1 (solo lectura).
 */
export const PQC_HYBRID_V2_CUTOVER_AT = "2026-12-18T00:00:00.000Z";

function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Construye y firma un sobre GST v2 (gst_version "2.0", escala TCJ real con
 * IERS-C-2026.1) sobre el event_hash: preimagen canónica
 * `GUS3-GST-V2\0 || JCS(payload sin sigs)` firmada por Ed25519 (WebCrypto) y
 * ML-DSA-65 (@noble, contexto "GUS2-TS"), igual que verifyGstV2Offline.
 */
async function buildGstV2Envelope(input) {
  const {
    eventHash,
    issuer,
    kid,
    ed25519PrivateKeyJwk,
    mlDsa65SecretKeyB64u,
    nowMs,
    seq = 0,
    policyVersion = "gus-sec-v1",
    kidClassical = "ed25519-default",
    kidPqc = "mldsa65-default",
  } = input;
  if (typeof eventHash !== "string" || !/^sha256:[0-9a-f]{64}$/.test(eventHash)) {
    throw new Error("buildGstV2Envelope: eventHash debe ser sha256:<64 hex>");
  }
  if (typeof issuer !== "string" || !issuer.trim()) {
    throw new Error("buildGstV2Envelope: issuer es obligatorio");
  }
  const { GST_V2_DOMAIN } = await import("@verared/gerarion-time");
  const { ml_dsa65 } = await import("@noble/post-quantum/ml-dsa.js");
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const unixSeconds = Math.floor(now / 1000);
  const nanos = (now - unixSeconds * 1000) * 1e6;
  const tcj = unixSecondsToTcjSeconds(unixSeconds, { nanos, strict: true });
  if (tcj === null) throw new Error("buildGstV2Envelope: instante fuera del horizonte IERS-C-2026.1");
  const ts = formatGusCanonicalV2Tcj(now, { strict: true });
  if (!ts) throw new Error("buildGstV2Envelope: no se pudo derivar el ts canónico TCJ");

  const edPriv = await crypto.subtle.importKey(
    "jwk",
    ed25519PrivateKeyJwk,
    { name: "Ed25519" },
    true,
    ["sign"]
  );
  const edPrivJwk = await crypto.subtle.exportKey("jwk", edPriv);
  const edPubX = edPrivJwk.x;
  if (typeof edPubX !== "string" || !edPubX) throw new Error("buildGstV2Envelope: clave Ed25519 sin x pública");
  const pubClassical = bytesToHex(base64UrlToBytes(edPubX));
  const resolvedKid =
    typeof kid === "string" && kid.trim() ? kid : `k-${(await sha256Hex(edPubX)).slice(0, 16)}`;

  const mlSecret = base64UrlToBytes(mlDsa65SecretKeyB64u);
  if (!mlSecret) throw new Error("buildGstV2Envelope: clave ML-DSA-65 inválida");
  const mlPub = ml_dsa65.internal.getPublicKey(mlSecret);
  const pubPqc = bytesToHex(mlPub);

  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);

  const alg = "HYBRID-ED25519-ML-DSA-65";
  const payload = {
    gst_version: "2.0",
    ts,
    ins: Number(tcj),
    nanos,
    scale: "TCJ",
    event_hash: eventHash,
    kid: resolvedKid,
    issuer,
    nonce: bytesToHex(nonceBytes),
    seq,
    policy_version: policyVersion,
    alg,
    alg_classical: "ED25519",
    alg_pqc: "ML-DSA-65",
    kid_classical: kidClassical,
    kid_pqc: kidPqc,
    pub_classical: pubClassical,
    pub_pqc: pubPqc,
  };
  const body = new TextEncoder().encode(jcsCanonicalize(payload));
  const message = new Uint8Array(GST_V2_DOMAIN.length + body.length);
  message.set(GST_V2_DOMAIN, 0);
  message.set(body, GST_V2_DOMAIN.length);
  const edSig = new Uint8Array(await crypto.subtle.sign("Ed25519", edPriv, message));
  const mlSig = ml_dsa65.sign(message, mlSecret, { context: new TextEncoder().encode("GUS2-TS") });
  return {
    ...payload,
    sigs: { alg, sigs: { ed25519: bytesToHex(edSig), mldsa: bytesToHex(mlSig) } },
  };
}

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

  // Emision opcional de un sobre GST v2 ya construido (schema "gst-v2").
  if (gstV2?.envelope && typeof gstV2.envelope === "object") {
    pqc.slhSeal = JSON.stringify({ schema: GST_V2_SEAL_SCHEMA, envelope: gstV2.envelope });
    return pqc;
  }

  // Fase 3 / Lote 3.1: con par de claves híbridas la EMISIÓN POR DEFECTO del
  // sello de procedencia es gst-v2 (TCJ real + firma híbrida sobre el
  // event_hash). El sello v1 (SLH-DSA) queda como ruta explícita
  // (sealFormat: "v1") para compatibilidad histórica, o como fallback cuando
  // no hay par híbrido.
  if (ed25519PrivateKeyJwk && mlDsa65SecretKeyB64u && input.sealFormat !== "v1") {
    const envelope = await buildGstV2Envelope({
      eventHash: event.event_hash,
      issuer: typeof input.issuer === "string" && input.issuer.trim() ? input.issuer : "portaless-node",
      kid: typeof input.kid === "string" && input.kid.trim() ? input.kid : undefined,
      ed25519PrivateKeyJwk,
      mlDsa65SecretKeyB64u,
      nowMs: Number.isFinite(input.nowMs) ? input.nowMs : undefined,
      seq: Number.isSafeInteger(input.seq) && input.seq >= 0 ? input.seq : 0,
    });
    pqc.slhSeal = JSON.stringify({ schema: GST_V2_SEAL_SCHEMA, envelope });
    return pqc;
  }

  if (slh?.secretKeyB64u) {
    const gusTimestamp =
      typeof slh.gusTimestamp === "string" && slh.gusTimestamp
        ? slh.gusTimestamp
        : formatGusTimestampV1Utc(slh.utcTimestamp ?? new Date());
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

/** ISO-8601 estricto (fecha + hora + segundos, TZ `Z` o `±HH:MM`), alineado con votes.js. */
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function parseStrictIsoMs(value) {
  if (typeof value !== "string") return Number.NaN;
  const trimmed = value.trim();
  if (!ISO_DATETIME_RE.test(trimmed)) return Number.NaN;
  return Date.parse(trimmed);
}

/**
 * Resuelve `minVersion` (1 | 2) para el sobre híbrido de un evento de provenance
 * con validación ISO-8601 estricta y comparación numérica de timestamp (H-2):
 *   - Ausente (`undefined` / `null`): verificación histórica en solo lectura (`minVersion: 1`).
 *   - Presente pero malformado (`"invalid"`, `""`, `NaN`, tipo inválido): fail-closed (`minVersion: 2`).
 *   - `cutoverAt` ausente o malformado: cae al default seguro `PQC_HYBRID_V2_CUTOVER_AT`.
 *   - Comparación numérica `Date.parse`: `>= cutoverMs` -> `2`, `< cutoverMs` -> `1`.
 */
function resolveProvenanceHybridMinVersion(artifactCreatedAt, cutoverAt) {
  if (artifactCreatedAt === undefined || artifactCreatedAt === null) {
    return 1;
  }
  const artifactMs = parseStrictIsoMs(artifactCreatedAt);
  if (!Number.isFinite(artifactMs)) {
    return 2;
  }
  const cutoverMsRaw = parseStrictIsoMs(cutoverAt);
  const cutoverMs = Number.isFinite(cutoverMsRaw)
    ? cutoverMsRaw
    : Date.parse(PQC_HYBRID_V2_CUTOVER_AT);
  return artifactMs >= cutoverMs ? 2 : 1;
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
    // Anti-downgrade por corte (Lote 3.1 + H-2 Lote 3.2): artefactos emitidos
    // tras el cutover (o con artifactCreatedAt malformado) exigen sobre v2
    // (fail-closed); los históricos pre-corte siguen aceptando v1 en solo lectura.
    // Si el caller no pasa artifactCreatedAt pero el evento persistido trae
    // createdAt, se toma del campo persistido del evento.
    const rawArtifactCreatedAt =
      input.artifactCreatedAt !== undefined ? input.artifactCreatedAt : evidence.createdAt;
    const minVersion = resolveProvenanceHybridMinVersion(rawArtifactCreatedAt, input.cutoverAt);
    const verified = await verifyHybrid({
      domain: PROVENANCE_PQC_DOMAIN,
      payload: evidence.eventHash,
      envelope,
      ed25519PublicKey,
      mlDsa65PublicKeyB64u,
      requirePqc: true,
      minVersion,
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
