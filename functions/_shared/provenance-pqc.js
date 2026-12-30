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
  verifySlhTimestampSeal,
  jcsCanonicalize,
  sha256Hex,
  bytesToBase64Url,
  base64UrlToBytes,
} from "./pqc-hybrid.js";
import { unixSecondsToTcjSeconds, formatGusCanonicalV2Tcj, getActiveTcjTable, getActiveTcjSequence, registerSignedTcjTable, IERS_C_2026_1_TABLE } from "../../src/lib/gus-time.ts";
import { VERARED_SPEC_ROOT } from "../../src/lib/trust-roots.mjs";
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

  // Fase 4 (v2.1.0): la emisión de sellos v1 (SLH-DSA / sealFormat "v1")
  // está retirada. Cualquier intento explícito falla cerrado; la verificación
  // histórica de portaless-gus-seal/v1 sigue intacta en verifyProvenancePqc.
  if (input.sealFormat !== undefined && input.sealFormat !== GST_V2_SEAL_SCHEMA) {
    const err = new Error(
      `V1_EMISSION_RETIRED: sealFormat "${String(input.sealFormat)}" is no longer supported; buildProvenancePqc emits "${GST_V2_SEAL_SCHEMA}" only`
    );
    err.code = "V1_EMISSION_RETIRED";
    throw err;
  }
  if (slh?.secretKeyB64u) {
    const err = new Error(
      `V1_EMISSION_RETIRED: SLH-DSA v1 seal emission is retired in v2.1.0; use "${GST_V2_SEAL_SCHEMA}"`
    );
    err.code = "V1_EMISSION_RETIRED";
    throw err;
  }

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

  // Emision de un sobre GST v2 ya construido (schema "gst-v2").
  if (gstV2?.envelope && typeof gstV2.envelope === "object") {
    pqc.slhSeal = JSON.stringify({ schema: GST_V2_SEAL_SCHEMA, envelope: gstV2.envelope });
    return pqc;
  }

  // Fase 3/4 (v2.0.0–v2.1.0): con par de claves híbridas la emisión del sello
  // de procedencia es exclusivamente gst-v2 (TCJ real + firma híbrida sobre el
  // event_hash).
  if (ed25519PrivateKeyJwk && mlDsa65SecretKeyB64u) {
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

  return pqc;
}

/** ISO-8601 estricto (fecha + hora + segundos, TZ `Z` o `±HH:MM`), alineado con votes.js. */
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function parseStrictIsoMs(value) {
  if (typeof value !== "string") return Number.NaN;
  if (!ISO_DATETIME_RE.test(value)) return Number.NaN;
  return Date.parse(value);
}

/**
 * Resuelve `minVersion` (1 | 2) para el sobre híbrido de un evento de provenance
 * con validación ISO-8601 estricta y comparación numérica de timestamp (H-2 + H-C):
 *   - Ausente (`undefined` / `null`): fail-closed incondicional (`minVersion: 2`).
 *   - Presente pero malformado (`"invalid"`, `""`, `NaN`, espacios circundantes, tipo inválido): fail-closed (`minVersion: 2`).
 *   - `cutoverAt` ausente o malformado: cae al default seguro `PQC_HYBRID_V2_CUTOVER_AT`.
 *   - Comparación numérica `Date.parse`: solo `< cutoverMs` permite `minVersion: 1`
 *     en solo lectura para eventos históricos firmados/persistidos pre-cutover.
 */
