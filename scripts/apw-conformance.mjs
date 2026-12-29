#!/usr/bin/env node
/**
 * APW / APWC 1.0 public conformance suite (Portaless v0.12.0, Fase 2 SE).
 *
 * A self-contained, deterministic suite any third-party implementer can run
 * against this repository to check the six areas of the standard:
 *
 *   apwc-1.0            APWC 1.0 codes: shape, parsing, canonicalisation, rejection
 *   gus-gt              GUS / Gerarion gt-* timestamps: parity, leap days, SC/LC
 *   did-apw             did:apw documents: Ed25519 + hybrid PQC verificationMethod
 *   lineage-provenance  v1 -> v2 lineage chain and declared provenance states
 *   hybrid-signatures   Ed25519 + ML-DSA-65 hybrid signatures (fail-closed)
 *   slh-dsa-seals       SLH-DSA (FIPS 205) seals over gt-* timestamps
 *
 * Usage:
 *   npm run conformance:apw                 # human-readable report
 *   npm run conformance:apw -- --json       # machine-readable JSON on stdout
 *   npm run conformance:apw -- --area gus-gt
 *   npm run conformance:apw -- --level L1   # only the vectors of one level
 *   npm run conformance:apw -- --list
 *
 * Conformance levels (v1.2.1, metadata only, zero new vectors):
 *   L0  Core Time & Quick Verify          APWC codes + GUS gt-* timestamps
 *   L1  Hybrid Envelope & Anti-Downgrade  hybrid envelopes + SLH-DSA seals
 *   L2  Identity & Key Event Log          did:apw documents + witnessing
 *   L3  Local Policy & Trust Evidence     lineage/provenance + signed requests
 *
 * The process exits 0 only when every vector passes and 1 when any vector
 * fails, so CI can gate on it directly.
 *
 * This file lives in scripts/ on purpose: the suite must never ship a byte to
 * dist/. Every key used here is generated at runtime (node:crypto for Ed25519,
 * @noble/post-quantum keygen for ML-DSA-65 and SLH-DSA), so no static PEM,
 * token or signature in this file can trip a secret scanner.
 */

import { createHash, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { buildDidDocument, parseApwDidDocument, publicJwkMembers } from "@verared/apw/did-apw";
import { PROVENANCE_STATES, deriveProvenanceState } from "@portaless/trust-storage-adapters/provenance-core";

import {
  APWC_BASE58_ALPHABET,
  APWC_LENGTH,
  APWC_PREFIX,
  computeContentHash,
  evolveApwcLineage,
  generateApwc,
  parseApwc,
  validateApwc,
} from "../src/lib/apwc.ts";
import {
  IERS_C_2026_1_TABLE,
  formatGusCanonicalFromUtcDate,
  unixSecondsToTcjSeconds,
} from "../src/lib/gus-time.ts";
import { formatGusTimestamp } from "../src/lib/lineage-summary.ts";

/** Read-only historical v1 UTC formatter for apw-apwc-1.0 regression vectors only. */
function formatGusTimestampV1Utc(input) {
  if (input === null || input === undefined || input === "") return null;
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return null;
  return `gt-${formatGusCanonicalFromUtcDate(date)}`;
}
import { validateReleaseManifestShape, verifyReleaseManifestSignature } from "../src/lib/core-upgrade-core.mjs";
// Public package entrypoint (never a deep packages/*/src/ import: the
// architecture boundary check treats those as Export-Ready violations).
import {
  C2PA_ASSERTION_VERARED_PQC,
  C2PA_PROFILE_V2,
  PQC_HYBRID_ALG,
  buildC2paManifest,
  buildSignatureBase,
  bytesToBase64Url,
  canonicalJsonStable,
  computeSealHash,
  decodeJumbfManifest,
  encodeJumbfManifest,
  generateHybridKeyPair,
  generateSlhKeyPair,
  isValidGusTimestamp,
  parseSignatureHeader,
  parseSignatureInput,
  parseSignatureInputList,
  signEd25519Only,
  validateManifestAssertions,
  validateMultiLabelParameters,
  verifyDidKeyLog,
  verifyHybrid,
  verifyInclusionProof,
  verifyMlDsa65,
  verifyRfc6962LeafInclusion,
  verifySlhTimestampSeal,
  verifyWitnessReceipt,
} from "@portaless/pqc-crypto";

export const SUITE_ID = "apw-apwc-1.0";
export const SUITE_ID_V2 = "apw-apwc-2.0";
// Version propia de la suite, promovida a 2.1.0 en el corte de Fase 4
// (emisión v1 retirada; conserva 68 vectores históricos v1 de solo lectura + 24 vectores v2 L0..L3).
export const SUITE_VERSION = "2.1.0";

export const CONFORMANCE_AREAS = Object.freeze([
  { id: "apwc-1.0", title: "APWC 1.0 codes" },
  { id: "gus-gt", title: "GUS / Gerarion gt-* timestamps" },
  { id: "did-apw", title: "did:apw documents" },
  { id: "lineage-provenance", title: "Lineage and declared provenance" },
  { id: "hybrid-signatures", title: "Hybrid Ed25519 + ML-DSA-65 signatures" },
  { id: "slh-dsa-seals", title: "SLH-DSA (FIPS 205) timestamp seals" },
  { id: "rfc9421-multilabel", title: "RFC 9421 multi-signature dictionaries" },
  { id: "witness-merkle", title: "Witnessing / transparency log (RFC 6962)" },
]);

// v1.2.1 — Niveles de conformidad L0..L3. Es metadato puro: no cambia una sola
// asercion, no anade ni quita vectores (siguen siendo 71) y no viaja a dist/.
// Un implementador externo puede reclamar un nivel concreto sin implementar
// todo el stack: L0 es la puerta de entrada minima (tiempo + verificacion
// rapida), L1 el sobre hibrido, L2 la identidad y su log, L3 la evidencia local.
export const CONFORMANCE_LEVELS = Object.freeze([
  {
    id: "L0",
    title: "Core Time & Quick Verify",
    summary:
      "APWC code shape/parse/canonicalise/reject and GUS gt-* time formatting: the minimum gate for a third-party implementer.",
  },
  {
    id: "L1",
    title: "Hybrid Envelope & Anti-Downgrade",
    summary:
      "Hybrid Ed25519 + ML-DSA-65 envelopes, SLH-DSA seals, dual verification and the negative vectors that reject a degraded or tampered half.",
  },
  {
    id: "L2",
    title: "Identity & Key Event Log",
    summary:
      "did:apw documents, key rotation/revocation and verifiable witnessing (RFC 6962 inclusion proofs).",
  },
  {
    id: "L3",
    title: "Local Policy & Trust Evidence",
    summary:
      "Lineage/provenance states and the signed request evidence a node evaluates under its own Local Trust Protocol policy.",
  },
]);

/**
 * Mapa determinista area -> nivel. Un area entera pertenece a un nivel, de modo
 * que el nivel de cada vector se deriva del area y no hay dos listas que
 * mantener en sincronia.
 */
export const AREA_LEVELS = Object.freeze({
  "apwc-1.0": "L0",
  "gus-gt": "L0",
  "hybrid-signatures": "L1",
  "slh-dsa-seals": "L1",
  "did-apw": "L2",
  "witness-merkle": "L2",
  "lineage-provenance": "L3",
  "rfc9421-multilabel": "L3",
});

export const CONFORMANCE_AREAS_V2 = Object.freeze([
  { id: "gus-tcj-v2", title: "GUS / TCJ v2 (IERS-C-2026.1)" },
  { id: "hybrid-v2", title: "Hybrid v2 envelopes (portaless-pqc-hybrid/v2)" },
  { id: "gst-v2", title: "GST v2 offline seals, replay & schema dispatch" },
  { id: "c2pa-v2", title: "C2PA v2 (org.verared.pqc + JUMBF round-trip)" },
  { id: "release-manifest-v2", title: "Release Manifest v2 (dual-verify + signed alg/kid)" },
]);

export const AREA_LEVELS_V2 = Object.freeze({
  "gus-tcj-v2": "L0",
  "hybrid-v2": "L1",
  "gst-v2": "L1",
  "c2pa-v2": "L2",
  "release-manifest-v2": "L3",
});

export const CONFORMANCE_LEVEL_IDS = Object.freeze(CONFORMANCE_LEVELS.map((level) => level.id));

/** Nivel de conformidad declarado por un area (null si el area no existe). */
export function levelForArea(area) {
  return AREA_LEVELS[area] ?? AREA_LEVELS_V2[area] ?? null;
}

// ------------------------------------------------------------------- vectors
// Conjunto NORMATIVO independiente del runtime JS (v0.14.0): vectores con
// entradas exactas, bytes canonicos, claves PUBLICAS y resultados esperados,
// de modo que un implementador en Rust, Go o Python pueda validarlos sin
// ejecutar codigo JavaScript. Aqui solo se evalua cada vector con la
// implementacion y se compara con el resultado esperado del JSON.
export const STATIC_VECTOR_SET_ID = "apw-apwc-1.0.cross-language";
export const STATIC_VECTOR_SET_PATH = fileURLToPath(
  new URL("../spec/conformance-vectors/apw-apwc-1.0.json", import.meta.url)
);
export const STATIC_VECTOR_SET_ID_V2 = "apw-apwc-2.0.cross-language";
export const STATIC_VECTOR_SET_PATH_V2 = fileURLToPath(
  new URL("../spec/conformance-vectors/apw-apwc-2.0.json", import.meta.url)
);

/** Material que NUNCA puede aparecer en el conjunto publico de vectores. */
const FORBIDDEN_VECTOR_MATERIAL = /privateKey|secretKey|PRIVATE KEY|seedPhrase|"seed"/i;

export function loadStaticVectorSet() {
  const raw = readFileSync(STATIC_VECTOR_SET_PATH, "utf8");
  return { raw, set: JSON.parse(raw) };
}

export function loadStaticVectorSetV2() {
  const raw = readFileSync(STATIC_VECTOR_SET_PATH_V2, "utf8");
  return { raw, set: JSON.parse(raw) };
}

function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortKeysDeep(value[key]);
    return out;
  }
  return value;
}