function resolveProvenanceHybridMinVersion(artifactCreatedAt, cutoverAt) {
  if (artifactCreatedAt === undefined || artifactCreatedAt === null) {
    return 2;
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
    // Anti-downgrade por corte (Lote 3.1 + H-2 Lote 3.2 + H-C Fase 4):
    // artefactos emitidos tras el cutover, con fecha ausente en ambas fuentes
    // (input.artifactCreatedAt y evidence.createdAt) o malformada exigen sobre
    // v2 (fail-closed). Solo una fecha ISO-8601 válida pre-cutover proveniente
    // del registro firmado/persistido permite verificación histórica v1.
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

// ---------------------------------------------------------------------------
// M-18 (v2.3.4) — bundles de tabla TCJ firmados (iers-tcj-bundle/v1).
//
// Desacopla src/lib/gus-time.ts de la constante congelada IERS_C_2026_1_TABLE:
// la tabla embebida sigue siendo el bootstrap, y en Modo Nodo se puede cargar
// una tabla TEMPORAL firmada (p. ej. vía PORTALESS_TCJ_BUNDLE_JSON) que extiende
// el horizonte validUntilUnixSeconds. La verificación es fail-closed y NUNCA
// degrada a Ed25519-only:
//   1. forma del bundle (schema iers-tcj-bundle/v1, rootId VERARED-SPEC-ROOT,
//      sequence monótona, coordenadas bigint como strings decimales);
//   2. digest SHA-256 canónico de la tabla recomputado (preimagen JCS idéntica
//      a validateTcjTable de @verared/gerarion-time) === digest declarado;
//   3. preservación inmutable de las 29 filas históricas del bootstrap
//      (prefijo exacto, append-only) y horizonte estrictamente creciente;
//   4. firma HÍBRIDA Ed25519 + ML-DSA-65 (sobre portaless-pqc-hybrid/v2, domain
//      apw-tcj-bundle, minVersion 2) contra la raíz configurada: claves
//      explícitas (opts, tests), env (PORTALESS_TCJ_ROOT_ED25519_JWK /
//      PORTALESS_TCJ_ROOT_MLDSA65_B64U) o anclas SSOT de VERARED_SPEC_ROOT.
//      Sin raíz configurada o con cualquiera de las dos mitades inválida →
//      RECHAZO (pqc_downgrade_rejected / hybrid_*_invalid). Solo tras verificar
//      se llama a registerSignedTcjTable (que re-valida la estructura en
//      src/lib/gus-time.ts, defensa en profundidad).
// ---------------------------------------------------------------------------

export const TCJ_BUNDLE_SCHEMA = "iers-tcj-bundle/v1";
export const TCJ_BUNDLE_DOMAIN = "apw-tcj-bundle";

const TCJ_BOOTSTRAP_ENTRY_COUNT = IERS_C_2026_1_TABLE.entries.length; // 29

/** Preimagen canónica del digest de tabla (idéntica a validateTcjTable de @verared/gerarion-time). */
function tcjTableDigestPreimage(table) {
  return {
    id: table.id,
    smearPolicy: "reject",
    validUntilUnixSeconds: String(table.validUntilUnixSeconds),
    entries: table.entries.map((e) => ({
      fromUnixSeconds: String(e.fromUnixSeconds),
      taiMinusUtcSeconds: e.taiMinusUtcSeconds,
    })),
  };
}

/** Recomputa el digest canónico sha256:<hex> de una tabla TCJ (coords bigint). */
export async function computeTcjTableDigest(table) {
  return `sha256:${await sha256Hex(jcsCanonicalize(tcjTableDigestPreimage(table)))}`;
}

function reviveTcjTableCoords(rawTable) {
  const decimal = /^-?\d+$/;
  if (!rawTable || typeof rawTable !== "object") throw new Error("tcj bundle: table ausente");
  if (typeof rawTable.validUntilUnixSeconds !== "string" || !decimal.test(rawTable.validUntilUnixSeconds)) {
    throw new Error("tcj bundle: validUntilUnixSeconds debe ser string decimal");
  }
  if (!Array.isArray(rawTable.entries)) throw new Error("tcj bundle: entries debe ser array");
  const entries = rawTable.entries.map((e, i) => {
    if (!e || typeof e.fromUnixSeconds !== "string" || !decimal.test(e.fromUnixSeconds)) {
      throw new Error(`tcj bundle: entries[${i}].fromUnixSeconds debe ser string decimal`);
    }
    return { fromUnixSeconds: BigInt(e.fromUnixSeconds), taiMinusUtcSeconds: e.taiMinusUtcSeconds };
  });
  return {
    id: rawTable.id,
    digest: rawTable.digest,
    validUntilUnixSeconds: BigInt(rawTable.validUntilUnixSeconds),
    smearPolicy: rawTable.smearPolicy,
    entries,
  };
}

/** Resuelve las claves públicas de la raíz firmante del bundle (fail-closed si no hay). */
function resolveTcjRootKeys(opts = {}, env = process.env) {
  if (opts.rootEd25519PublicKeyJwk && opts.rootMlDsa65PublicKeyB64u) {
    return { ed25519PublicKeyJwk: opts.rootEd25519PublicKeyJwk, mlDsa65PublicKeyB64u: opts.rootMlDsa65PublicKeyB64u };
  }
  const jwkRaw = typeof env?.PORTALESS_TCJ_ROOT_ED25519_JWK === "string" ? env.PORTALESS_TCJ_ROOT_ED25519_JWK.trim() : "";
  const mlRaw = typeof env?.PORTALESS_TCJ_ROOT_MLDSA65_B64U === "string" ? env.PORTALESS_TCJ_ROOT_MLDSA65_B64U.trim() : "";
  if (jwkRaw && mlRaw) {
    return { ed25519PublicKeyJwk: JSON.parse(jwkRaw), mlDsa65PublicKeyB64u: mlRaw };
  }
  // Anclas SSOT (VERARED_SPEC_ROOT): hoy status bootstrap-pending-ceremony, sin
  // claves pineadas; cuando la ceremonia las publique vivirán aquí.
  const ssot = VERARED_SPEC_ROOT;
  if (ssot && ssot.ed25519PublicKeyJwk && ssot.mlDsa65PublicKeyB64u) {
    return { ed25519PublicKeyJwk: ssot.ed25519PublicKeyJwk, mlDsa65PublicKeyB64u: ssot.mlDsa65PublicKeyB64u };
  }
  return null;
}

/**
 * Verifica un bundle iers-tcj-bundle/v1 fail-closed y, solo si TODO pasa,
 * registra la tabla como activa (registerSignedTcjTable). Lanza Error con la
 * razón en cualquier fallo; la tabla activa no cambia.
 *
 * @param {string|object} bundleOrJson bundle parseado o JSON string
 * @param {{ rootEd25519PublicKeyJwk?: JsonWebKey, rootMlDsa65PublicKeyB64u?: string, env?: object }} opts
 */
export async function verifyAndRegisterTcjBundle(bundleOrJson, opts = {}) {
  const env = opts.env ?? process.env;
  let bundle = bundleOrJson;
  if (typeof bundleOrJson === "string") {
    try {
      bundle = JSON.parse(bundleOrJson);
    } catch {
      throw new Error("tcj bundle: JSON inválido");
    }
  }
  if (!bundle || typeof bundle !== "object") throw new Error("tcj bundle: no es un objeto");
  if (bundle.schema !== TCJ_BUNDLE_SCHEMA) throw new Error(`tcj bundle: schema desconocido (${String(bundle.schema)})`);
  if (bundle.rootId !== VERARED_SPEC_ROOT.rootId) {
    throw new Error(`tcj bundle: rootId ${String(bundle.rootId)} no coincide con ${VERARED_SPEC_ROOT.rootId}`);
  }
  if (!Number.isSafeInteger(bundle.sequence) || bundle.sequence <= getActiveTcjSequence()) {
    throw new Error("tcj bundle: sequence no es monótona respecto de la tabla activa");
  }
  const table = reviveTcjTableCoords(bundle.table);

  // Digest canónico recomputado === declarado.
  const actualDigest = await computeTcjTableDigest(table);
  if (actualDigest !== table.digest) {
    throw new Error(`tcj bundle: digest canónico no coincide (declarado ${String(table.digest)}, actual ${actualDigest})`);
  }
  // Preservación inmutable de las 29 filas históricas (defensa en profundidad;
  // registerSignedTcjTable la re-valida en src/).
  for (let i = 0; i < TCJ_BOOTSTRAP_ENTRY_COUNT; i += 1) {
    const expected = IERS_C_2026_1_TABLE.entries[i];
    const actual = table.entries[i];
    if (!actual || actual.fromUnixSeconds !== expected.fromUnixSeconds || actual.taiMinusUtcSeconds !== expected.taiMinusUtcSeconds) {
      throw new Error(`tcj bundle: fila histórica ${i} alterada (append-only)`);
    }
  }
  if (table.validUntilUnixSeconds <= getActiveTcjTable().validUntilUnixSeconds) {
    throw new Error("tcj bundle: validUntilUnixSeconds no extiende el horizonte activo");
  }

  // Firma híbrida contra la raíz configurada (minVersion 2: Ed25519-only se
  // rechaza con pqc_downgrade_rejected, sin degradación silenciosa).
  const rootKeys = resolveTcjRootKeys(opts, env);
  if (!rootKeys) {
    throw new Error(
      "tcj bundle: raíz firmante no configurada (define PORTALESS_TCJ_ROOT_ED25519_JWK y " +
        "PORTALESS_TCJ_ROOT_MLDSA65_B64U, o pinea las claves en VERARED_SPEC_ROOT)"
    );
  }
  const { signature, ...payloadObject } = bundle;
  const payload = jcsCanonicalize(payloadObject);
  const result = await verifyHybrid({
    domain: TCJ_BUNDLE_DOMAIN,
    payload,
    envelope: signature ?? null,
    ed25519PublicKey: rootKeys.ed25519PublicKeyJwk,
    mlDsa65PublicKeyB64u: rootKeys.mlDsa65PublicKeyB64u,
    minVersion: 2,
  });
  if (!result.valid) {
    throw new Error(`tcj bundle: firma híbrida inválida (${result.reason})`);
  }
  // kid debe derivarse de la clave ML-DSA-65 pineada (misma derivación que el
  // release manifest): bind adicional entre sobre y raíz.
  const expectedKid = `k-${(await sha256Hex(rootKeys.mlDsa65PublicKeyB64u)).slice(0, 16)}`;
  if (signature.kid !== expectedKid) {
    throw new Error(`tcj bundle: kid ${String(signature.kid)} no corresponde a la clave ML-DSA-65 pineada`);
  }

  return registerSignedTcjTable(table, { sequence: bundle.sequence });
}

/**
 * Carga PORTALESS_TCJ_BUNDLE_JSON (Modo Nodo): verifica y registra el bundle.
 * Devuelve null si la variable no está definida; lanza (fail-closed) si está
 * definida pero inválida.
 */
export async function loadTcjBundleFromEnv(env = process.env) {
  const raw = typeof env?.PORTALESS_TCJ_BUNDLE_JSON === "string" ? env.PORTALESS_TCJ_BUNDLE_JSON.trim() : "";
  if (!raw) return null;
  return verifyAndRegisterTcjBundle(raw, { env });
}