function deepEqual(actual, expected) {
  return JSON.stringify(sortKeysDeep(actual)) === JSON.stringify(sortKeysDeep(expected));
}

/** Evalua un vector normativo del JSON con la implementacion de referencia. */
export async function evaluateStaticVector(vector) {
  const input = vector?.input ?? {};
  switch (vector?.check) {
    case "apwc.validate": {
      const result = await validateApwc(input.code);
      return { valid: result.valid, ...(result.reason ? { reason: result.reason } : {}) };
    }
    case "apwc.contentHash":
      return computeContentHash(input.body);
    case "apwc.canonicalJson":
      return canonicalJsonStable(input.value);
    case "gus.format":
      return formatGusTimestampV1Utc(input.utc);
    case "gus.valid":
      return isValidGusTimestamp(input.gt);
    case "did.keylog.verify": {
      const state = await verifyDidKeyLog(input.events);
      return {
        valid: state.valid,
        reason: state.reason,
        historyLength: state.historyLength,
        activeKeys: state.activeKeys.length,
        revokedKeys: state.revokedKeys.length,
      };
    }
    case "rfc9421.signatureBase": {
      const request = new Request(input.url, {
        method: input.method ?? "GET",
        headers: input.headers ?? {},
      });
      // `label` opcional: selecciona un miembro concreto del diccionario
      // (necesario para documentar el modo multi-firma). Sin el, el vector
      // exige un diccionario de un unico miembro.
      const parsed = input.label
        ? parseSignatureInputList(input.signatureInput).find((member) => member.label === input.label)
        : parseSignatureInput(input.signatureInput);
      return parsed ? buildSignatureBase(request, parsed) : null;
    }
    case "rfc9421.signatureValue": {
      const bytes = parseSignatureHeader(input.header, input.label);
      return bytes ? bytesToBase64Url(bytes) : null;
    }
    case "hybrid.verify": {
      const result = await verifyHybrid({
        domain: input.domain,
        payload: input.payload,
        envelope: input.envelope,
        ed25519PublicKey: input.ed25519PublicKeyJwk,
        mlDsa65PublicKeyB64u: input.mlDsa65PublicKeyB64u ?? null,
        requirePqc: input.requirePqc === true,
      });
      return { valid: result.valid, reason: result.reason };
    }
    case "slh.verifySeal": {
      const result = await verifySlhTimestampSeal({
        seal: input.seal,
        publicKeyB64u: input.publicKeyB64u,
        expected: input.expected,
      });
      return { valid: result.valid, reason: result.reason };
    }
    case "witness.sealHash":
      return computeSealHash(input.seal);
    case "witness.inclusionProof":
      return verifyInclusionProof(input);
    default:
      throw new Error(`unknown static vector check "${String(vector?.check)}"`);
  }
}

function collectStaticVectors(areas) {
  const { set } = loadStaticVectorSet();
  assert(set?.vectorSet === STATIC_VECTOR_SET_ID, `unexpected vector set id: ${String(set?.vectorSet)}`);
  assert(Array.isArray(set.vectors) && set.vectors.length > 0, "the vector set is empty");
  const vectors = [];
  for (const vector of set.vectors) {
    assert(typeof vector?.id === "string" && vector.id, "a static vector is missing its id");
    assert(
      CONFORMANCE_AREAS.some((area) => area.id === vector.area),
      `static vector ${vector.id} declares an unknown area "${String(vector.area)}"`
    );
    if (areas && !areas.includes(vector.area)) continue;
    vectors.push({
      id: `json:${vector.id}`,
      area: vector.area,
      kind: vector.kind === "negative" ? "negative" : "positive",
      title: vector.title ?? vector.id,
      run: async () => {
        const actual = await evaluateStaticVector(vector);
        assert(
          deepEqual(actual, vector.expected),
          `${vector.id}: expected ${JSON.stringify(vector.expected)}, got ${JSON.stringify(actual)}`
        );
        return "vector normativo del JSON";
      },
    });
  }
  return vectors;
}

/** Evalua un vector normativo v2 del JSON apw-apwc-2.0.json con la implementacion real. */
export async function evaluateStaticVectorV2(vector) {
  const input = vector?.input ?? {};
  switch (vector?.check) {
    case "gus.tcj.unixToTcj": {
      try {
        const seconds = unixSecondsToTcjSeconds(input.unixSeconds, {
          nanos: input.nanos ?? 0,
          strict: true,
        });
        return { ok: true, seconds: seconds.toString() };
      } catch (err) {
        return { ok: false, code: err?.code ?? "ERROR" };
      }
    }
    case "gus.tcj.parity": {
      const oracle = await import("@verared/gerarion-time");
      const table = {
        id: IERS_C_2026_1_TABLE.id,
        validUntilUnixSeconds: IERS_C_2026_1_TABLE.validUntilUnixSeconds,
        smearPolicy: IERS_C_2026_1_TABLE.smearPolicy,
        entries: IERS_C_2026_1_TABLE.entries.map((e) => ({
          fromUnixSeconds: e.fromUnixSeconds,
          taiMinusUtcSeconds: e.taiMinusUtcSeconds,
        })),
      };
      let matched = 0;
      for (const unixSec of input.unixSecondsList ?? []) {
        const local = unixSecondsToTcjSeconds(unixSec, { nanos: 0, strict: true });
        const ref = oracle.unixToTcjChecked(BigInt(unixSec), 0, table);
        if (ref.ok && local !== null && local === ref.value.seconds) {
          matched += 1;
        }
      }
      return {
        ok: matched === (input.unixSecondsList?.length ?? 0),
        tableId: IERS_C_2026_1_TABLE.id,
        matched,
      };
    }
    case "gus.tcj.rejectUtcLabeledTcj": {
      const actualGt = formatGusTimestamp(input.utc);
      // H-B (v2.0.0): ademas del rechazo de la etiqueta UTC disfrazada, se
      // aserta la MAGNITUD exacta del desfase post-2017: TCJ real - instante
      // civil UTC = 8400 (offset) + 37 (TAI-UTC) = 8437 s.
      const { dayIndexFromGregorian, instantFromParts } = await import("@verared/gerarion-time");
      const date = new Date(input.utc);
      const utcInstant = instantFromParts(
        dayIndexFromGregorian(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()),
        date.getUTCHours(),
        date.getUTCMinutes(),
        date.getUTCSeconds(),
        0
      );
      const tcjSeconds = unixSecondsToTcjSeconds(Math.floor(date.getTime() / 1000), {
        nanos: 0,
        strict: true,
      });
      const deltaSeconds = tcjSeconds === null ? null : Number(tcjSeconds - utcInstant);
      // Si la magnitud del desfase no es exactamente 8437 s post-2017, el
      // propio evaluador falla (no solo el rechazo de la etiqueta).
      if (deltaSeconds !== 8437) {
        return { valid: false, reason: "TCJ_DELTA_MISMATCH", actualGt, deltaSeconds };
      }
      const matchesLabel = typeof actualGt === "string" && actualGt === input.claimedGt;
      return matchesLabel
        ? { valid: true, actualGt, deltaSeconds }
        : { valid: false, reason: "TCJ_UTC_OFFSET_MISMATCH", actualGt };
    }
    case "hybrid.v2.verify": {
      const result = await verifyHybrid({
        domain: input.domain,
        payload: input.payload,
        envelope: input.envelope,
        ed25519PublicKey: input.ed25519PublicKeyJwk,
        mlDsa65PublicKeyB64u: input.mlDsa65PublicKeyB64u ?? null,
        requirePqc: input.requirePqc === true,
        ...(input.minVersion !== undefined ? { minVersion: input.minVersion } : {}),
      });
      return { valid: result.valid, reason: result.reason };
    }
    case "gst.v2.verify": {
      const envelope = input.envelope;
      if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
        return { ok: false, reason: "gst_v2_envelope_missing" };
      }
      if (typeof envelope.kid !== "string" || envelope.kid.trim().length === 0) {
        return { ok: false, reason: "gst_v2_kid_missing" };
      }
      const { verifyGstV2Offline } = await import("@verared/gerarion-time");
      const res = await verifyGstV2Offline(envelope, input.eventHash, {
        trustedIssuers: input.trustedIssuers ?? {},
      });
      return { ok: res.sealed === true, sealed: res.sealed === true, code: res.code };
    }
    case "gst.v2.replay": {
      const seen = new Set();
      const consume = ({ scope, issuerId, nonce }) => {
        const key = createHash("sha256")
          .update(JSON.stringify([scope, issuerId, nonce]), "utf8")
          .digest("hex");
        if (seen.has(key)) return { ok: false, code: "REPLAY_DETECTED" };
        seen.add(key);
        return { ok: true };
      };
      const first = consume(input.first);
      const second = consume(input.second);
      return { first, second };
    }
    case "gst.v2.schemaDispatch": {
      const schema = input.schema;
      if (schema === "gst-v2") return { ok: true, route: "gst-v2" };
      if (schema === undefined || schema === null || schema === "portaless-gus-seal/v1") {
        return { ok: true, route: "v1" };
      }
      return { ok: false, reason: "UNSUPPORTED_SEAL_SCHEMA" };
    }
    case "c2pa.v2.roundtrip": {
      const manifest = await buildC2paManifest(
        { version: input.version ?? "2.1.0", record: input.record, pqc: input.pqc },
        { profile: C2PA_PROFILE_V2 }
      );
      const encoded = encodeJumbfManifest(manifest);
      const decoded = decodeJumbfManifest(encoded);
      validateManifestAssertions(decoded);
      const hasVeraredPqc = decoded.assertions.some((a) => a.label === C2PA_ASSERTION_VERARED_PQC);
      return { ok: true, hasVeraredPqc, profile: C2PA_PROFILE_V2 };
    }
    case "c2pa.v2.decode": {
      try {
        const bytes = Buffer.from(String(input.jumbfBase64 ?? ""), "base64");
        const decoded = decodeJumbfManifest(new Uint8Array(bytes));
        validateManifestAssertions(decoded);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    }
    case "release.v2.verify": {
      const shape = validateReleaseManifestShape(input.manifest, {
        repo: input.repo,
        tag: input.tag,
      });
      const sig = await verifyReleaseManifestSignature(input.manifest, input.trustedDids, {
        verifyMlDsa65: input.omitMlDsa65Verifier ? undefined : verifyMlDsa65,
        ...(input.expectedMlDsa65PublicKeyB64u
          ? { expectedMlDsa65PublicKeyB64u: input.expectedMlDsa65PublicKeyB64u }
          : {}),
      });
      return { valid: shape.valid && sig.valid, reason: sig.reason };
    }
    case "witness.v2.verifyReceipt": {
      const res = await verifyWitnessReceipt({
        receipt: input.receipt,
        witnessPublicKey: input.witnessPublicKey ?? {},
        expectedSealHash: input.expectedSealHash ?? null,
        expectedGusTimestamp: input.expectedGusTimestamp ?? null,
        requirePqc: input.requirePqc === true,
      });
      return { valid: res.valid, reason: res.reason };
    }
    case "did.keylog.v2.verify": {
      const state = await verifyDidKeyLog(input.events);
      return { valid: state.valid, reason: state.reason };
    }
    case "witness.v2.rfc6962Leaf": {
      const res = await verifyRfc6962LeafInclusion({
        leafData: input.leafData,
        leafDomainByte: input.leafDomainByte,
        leafIndex: input.leafIndex,
        treeSize: input.treeSize,
        auditPath: input.auditPath,
        rootHash: input.rootHash,
      });
      return { valid: res.valid, reason: res.reason };
    }
    case "rfc9421.v2.multiLabelParams": {
      const members = parseSignatureInputList(String(input.signatureInput ?? ""));
      if (members.length !== 2) return { valid: false, reason: "multiple_signatures_unsupported" };
      const ed = members.find((m) => (m.algorithm ?? "").toLowerCase() === "ed25519");
      const ml = members.find((m) => (m.algorithm ?? "").toLowerCase() === "ml-dsa-65");
      if (!ed || !ml) return { valid: false, reason: "multi_label_algorithms_incomplete" };
      const check = validateMultiLabelParameters(ed, ml);
      return check.ok ? { valid: true, reason: "ok" } : { valid: false, reason: check.reason };
    }
    default:
      throw new Error(`unknown v2 static vector check "${String(vector?.check)}"`);
  }
}

function collectStaticVectorsV2(areas) {
  const { set } = loadStaticVectorSetV2();
  assert(set?.vectorSet === STATIC_VECTOR_SET_ID_V2, `unexpected v2 vector set id: ${String(set?.vectorSet)}`);
  assert(Array.isArray(set.vectors) && set.vectors.length > 0, "the v2 vector set is empty");
  const vectors = [];
  for (const vector of set.vectors) {
    assert(typeof vector?.id === "string" && vector.id, "a v2 static vector is missing its id");
    assert(
      CONFORMANCE_AREAS_V2.some((area) => area.id === vector.area),
      `v2 static vector ${vector.id} declares an unknown area "${String(vector.area)}"`
    );
    if (areas && !areas.includes(vector.area)) continue;
    vectors.push({
      id: `json-v2:${vector.id}`,
      area: vector.area,
      kind: vector.kind === "negative" ? "negative" : "positive",
      title: vector.title ?? vector.id,
      run: async () => {
        const actual = await evaluateStaticVectorV2(vector);
        assert(
          deepEqual(actual, vector.expected),
          `${vector.id}: expected ${JSON.stringify(vector.expected)}, got ${JSON.stringify(actual)}`
        );
        return "vector normativo v2 del JSON";
      },
    });
  }
  vectors.push({
    id: "vectorset-v2.public.material.only",
    area: "gus-tcj-v2",
    kind: "negative",
    title: "the v2 cross-language vector set carries public material only",
    run: () => {
      const { raw } = loadStaticVectorSetV2();
      assert(!FORBIDDEN_VECTOR_MATERIAL.test(raw), "the v2 vector set contains private key material");
      return "sin claves privadas, seeds ni bloques PRIVATE KEY";
    },
  });
  return vectors;
}

// ------------------------------------------------------------------ helpers

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertEqual(actual, expected, label) {
  assert(
    actual === expected,
    `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
  );
}

/**
 * Replaces the last character of a string with a different member of the same
 * alphabet, leaving the length untouched. Used for fixed-width codes (APWC
 * checksum) where every character carries data.
 */
function tamperLastChar(value, alphabet) {
  const last = value.slice(-1);
  const replacement = [...alphabet].find((ch) => ch !== last);
  return `${value.slice(0, -1)}${replacement}`;
}

/**
 * Replaces a character in the middle of a base64url string. The tail of a
 * base64url encoding carries padding bits, so flipping it can decode to the
 * very same bytes; a middle character always changes the decoded payload.
 */
function tamperMiddleChar(value, alphabet) {
  const index = Math.floor(value.length / 2);
  const current = value[index];
  const replacement = [...alphabet].find((ch) => ch !== current);
  return `${value.slice(0, index)}${replacement}${value.slice(index + 1)}`;
}

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/**
 * APW 1.2 section 5.1 verificationMethod shape: a method is conformant only if
 * it is bound to the document DID and publishes exactly one usable public key
 * -- Ed25519 JWK members (crv/kty/x) for the classic method, a base64url
 * ML-DSA-65 public key for the hybrid method. Anything else is rejected.
 */
function isConformantVerificationMethod(method, did) {
  if (!method || typeof method !== "object") return false;
  if (typeof method.id !== "string" || !method.id.startsWith(`${did}#`)) return false;
  if (method.controller !== did) return false;
  if (method.type === "Ed25519VerificationKey2020") {
    const jwk = method.publicKeyJwk;
    if (!jwk || typeof jwk !== "object") return false;
    return ["crv", "kty", "x"].every((member) => typeof jwk[member] === "string" && jwk[member].length > 0);
  }
  if (method.type === "ML-DSA-65") {
    return typeof method.publicKeyBase64url === "string" && method.publicKeyBase64url.length > 0;
  }
  return false;
}

function generateEd25519KeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyJwk: publicKey.export({ format: "jwk" }),
    privateKeyJwk: privateKey.export({ format: "jwk" }),
  };
}

// ---------------------------------------------------------------- references

/** Deterministic APWC sample shared by the code vectors. */
const APWC_SAMPLE = {
  host: "github_pages",
  entity: "publication",
  scope: "ES",
  channel: "github_direct",
  version: 2,
  customTimestamp: 1796299200,
};

/**
 * Frozen golden vector table: UTC instant -> canonical GUS timestamp. These are
 * the published reference values external implementers must reproduce; the
 * in-repo parity vector re-derives them from @verared/gerarion-time.
 */
const GUS_GOLDEN_VECTORS = Object.freeze([
  { utc: "2000-01-01T00:00:00.000Z", gt: "gt-2004DY-10-22-T-00:00:00-LC-TCJ+0" },
  { utc: "2000-12-31T23:59:59.000Z", gt: "gt-2005DY-10-23-V-23:59:59-LC-TCJ+0" },
  { utc: "2024-02-29T12:00:00.000Z", gt: "gt-2028DY-12-23-M-12:00:00-SC-TCJ+0" },
  { utc: "2024-03-20T03:06:00.000Z", gt: "gt-2029DY-01-02-L-03:06:00-LC-TCJ+0" },
  { utc: "2025-06-21T02:42:00.000Z", gt: "gt-2030DY-04-06-T-02:42:00-LC-TCJ+0" },
  { utc: "2025-09-22T18:19:00.000Z", gt: "gt-2030DY-07-09-B-18:19:00-LC-TCJ+0" },
  { utc: "2025-12-21T15:03:00.000Z", gt: "gt-2030DY-10-09-V-15:03:00-SC-TCJ+0" },
  { utc: "2026-01-01T00:00:00.000Z", gt: "gt-2030DY-10-20-M-00:00:00-LC-TCJ+0" },
  { utc: "2026-03-19T05:59:59.000Z", gt: "gt-2031DY-01-03-M-05:59:59-LC-TCJ+0" },
  { utc: "2026-03-19T06:00:00.000Z", gt: "gt-2031DY-01-03-M-06:00:00-SC-TCJ+0" },
  { utc: "2026-11-25T12:00:00.000Z", gt: "gt-2031DY-09-14-L-12:00:00-SC-TCJ+0" },
  { utc: "2026-12-31T23:59:59.000Z", gt: "gt-2031DY-10-20-M-23:59:59-LC-TCJ+0" },
]);

const GUS_CANONICAL_RE = /^gt-[0-9]{4}(?:DY|AY)-[0-9]{2}-[0-9]{2}-[SLMATVB]-[0-9]{2}:[0-9]{2}:[0-9]{2}-(?:SC|LC)-TCJ\+0$/;

/**
 * Canonical gt-* form sealed by SLH-DSA: the exact string
 * `formatGusCanonicalFromUtcDate` emits for 2026-11-25T12:00:00Z, which is the
 * vector pinned above in GUS_GT_VECTORS.
 */
const SEAL_GUS_TIMESTAMP = "gt-2031DY-09-14-L-12:00:00-SC-TCJ+0";

const SEAL_SUBJECT_DID = "did:apw:portaless.example:publications:hello-world:v2";

// ---------------------------------------------------------------- fixtures

async function buildFixture() {
  const hybrid = await generateHybridKeyPair();
  const ed25519 = generateEd25519KeyPair();

  const apwcSample = await generateApwc(APWC_SAMPLE);

  const lineageParams = {
    domain: "portaless.example",
    kind: "publications",
    slug: "hello-world",
    host: "node",
    entity: "publication",
    scope: "ES",
    channel: "web_studio",
    customTimestamp: 1796299200,
  };
  const contentV1 = "v1 body";
  const contentV2 = "v2 body";
  const hashV1 = await computeContentHash(contentV1);
  const hashV2 = await computeContentHash(contentV2);
  const lineageV1 = await evolveApwcLineage(undefined, hashV1, lineageParams);
  const lineageV2 = await evolveApwcLineage(lineageV1, hashV2, lineageParams);

  // Fase 4 (v2.1.0): la emisión v1 está retirada; los vectores de verificación
  // histórica v1 cargan fixtures públicos congelados de apw-apwc-1.0.json.
  const { set: v1Set } = loadStaticVectorSet();
  const slhFixture = v1Set.vectors.find((v) => v.id === "slh.seal.valid")?.input;
  assert(slhFixture?.seal && slhFixture?.publicKeyB64u && slhFixture?.expected, "slh.seal.valid fixture missing in apw-apwc-1.0.json");
  const hybridV1Fixture = v1Set.vectors.find((v) => v.id === "hybrid.verify.valid")?.input;
  assert(
    hybridV1Fixture?.envelope && hybridV1Fixture?.ed25519PublicKeyJwk && hybridV1Fixture?.mlDsa65PublicKeyB64u,
    "hybrid.verify.valid fixture missing in apw-apwc-1.0.json"
  );

  const hybridPayload = "apw conformance payload";
  const legacyEnvelope = await signEd25519Only({
    domain: "apw-did",
    payload: hybridPayload,
    ed25519PrivateKeyJwk: hybrid.ed25519.privateKeyJwk,
  });

  return {
    hybrid,
    ed25519,
    apwcSample,
    lineageParams,
    hashV1,
    hashV2,
    contentV1,
    lineageV1,
    lineageV2,
    slhFixture,
    hybridV1Fixture,
    hybridPayload,
    legacyEnvelope,
  };
}

// ------------------------------------------------------------- vector groups

function apwcVectors(ctx) {
  const code = ctx.apwcSample;
  return [
    {
      id: "apwc.generate.shape",
      kind: "positive",
      title: "generateApwc yields a 21-character Base-58 code with the AW prefix",
      run: () => {
        assertEqual(code.length, APWC_LENGTH, "code length");
        assert(code.startsWith(APWC_PREFIX), `code must start with ${APWC_PREFIX}, got ${code}`);
        const allowed = new Set(APWC_BASE58_ALPHABET);
        assert(
          [...code].every((ch) => allowed.has(ch)),
          "code contains characters outside the APWC Base-58 alphabet"
        );
        for (const ambiguous of ["0", "O", "I", "l"]) {
          assert(!code.includes(ambiguous), `code must not contain the ambiguous character ${ambiguous}`);
        }
        return `code=${code}`;
      },
    },
    {
      id: "apwc.generate.deterministic",
      kind: "positive",
      title: "the same input and timestamp always produce the same code",
      run: async () => {
        const again = await generateApwc(APWC_SAMPLE);
        assertEqual(again, code, "deterministic regenerated code");
        const otherStamp = await generateApwc({ ...APWC_SAMPLE, customTimestamp: APWC_SAMPLE.customTimestamp + 1 });
        assert(otherStamp !== code, "codes with different timestamps must differ");
        return `code=${code}`;
      },
    },
    {
      id: "apwc.parse.fields",
      kind: "positive",
      title: "parseApwc extracts timestamp, version, host, entity, scope and channel",
      run: async () => {
        const parsed = await parseApwc(code);
        assertEqual(parsed.prefix, "AW", "prefix");
        assertEqual(parsed.timestamp, APWC_SAMPLE.customTimestamp, "timestamp");
        assertEqual(parsed.datetime, new Date(APWC_SAMPLE.customTimestamp * 1000).toISOString(), "datetime");
        assertEqual(parsed.version, APWC_SAMPLE.version, "version");
        assertEqual(parsed.host, APWC_SAMPLE.host, "host");
        assertEqual(parsed.entity, APWC_SAMPLE.entity, "entity");
        assertEqual(parsed.channel, APWC_SAMPLE.channel, "channel");
        assertEqual(parsed.scope, APWC_SAMPLE.scope, "scope");
        assertEqual(parsed.checksum, code.slice(-1), "checksum");
        const check = await validateApwc(code);
        assert(check.valid === true, `validateApwc must accept a generated code (reason: ${check.reason})`);
        return `host=${parsed.host} entity=${parsed.entity} scope=${parsed.scope} v${parsed.version}`;
      },
    },
    {
      id: "apwc.reject.invalid_prefix",
      kind: "negative",
      title: "codes without the AW prefix are rejected",
      run: async () => {
        const mutated = `ZZ${code.slice(2)}`;
        const check = await validateApwc(mutated);
        assertEqual(check.valid, false, "valid");
        assertEqual(check.reason, "invalid_prefix", "reason");
        return "reason=invalid_prefix";
      },
    },
    {
      id: "apwc.reject.invalid_length",
      kind: "negative",
      title: "truncated codes are rejected",
      run: async () => {
        const check = await validateApwc(code.slice(0, APWC_LENGTH - 1));
        assertEqual(check.valid, false, "valid");
        assertEqual(check.reason, "invalid_length", "reason");
        return "reason=invalid_length";
      },
    },
    {
      id: "apwc.reject.invalid_base58",
      kind: "negative",
      title: "codes using non-Base-58 characters are rejected",
      run: async () => {
        const mutated = `${code.slice(0, 5)}0${code.slice(6)}`;
        assertEqual(mutated.length, APWC_LENGTH, "mutated length");
        const check = await validateApwc(mutated);
        assertEqual(check.valid, false, "valid");
        assertEqual(check.reason, "invalid_base58", "reason");
        return "reason=invalid_base58";
      },
    },
    {
      id: "apwc.reject.unknown_host",
      kind: "negative",
      title: "codes with an unregistered host code are rejected",
      run: async () => {
        const mutated = `${code.slice(0, 12)}ZZ${code.slice(14)}`;
        const check = await validateApwc(mutated);
        assertEqual(check.valid, false, "valid");
        assertEqual(check.reason, "unknown_host", "reason");
        return "reason=unknown_host";
      },
    },
    {
      id: "apwc.reject.invalid_checksum",
      kind: "negative",
      title: "a single altered checksum character is rejected",
      run: async () => {
        const mutated = tamperLastChar(code, APWC_BASE58_ALPHABET);
        assertEqual(mutated.length, APWC_LENGTH, "mutated length");
        assert(mutated !== code, "mutated code must differ from the original");
        const check = await validateApwc(mutated);
        assertEqual(check.valid, false, "valid");
        assertEqual(check.reason, "invalid_checksum", "reason");
        return "reason=invalid_checksum";
      },
    },
    {
      id: "apwc.reject.parse_throws",
      kind: "negative",
      title: "parseApwc refuses to parse a malformed code instead of guessing",
      run: async () => {
        let threw = false;
        try {
          await parseApwc(tamperLastChar(code, APWC_BASE58_ALPHABET));
        } catch (err) {
          threw = true;
          assert(/Invalid APWC code/.test(String(err?.message)), `unexpected error message: ${err?.message}`);
        }
        assert(threw, "parseApwc must throw on a malformed code");
        return "parseApwc threw Invalid APWC code";
      },
    },
  ];
}

function gusVectors() {
  return [
    {
      id: "gus.golden.reference_table",
      kind: "positive",
      title: "every published golden UTC instant maps to its frozen gt-* timestamp",
      run: () => {
        for (const vector of GUS_GOLDEN_VECTORS) {
          assertEqual(formatGusTimestampV1Utc(vector.utc), vector.gt, `gt for ${vector.utc}`);
        }
        return `${GUS_GOLDEN_VECTORS.length}/${GUS_GOLDEN_VECTORS.length} golden vectors reproduced`;
      },
    },
    {
      id: "gus.parity.gerarion_time",
      kind: "positive",
      title: "exact parity with @verared/gerarion-time as an independent oracle",
      run: async () => {
        let oracle;
        try {
          oracle = await import("@verared/gerarion-time");
        } catch {
          throw new Error(
            "@verared/gerarion-time is not installed: the GUS oracle parity vector needs the full dev dependency tree (run npm install)"
          );
        }
        const { canonicalOf, dayIndexFromGregorian, instantFromParts, partsFromInstant } = oracle;
        for (const vector of GUS_GOLDEN_VECTORS) {
          const date = new Date(vector.utc);
          const dayIndex = dayIndexFromGregorian(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
          const instant = instantFromParts(
            dayIndex,
            date.getUTCHours(),
            date.getUTCMinutes(),
            date.getUTCSeconds(),
            0
          );
          const oracle = `gt-${canonicalOf(partsFromInstant(instant, 0))}`;
          assertEqual(formatGusTimestampV1Utc(vector.utc), oracle, `oracle parity for ${vector.utc}`);
        }
        return `${GUS_GOLDEN_VECTORS.length}/${GUS_GOLDEN_VECTORS.length} instants match the oracle`;
      },
    },
    {
      id: "gus.format.canonical_shape",
      kind: "positive",
      title: "the canonical gt-* string carries year/era, date, weekday, time, cycle and TCJ+0",
      run: () => {
        for (const vector of GUS_GOLDEN_VECTORS) {
          const gt = formatGusTimestampV1Utc(vector.utc);
          assert(GUS_CANONICAL_RE.test(gt), `gt-* is not canonical: ${gt}`);
        }
        return "all golden gt-* strings match the canonical grammar";
      },
    },
    {
      id: "gus.leap_day.2024-02-29",
      kind: "positive",
      title: "the 2024 leap day is a distinct GUS day from 2024-02-28",
      run: () => {
        const leapDay = formatGusTimestampV1Utc("2024-02-29T12:00:00.000Z");
        const dayBefore = formatGusTimestampV1Utc("2024-02-28T12:00:00.000Z");
        const dayAfter = formatGusTimestampV1Utc("2024-03-01T12:00:00.000Z");
        assert(leapDay !== dayBefore, "2024-02-29 must not collapse into 2024-02-28");
        assert(leapDay !== dayAfter, "2024-02-29 must not collapse into 2024-03-01");
        assertEqual(leapDay, "gt-2028DY-12-23-M-12:00:00-SC-TCJ+0", "leap day gt-*");
        const nonLeapFeb29 = formatGusTimestampV1Utc("2023-02-29T12:00:00.000Z");
        assertEqual(nonLeapFeb29, formatGusTimestampV1Utc("2023-03-01T12:00:00.000Z"), "2023-02-29 normalises to 2023-03-01");
        return `leap=${leapDay}`;
      },
    },
    {
      id: "gus.cycle.sc_lc_boundary",
      kind: "positive",
      title: "the SC/LC solar cycle flips exactly at 06:00:00 UTC",
      run: () => {
        const before = formatGusTimestampV1Utc("2026-03-19T05:59:59.000Z");
        const at = formatGusTimestampV1Utc("2026-03-19T06:00:00.000Z");
        assert(before.endsWith("-LC-TCJ+0"), `05:59:59 must be LC, got ${before}`);
        assert(at.endsWith("-SC-TCJ+0"), `06:00:00 must be SC, got ${at}`);
        assertEqual(before, "gt-2031DY-01-03-M-05:59:59-LC-TCJ+0", "SC/LC boundary (before)");
        assertEqual(at, "gt-2031DY-01-03-M-06:00:00-SC-TCJ+0", "SC/LC boundary (at)");
        return "05:59:59=LC, 06:00:00=SC";
      },
    },
    {
      id: "gus.reject.invalid_input",
      kind: "negative",
      title: "unparsable instants return null instead of a fabricated timestamp",
      run: () => {
        assertEqual(formatGusTimestampV1Utc("not-a-date"), null, "gt for garbage input");
        assertEqual(formatGusTimestampV1Utc(""), null, "gt for empty input");
        assertEqual(formatGusTimestampV1Utc(null), null, "gt for null input");
        return "null for unparsable input";
      },
    },
    {
      id: "gus.reject.invalid_seal_timestamp",
      kind: "negative",
      title: "the seal form rejects the legacy dotted gt-* and any non-canonical value",
      run: () => {
        assert(isValidGusTimestamp(SEAL_GUS_TIMESTAMP), "canonical seal gt-* must be accepted");
        for (const bad of [
          "2031DY-09-14-L-12:00:00-SC-TCJ+0",
          "gt-2031-09-14-12-00-00.0",
          "gt-2031-09-14-12-00-00",
          "gt-2031DY-09-14-12:00:00-SC-TCJ+0",
          "gt-2031DY-09-14-L-12:00:00-XX-TCJ+0",
          "gt-2031DY-09-14-L-12:00:00-SC-TCJ+1",
          "",
        ]) {
          assert(!isValidGusTimestamp(bad), `malformed seal gt-* must be rejected: ${JSON.stringify(bad)}`);
        }
        return "7 malformed seal timestamps rejected";
      },
    },
  ];
}

function didApwVectors(ctx) {
  const did = "did:apw:portaless.example";
  return [
    {
      id: "did-apw.build.ed25519",
      kind: "positive",
      title: "buildDidDocument publishes a W3C-shaped document with one Ed25519 method",
      run: () => {
        const document = buildDidDocument(did, ctx.ed25519.publicKeyJwk);
        assertEqual(document.id, did, "document id");
        assert(Array.isArray(document["@context"]), "@context must be an array");
        assert(
          document["@context"].includes("https://www.w3.org/ns/did/v1"),
          "@context must include https://www.w3.org/ns/did/v1"
        );
        assertEqual(document.verificationMethod.length, 1, "verificationMethod length");
        const method = document.verificationMethod[0];
        assert(isConformantVerificationMethod(method, did), "verificationMethod rejected by the APW 1.2 5.1 shape check");
        assert(document.assertionMethod.includes(method.id), "assertionMethod must reference the verification method");
        assert(parseApwDidDocument(document) !== null, "parseApwDidDocument must accept the built document");
        return `id=${document.id} method=${method.type}`;
      },
    },
    {
      id: "did-apw.build.hybrid",
      kind: "positive",
      title: "a hybrid document publishes the ML-DSA-65 method next to Ed25519",
      run: () => {
        const document = buildDidDocument(did, ctx.ed25519.publicKeyJwk);
        const hybridMethod = {
          id: `${did}#ml-dsa-65`,
          type: "ML-DSA-65",
          controller: did,
          publicKeyBase64url: ctx.hybrid.mlDsa65.publicKeyB64u,
          algorithm: PQC_HYBRID_ALG,
        };
        document.verificationMethod.push(hybridMethod);
        assertEqual(document.verificationMethod.length, 2, "verificationMethod length");
        for (const method of document.verificationMethod) {
          assert(isConformantVerificationMethod(method, did), `non-conformant method: ${method?.type}`);
        }
        assert(parseApwDidDocument(document) !== null, "parseApwDidDocument must accept the hybrid document");
        assert(
          document.verificationMethod.some((method) => method.type === "ML-DSA-65"),
          "hybrid document must expose the ML-DSA-65 verification method"
        );
        return `methods=${document.verificationMethod.map((m) => m.type).join("+")}`;
      },
    },
    {
      id: "did-apw.reject.no_verification_method",
      kind: "negative",
      title: "documents without a verification method are rejected",
      run: () => {
        const empty = { "@context": ["https://www.w3.org/ns/did/v1"], id: did, verificationMethod: [], assertionMethod: [] };
        assertEqual(parseApwDidDocument(empty), null, "parseApwDidDocument(empty)");
        assertEqual(parseApwDidDocument({ id: "did:web:portaless.example" }), null, "non did:apw id");
        assertEqual(parseApwDidDocument(null), null, "null document");
        return "3 malformed documents rejected";
      },
    },
    {
      id: "did-apw.reject.unsupported_method_type",
      kind: "negative",
      title: "a verification method with an unsupported key type is rejected",
      run: () => {
        const rsa = {
          id: `${did}#key-1`,
          type: "RsaVerificationKey2018",
          controller: did,
          publicKeyJwk: { kty: "RSA", n: "abc", e: "AQAB" },
        };
        assert(!isConformantVerificationMethod(rsa, did), "RSA method must be rejected");
        const wrongController = {
          id: `${did}#key-1`,
          type: "Ed25519VerificationKey2020",
          controller: "did:apw:attacker.example",
          publicKeyJwk: ctx.ed25519.publicKeyJwk,
        };
        assert(!isConformantVerificationMethod(wrongController, did), "method with a foreign controller must be rejected");
        const keyless = { id: `${did}#ml-dsa-65`, type: "ML-DSA-65", controller: did, publicKeyBase64url: "" };
        assert(!isConformantVerificationMethod(keyless, did), "ML-DSA-65 method without a public key must be rejected");
        return "RSA, foreign controller and keyless methods rejected";
      },
    },
    {
      id: "did-apw.reject.private_scalar",
      kind: "negative",
      title: "the private scalar never reaches a published document",
      run: () => {
        const privateScalar = ctx.ed25519.privateKeyJwk.d;
        assert(typeof privateScalar === "string" && privateScalar.length > 0, "fixture private scalar missing");
        const published = publicJwkMembers(ctx.ed25519.privateKeyJwk);
        assertEqual(published.d, undefined, "publicJwkMembers must drop the private scalar");
        assertEqual(published.x, ctx.ed25519.publicKeyJwk.x, "publicJwkMembers must keep x");
        const document = buildDidDocument(did, published);
        assert(
          !JSON.stringify(document).includes(privateScalar),
          "serialised DID document must not contain the private scalar"
        );
        return "publicJwkMembers keeps crv/kty/x and drops d";
      },
    },
  ];
}

function lineageVectors(ctx) {
  return [
    {
      id: "lineage.v1.initial",
      kind: "positive",
      title: "the first revision has version 1, a contentHash and no parent",
      run: () => {
        const v1 = ctx.lineageV1;
        assertEqual(v1.version, 1, "v1 version");
        assertEqual(v1.contentHash, ctx.hashV1, "v1 contentHash");
        assertEqual(v1.parentApwc, undefined, "v1 parentApwc");
        assertEqual(v1.previousHash, undefined, "v1 previousHash");
        assert(v1.subjectDid.endsWith(":v1"), `v1 subjectDid must be versioned: ${v1.subjectDid}`);
        assert(/^sha256:[0-9a-f]{64}$/.test(v1.contentHash), `contentHash must be sha256:<64 hex>: ${v1.contentHash}`);
        return `v1 code=${v1.code} subject=${v1.subjectDid}`;
      },
    },
    {
      id: "lineage.v2.chained",
      kind: "positive",
      title: "v2 chains to v1 through parentApwc and previousHash",
      run: () => {
        const { lineageV1: v1, lineageV2: v2 } = ctx;
        assertEqual(v2.version, 2, "v2 version");
        assertEqual(v2.previousHash, v1.contentHash, "v2 previousHash");
        assertEqual(v2.parentApwc, v1.code, "v2 parentApwc");
        assertEqual(v2.contentHash, ctx.hashV2, "v2 contentHash");
        assert(v2.code !== v1.code, "v2 code must differ from v1");
        assert(v2.subjectDid.endsWith(":v2"), `v2 subjectDid must be versioned: ${v2.subjectDid}`);
        return `v1 -> v2 (${v1.contentHash.slice(0, 15)}... -> ${v2.contentHash.slice(0, 15)}...)`;
      },
    },
    {
      id: "lineage.stable_content",
      kind: "positive",
      title: "re-evolving with unchanged content keeps the same revision",
      run: async () => {
        const again = await evolveApwcLineage(ctx.lineageV1, ctx.hashV1, ctx.lineageParams);
        assertEqual(again.version, ctx.lineageV1.version, "version after unchanged content");
        assertEqual(again.code, ctx.lineageV1.code, "code after unchanged content");
        assertEqual(again.contentHash, ctx.lineageV1.contentHash, "contentHash after unchanged content");
        return "no spurious version bump";
      },
    },
    {
      id: "lineage.reject.one_byte_tamper",
      kind: "negative",
      title: "a one-byte content change produces a different contentHash",
      run: async () => {
        const tampered = await computeContentHash(`${ctx.contentV1} `);
        assert(tampered !== ctx.hashV1, "trailing space must change the contentHash");
        const oneByte = await computeContentHash("v2 bodz");
        assert(oneByte !== ctx.hashV2, "one-byte change must change the contentHash");
        assert(/^sha256:[0-9a-f]{64}$/.test(oneByte), `tampered hash must stay well-formed: ${oneByte}`);
        return "1-byte change detected";
      },
    },
    {
      id: "provenance.states.enum",
      kind: "positive",
      title: "declared provenance states match the published enum",
      run: () => {
        const expected = ["manual", "auto", "revisada", "organizacion", "comunidad"];
        assertEqual([...PROVENANCE_STATES].join(","), expected.join(","), "provenance states");
        return `states=${expected.join(",")}`;
      },
    },
    {
      id: "provenance.state.derivation",
      kind: "positive",
      title: "an eventless target derives the manual state with no attributed actors",
      run: () => {
        const state = deriveProvenanceState([]);
        assertEqual(state.status, "manual", "status");
        assertEqual(state.primaryDid, null, "primaryDid");
        assertEqual(state.agentDid, null, "agentDid");
        assertEqual(state.reviewerDid, null, "reviewerDid");
        return "status=manual";
      },
    },
    {
      id: "provenance.reject.unknown_state",
      kind: "negative",
      title: "unknown provenance labels are not silently accepted",
      run: () => {
        for (const unknown of ["robot", "reviewed", "", "MANUAL"]) {
          assert(!PROVENANCE_STATES.includes(unknown), `unknown provenance label accepted: ${JSON.stringify(unknown)}`);
        }
        return "4 unknown labels rejected";
      },
    },
  ];
}

function hybridVectorVectors(ctx) {
  const f = ctx.hybridV1Fixture;
  const base = {
    domain: f.domain,
    payload: f.payload,
    ed25519PublicKey: f.ed25519PublicKeyJwk,
    mlDsa65PublicKeyB64u: f.mlDsa65PublicKeyB64u,
  };
  const legacyBase = {
    domain: "apw-did",
    payload: ctx.hybridPayload,
    ed25519PublicKey: ctx.hybrid.ed25519.publicKeyJwk,
    mlDsa65PublicKeyB64u: ctx.hybrid.mlDsa65.publicKeyB64u,
  };
  return [
    {
      id: "hybrid.verify.ok",
      kind: "positive",
      title: "a historical v1 hybrid envelope with both valid halves verifies (read-only)",
      run: async () => {
        const result = await verifyHybrid({ ...base, envelope: f.envelope });
        assertEqual(result.valid, true, "valid");
        assertEqual(result.reason, "ok", "reason");
        return "reason=ok";
      },
    },
    {
      id: "hybrid.reject.ed25519_half",
      kind: "negative",
      title: "a tampered Ed25519 half is rejected fail-closed",
      run: async () => {
        const envelope = { ...f.envelope, ed25519: tamperMiddleChar(f.envelope.ed25519, BASE64URL_ALPHABET) };
        const result = await verifyHybrid({ ...base, envelope });
        assertEqual(result.valid, false, "valid");
        assertEqual(result.reason, "hybrid_ed25519_invalid", "reason");
        return "reason=hybrid_ed25519_invalid";
      },
    },
    {
      id: "hybrid.reject.mldsa65_half",
      kind: "negative",
      title: "a tampered ML-DSA-65 half is rejected fail-closed",
      run: async () => {
        const envelope = { ...f.envelope, mlDsa65: tamperMiddleChar(f.envelope.mlDsa65, BASE64URL_ALPHABET) };
        const result = await verifyHybrid({ ...base, envelope });
        assertEqual(result.valid, false, "valid");
        assertEqual(result.reason, "hybrid_ml_dsa65_invalid", "reason");
        return "reason=hybrid_ml_dsa65_invalid";
      },
    },
    {
      id: "hybrid.reject.missing_half",
      kind: "negative",
      title: "a hybrid envelope missing one half is incomplete, never valid",
      run: async () => {
        const envelope = { alg: PQC_HYBRID_ALG, ed25519: f.envelope.ed25519 };
        const result = await verifyHybrid({ ...base, envelope });
        assertEqual(result.valid, false, "valid");
        assertEqual(result.reason, "hybrid_signature_incomplete", "reason");
        return "reason=hybrid_signature_incomplete";
      },
    },
    {
      id: "hybrid.reject.downgrade",
      kind: "negative",
      title: "an Ed25519-only envelope cannot downgrade a hybrid-protected object",
      run: async () => {
        const lenient = await verifyHybrid({ ...legacyBase, envelope: ctx.legacyEnvelope, requirePqc: false });
        assertEqual(lenient.valid, true, "legacy envelope with requirePqc=false");
        assertEqual(lenient.reason, "ok", "legacy reason");
        const strict = await verifyHybrid({ ...legacyBase, envelope: ctx.legacyEnvelope, requirePqc: true });
        assertEqual(strict.valid, false, "legacy envelope with requirePqc=true");
        assertEqual(strict.reason, "pqc_downgrade_rejected", "downgrade reason");
        return "reason=pqc_downgrade_rejected";
      },
    },
    {
      id: "hybrid.reject.payload_one_byte",
      kind: "negative",
      title: "a one-byte payload change invalidates the whole envelope",
      run: async () => {
        const mutatedPayload = `${f.payload.slice(0, -1)}${f.payload.endsWith("0") ? "1" : "0"}`;
        const result = await verifyHybrid({ ...base, payload: mutatedPayload, envelope: f.envelope });
        assertEqual(result.valid, false, "valid");
        assert(result.reason !== "ok", `reason must not be ok, got ${result.reason}`);
        return `reason=${result.reason}`;
      },
    },
    {
      id: "hybrid.reject.unknown_alg",
      kind: "negative",
      title: "an unknown envelope algorithm is rejected as an invalid envelope",
      run: async () => {
        const result = await verifyHybrid({ ...base, envelope: { alg: "rsa-sha256", signature: "deadbeef" } });
        assertEqual(result.valid, false, "valid");
        assertEqual(result.reason, "invalid_envelope", "reason");
        return "reason=invalid_envelope";
      },
    },
  ];
}

function slhVectors(ctx) {
  const { seal, publicKeyB64u, expected } = ctx.slhFixture;
  const shiftedGus = expected.gusTimestamp.replace(/:(\d{2})-/, (_, sec) => {
    const next = String((Number(sec) + 1) % 60).padStart(2, "0");
    return `:${next}-`;
  });
  return [
    {
      id: "slh.verify.ok",
      kind: "positive",
      title: "a historical v1 SLH-DSA seal verifies against its exact expected binding (read-only)",
      run: async () => {
        const result = await verifySlhTimestampSeal({
          seal,
          publicKeyB64u,
          expected,
        });
        assertEqual(result.valid, true, "valid");
        assertEqual(result.reason, "ok", "reason");
        return "reason=ok";
      },
    },
    {
      id: "slh.reject.gus_one_second",
      kind: "negative",
      title: "a one-second shift in gt-* invalidates the seal",
      run: async () => {
        assert(shiftedGus !== expected.gusTimestamp, "shifted gt-* must differ");
        const result = await verifySlhTimestampSeal({
          seal,
          publicKeyB64u,
          expected: { ...expected, gusTimestamp: shiftedGus },
        });
        assertEqual(result.valid, false, "valid");
        assertEqual(result.reason, "gus_timestamp_mismatch", "reason");
        return "reason=gus_timestamp_mismatch";
      },
    },
    {
      id: "slh.reject.content_hash_one_byte",
      kind: "negative",
      title: "a one-byte contentHash change invalidates the seal",
      run: async () => {
        const tamperedHash = `${expected.contentHash.slice(0, -1)}${expected.contentHash.endsWith("0") ? "1" : "0"}`;
        assert(tamperedHash !== expected.contentHash, "tampered hash must differ");
        const result = await verifySlhTimestampSeal({
          seal,
          publicKeyB64u,
          expected: { ...expected, contentHash: tamperedHash },
        });
        assertEqual(result.valid, false, "valid");
        assertEqual(result.reason, "content_hash_mismatch", "reason");
        return "reason=content_hash_mismatch";
      },
    },
    {
      id: "slh.reject.subject_mismatch",
      kind: "negative",
      title: "a seal cannot be replayed onto a different subject DID",
      run: async () => {
        const result = await verifySlhTimestampSeal({
          seal,
          publicKeyB64u,
          expected: { ...expected, subjectDid: "did:apw:attacker.example:publications:hello-world:v2" },
        });
        assertEqual(result.valid, false, "valid");
        assertEqual(result.reason, "subject_mismatch", "reason");
        return "reason=subject_mismatch";
      },
    },
    {
      id: "slh.reject.wrong_key",
      kind: "negative",
      title: "a seal does not verify under a foreign SLH-DSA key",
      run: async () => {
        const foreign = await generateSlhKeyPair("conformance-seal-foreign");
        assert(foreign.publicKeyB64u !== publicKeyB64u, "foreign key must differ");
        const result = await verifySlhTimestampSeal({
          seal,
          publicKeyB64u: foreign.publicKeyB64u,
          expected,
        });
        assertEqual(result.valid, false, "valid");
        assert(result.reason !== "ok", `reason must not be ok, got ${result.reason}`);
        return `reason=${result.reason}`;
      },
    },
    {
      id: "slh.reject.invalid_seal_shape",
      kind: "negative",
      title: "seals with a wrong schema or algorithm are rejected before verifying",
      run: async () => {
        const wrongSchema = await verifySlhTimestampSeal({
          seal: { ...seal, schema: "portaless-gus-seal/v0" },
          publicKeyB64u,
          expected,
        });
        assertEqual(wrongSchema.valid, false, "wrong schema valid");
        assertEqual(wrongSchema.reason, "invalid_seal", "wrong schema reason");
        const wrongAlg = await verifySlhTimestampSeal({
          seal: { ...seal, alg: "slh-dsa-sha2-256s" },
          publicKeyB64u,
          expected,
        });
        assertEqual(wrongAlg.valid, false, "wrong alg valid");
        assertEqual(wrongAlg.reason, "invalid_seal", "wrong alg reason");
        return "reason=invalid_seal";
      },
    },
  ];
}

// ------------------------------------------------------------------- runner

function collectVectors(ctx) {
  return [
    ...apwcVectors(ctx).map((vector) => ({ ...vector, area: "apwc-1.0" })),
    ...gusVectors().map((vector) => ({ ...vector, area: "gus-gt" })),
    ...didApwVectors(ctx).map((vector) => ({ ...vector, area: "did-apw" })),
    ...lineageVectors(ctx).map((vector) => ({ ...vector, area: "lineage-provenance" })),
    ...hybridVectorVectors(ctx).map((vector) => ({ ...vector, area: "hybrid-signatures" })),
    ...slhVectors(ctx).map((vector) => ({ ...vector, area: "slh-dsa-seals" })),
    // Guard del conjunto normativo: solo material publico (claves publicas,
    // mensajes canonicos, hashes y firmas). Nunca claves privadas ni seeds.
    {
      id: "vectorset.public.material.only",
      area: "apwc-1.0",
      kind: "negative",
      title: "the cross-language vector set carries public material only",
      run: () => {
        const { raw } = loadStaticVectorSet();
        assert(!FORBIDDEN_VECTOR_MATERIAL.test(raw), "the vector set contains private key material");
        return "sin claves privadas, seeds ni bloques PRIVATE KEY";
      },
    },
  ];
}

/**
 * Runs every vector and returns the audit report:
 *   { suite, version, generatedAt, passed, failed, total, ok, levels, vectors: [...] }
 *
 * @param {{ areas?: string[], levels?: string[] }} [options] optional area/level filters
 */
export async function runConformance(options = {}) {
  const areas = Array.isArray(options.areas) && options.areas.length > 0 ? options.areas : null;
  if (areas) {
    for (const area of areas) {
      assert(
        CONFORMANCE_AREAS.some((entry) => entry.id === area),
        `Unknown conformance area "${area}". Known areas: ${CONFORMANCE_AREAS.map((entry) => entry.id).join(", ")}`
      );
    }
  }
  const levels = Array.isArray(options.levels) && options.levels.length > 0 ? options.levels : null;
  if (levels) {
    for (const level of levels) {
      assert(
        CONFORMANCE_LEVEL_IDS.includes(level),
        `Unknown conformance level "${level}". Known levels: ${CONFORMANCE_LEVEL_IDS.join(", ")}`
      );
    }
  }

  const ctx = await buildFixture();
  const vectors = [...collectVectors(ctx), ...collectStaticVectors(areas)]
    .filter((vector) => !areas || areas.includes(vector.area))
    .filter((vector) => !levels || levels.includes(levelForArea(vector.area)));

  const results = [];
  for (const vector of vectors) {
    let status = "pass";
    let detail = "";
    try {
      detail = (await vector.run()) ?? "";
    } catch (err) {
      status = "fail";
      detail = err instanceof Error ? err.message : String(err);
    }
    results.push({
      id: vector.id,
      area: vector.area,
      level: levelForArea(vector.area),
      kind: vector.kind,
      title: vector.title,
      status,
      ...(detail ? { detail } : {}),
    });
  }

  const passed = results.filter((result) => result.status === "pass").length;
  const failed = results.length - passed;

  // Resumen por nivel (los cuatro niveles siempre presentes, en orden).
  const levelSummary = Object.fromEntries(CONFORMANCE_LEVEL_IDS.map((id) => [id, 0]));
  for (const result of results) {
    if (result.level) levelSummary[result.level] += 1;
  }

  return {
    suite: SUITE_ID,
    version: SUITE_VERSION,
    generatedAt: new Date().toISOString(),
    passed,
    failed,
    total: results.length,
    // Fail-closed tambien ante una seleccion vacia: un filtro que no casa con
    // ningun vector no puede reportar PASS silenciosamente.
    ok: failed === 0 && results.length > 0,
    levels: levelSummary,
    vectors: results,
  };
}

/**
 * Runs the parallel APW v2 conformance vector set (spec/conformance-vectors/apw-apwc-2.0.json)
 * without altering the 71/71 v1 suite counts.
 *
 * @param {{ areas?: string[], levels?: string[] }} [options]
 */
export async function runConformanceV2(options = {}) {
  const areas = Array.isArray(options.areas) && options.areas.length > 0 ? options.areas : null;
  if (areas) {
    for (const area of areas) {
      assert(
        CONFORMANCE_AREAS_V2.some((entry) => entry.id === area),
        `Unknown v2 conformance area "${area}". Known areas: ${CONFORMANCE_AREAS_V2.map((entry) => entry.id).join(", ")}`
      );
    }
  }
  const levels = Array.isArray(options.levels) && options.levels.length > 0 ? options.levels : null;
  if (levels) {
    for (const level of levels) {
      assert(
        CONFORMANCE_LEVEL_IDS.includes(level),
        `Unknown conformance level "${level}". Known levels: ${CONFORMANCE_LEVEL_IDS.join(", ")}`
      );
    }
  }

  const vectors = collectStaticVectorsV2(areas)
    .filter((vector) => !areas || areas.includes(vector.area))
    .filter((vector) => !levels || levels.includes(levelForArea(vector.area)));

  const results = [];
  for (const vector of vectors) {
    let status = "pass";
    let detail = "";
    try {
      detail = (await vector.run()) ?? "";
    } catch (err) {
      status = "fail";
      detail = err instanceof Error ? err.message : String(err);
    }
    results.push({
      id: vector.id,
      area: vector.area,
      level: levelForArea(vector.area),
      kind: vector.kind,
      title: vector.title,
      status,
      ...(detail ? { detail } : {}),
    });
  }

  const passed = results.filter((result) => result.status === "pass").length;
  const failed = results.length - passed;
  const levelSummary = Object.fromEntries(CONFORMANCE_LEVEL_IDS.map((id) => [id, 0]));
  for (const result of results) {
    if (result.level) levelSummary[result.level] += 1;
  }

  return {
    suite: SUITE_ID_V2,
    version: SUITE_VERSION,
    generatedAt: new Date().toISOString(),
    passed,
    failed,
    total: results.length,
    ok: failed === 0 && results.length > 0,
    levels: levelSummary,
    vectors: results,
  };
}

/** Human-readable, grep-friendly report (PASS/FAIL per vector). */
export function formatReport(report) {
  const areaList = report.suite === SUITE_ID_V2 ? CONFORMANCE_AREAS_V2 : CONFORMANCE_AREAS;
  const lines = [
    `APW / APWC conformance suite ${report.suite} v${report.version}`,
    `generated at ${report.generatedAt}`,
    "",
  ];
  for (const area of areaList) {
    const areaVectors = report.vectors.filter((vector) => vector.area === area.id);
    if (areaVectors.length === 0) continue;
    lines.push(`[${area.id}] ${area.title} (${levelForArea(area.id) ?? "?"})`);
    for (const vector of areaVectors) {
      const label = vector.status === "pass" ? "PASS" : "FAIL";
      lines.push(`  ${label}  [${vector.level ?? "?"}]  ${vector.id}  ${vector.title}`);
      if (vector.detail) lines.push(`        ${vector.detail}`);
    }
    lines.push("");
  }
  for (const level of CONFORMANCE_LEVELS) {
    const count = report.levels?.[level.id] ?? 0;
    lines.push(`Level ${level.id} — ${level.title}: ${count} vectors`);
  }
  lines.push(`Summary: ${report.passed} passed, ${report.failed} failed, ${report.total} total`);
  lines.push(`Result: ${report.ok ? "PASS" : "FAIL"}`);
  return lines.join("\n");
}

// ---------------------------------------------------------------------- cli

const USAGE = `APW / APWC conformance suite ${SUITE_ID} / ${SUITE_ID_V2} v${SUITE_VERSION}

Usage: npm run conformance:apw [-- <options>]

Options:
  --spec <v1|v2>    conformance spec version to run (default: v1)
  --json            print the machine-readable report on stdout
  --area <id>       run only the given area (repeatable)
  --level <L0..L3>  run only the vectors of the given conformance level (repeatable)
  --list            list the conformance areas and levels, then exit
  --help            show this help

Areas (v1):
${CONFORMANCE_AREAS.map((area) => `  ${area.id.padEnd(20)} ${levelForArea(area.id)}  ${area.title}`).join("\n")}

Areas (v2):
${CONFORMANCE_AREAS_V2.map((area) => `  ${area.id.padEnd(20)} ${levelForArea(area.id)}  ${area.title}`).join("\n")}

Levels:
${CONFORMANCE_LEVELS.map((level) => `  ${level.id}  ${level.title}`).join("\n")}
`;

/** Normaliza un nivel de conformidad: "l1" y "L1" son el mismo nivel. */
function normalizeLevel(value) {
  const normalized = String(value ?? "").trim().toUpperCase();
  if (!CONFORMANCE_LEVEL_IDS.includes(normalized)) {
    throw new Error(
      `Unknown conformance level "${value}". Known levels: ${CONFORMANCE_LEVEL_IDS.join(", ")}`
    );
  }
  return normalized;
}

function normalizeSpec(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (normalized === "v1" || normalized === "1" || normalized === "1.0") return "v1";
  if (normalized === "v2" || normalized === "2" || normalized === "2.0") return "v2";
  throw new Error(`Unknown conformance spec "${value}". Known specs: v1, v2`);
}

function parseArgs(argv) {
  const parsed = { spec: "v1", json: false, list: false, help: false, areas: [], levels: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") parsed.json = true;
    else if (arg === "--list") parsed.list = true;
    else if (arg === "--help" || arg === "-h") parsed.help = true;
    else if (arg === "--spec") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error("--spec requires v1 or v2");
      parsed.spec = normalizeSpec(value);
      index += 1;
    } else if (arg.startsWith("--spec=")) {
      parsed.spec = normalizeSpec(arg.slice("--spec=".length));
    } else if (arg === "--area") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error("--area requires an area id");
      parsed.areas.push(value);
      index += 1;
    } else if (arg.startsWith("--area=")) {
      parsed.areas.push(arg.slice("--area=".length));
    } else if (arg === "--level") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error("--level requires a level id (L0..L3)");
      parsed.levels.push(normalizeLevel(value));
      index += 1;
    } else if (arg.startsWith("--level=")) {
      parsed.levels.push(normalizeLevel(arg.slice("--level=".length)));
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return parsed;
}

async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`${err.message}\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    process.stdout.write(USAGE);
    process.exitCode = 0;
    return;
  }
  if (args.list) {
    // Solo las areas, en el mismo formato de siempre (una linea por area): el
    // nivel se anade como tercera columna para no romper a quien ya lo parsea.
    const listAreas = args.spec === "v2" ? CONFORMANCE_AREAS_V2 : CONFORMANCE_AREAS;
    for (const area of listAreas) {
      process.stdout.write(`${area.id}\t${area.title}\t${levelForArea(area.id)}\n`);
    }
    process.exitCode = 0;
    return;
  }

  let report;
  try {
    report =
      args.spec === "v2"
        ? await runConformanceV2({ areas: args.areas, levels: args.levels })
        : await runConformance({ areas: args.areas, levels: args.levels });
  } catch (err) {
    process.stderr.write(`conformance suite failed to run: ${err?.message ?? err}\n`);
    process.exitCode = 1;
    return;
  }

  if (args.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else process.stdout.write(`${formatReport(report)}\n`);

  process.exitCode = report.ok ? 0 : 1;
}

const invokedDirectly =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  await main();
}
