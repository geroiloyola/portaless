#!/usr/bin/env node
/**
 * Genera spec/conformance-vectors/apw-apwc-2.0.json (v2.1.0, Fase 4).
 *
 * Conjunto paralelo de vectores normativos v2 (TCJ IERS-C-2026.1, hybrid v2,
 * gst-v2, C2PA org.verared.pqc y release manifest v2) libre de claves privadas
 * o secretos: toda clave efímera se genera en runtime y se descarta antes de
 * serializar el JSON.
 *
 * Uso:
 *   node node_modules/tsx/dist/cli.mjs scripts/generate-conformance-vectors-v2.mjs
 */

import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  PQC_HYBRID_ALG,
  base64UrlToBytes,
  bytesToBase64Url,
  domainSeparatedMessage,
  generateHybridKeyPair,
  signHybridV2,
} from "@portaless/pqc-crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { canonicalReleaseManifestPayload } from "../src/lib/core-upgrade-core.mjs";
import { encodeBase64Url, rawEd25519ToDidKey } from "../src/lib/ed25519-signing-core.mjs";
import {
  STATIC_VECTOR_SET_ID_V2,
  SUITE_ID_V2,
  SUITE_VERSION,
  evaluateStaticVectorV2,
} from "./apw-conformance.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = join(ROOT, "spec/conformance-vectors/apw-apwc-2.0.json");
const SPEC_V2_VECTORS = join(ROOT, "node_modules/@verared/spec/spec/vectors/v2/conformance-v2.0.json");

function toB64u(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

async function buildHistoricalV1DowngradeFixture(input) {
  const message = domainSeparatedMessage(input.domain, input.payload);
  const edKey = await crypto.subtle.importKey("jwk", input.ed25519PrivateKeyJwk, { name: "Ed25519" }, false, ["sign"]);
  const edSig = new Uint8Array(await crypto.subtle.sign("Ed25519", edKey, message));
  const mlSig = ml_dsa65.sign(message, base64UrlToBytes(input.mlDsa65SecretKeyB64u));
  return {
    alg: PQC_HYBRID_ALG,
    ed25519: bytesToBase64Url(edSig),
    mlDsa65: bytesToBase64Url(mlSig),
  };
}

async function buildVectors() {
  const specV2 = JSON.parse(readFileSync(SPEC_V2_VECTORS, "utf8"));
  const gstEnvelope = structuredClone(specV2.materials.envelope);
  const gstTrustedIssuers = structuredClone(specV2.materials.trustedIssuers);
  const gstEventHash = specV2.materials.eventHash;

  // Ephemeral hybrid key pair (private halves discarded immediately after signing).
  const hybridKp = await generateHybridKeyPair();
  const edPubJwk = {
    kty: hybridKp.ed25519.publicKeyJwk.kty,
    crv: hybridKp.ed25519.publicKeyJwk.crv,
    x: hybridKp.ed25519.publicKeyJwk.x,
  };
  const mlPub = hybridKp.mlDsa65.publicKeyB64u;
  const hybridPayload = "sha256:portaless-v2-conformance-payload";

  const envV2 = await signHybridV2({
    domain: "apw-provenance",
    payload: hybridPayload,
    kid: "k-conformance-v2",
    ed25519PrivateKeyJwk: hybridKp.ed25519.privateKeyJwk,
    mlDsa65SecretKeyB64u: hybridKp.mlDsa65.secretKeyB64u,
  });
  const envV1 = await buildHistoricalV1DowngradeFixture({
    domain: "apw-provenance",
    payload: hybridPayload,
    ed25519PrivateKeyJwk: hybridKp.ed25519.privateKeyJwk,
    mlDsa65SecretKeyB64u: hybridKp.mlDsa65.secretKeyB64u,
  });

  // Ephemeral release-manifest v2 signer (private halves discarded immediately).
  const edRelease = generateKeyPairSync("ed25519");
  const edReleaseJwk = edRelease.publicKey.export({ format: "jwk" });
  const signerDid = rawEd25519ToDidKey(new Uint8Array(Buffer.from(edReleaseJwk.x, "base64url")));
  const mlRelease = ml_dsa65.keygen();
  const releaseMlPub = toB64u(mlRelease.publicKey);

  const releaseBase = {
    schema: "portaless-release-manifest/v2",
    schemaVersion: 2,
    alg: PQC_HYBRID_ALG,
    kid: "release-key-2026-v2",
    repo: "geroiloyola/portaless",
    tag: "v2.1.0",
    version: "2.1.0",
    tarballUrl: "https://github.com/geroiloyola/portaless/archive/refs/tags/v2.1.0.tar.gz",
    tarballSha256: "a".repeat(64),
    sizeBytes: 4096,
    publishedAt: "2026-12-18T00:00:00.000Z",
    signerDid,
    pqc: {
      alg: PQC_HYBRID_ALG,
      mlDsa65PublicKey: releaseMlPub,
    },
  };
  const releaseCanonBytes = new TextEncoder().encode(canonicalReleaseManifestPayload(releaseBase));
  const releaseMlSig = toB64u(ml_dsa65.sign(releaseCanonBytes, mlRelease.secretKey));
  const releaseEdSig = encodeBase64Url(new Uint8Array(cryptoSign(null, Buffer.from(releaseCanonBytes), edRelease.privateKey)));
  const releaseManifestV2 = {
    ...releaseBase,
    pqc: { ...releaseBase.pqc, mlDsa65: releaseMlSig },
    signature: releaseEdSig,
  };

  const vectors = [
    // --- gus-tcj-v2 (L0) ---
    {
      id: "gus-tcj-v2.leap.2016-last-second",
      area: "gus-tcj-v2",
      kind: "positive",
      title: "last second of 2016 before the leap second maps deterministically under IERS-C-2026.1",
      check: "gus.tcj.unixToTcj",
      input: { unixSeconds: 1483228799, nanos: 0 },
    },
    {
      id: "gus-tcj-v2.leap.2017-first-second",
      area: "gus-tcj-v2",
      kind: "positive",
      title: "first second of 2017 reflects the +1s TAI-UTC jump (36 -> 37s)",
      check: "gus.tcj.unixToTcj",
      input: { unixSeconds: 1483228800, nanos: 0 },
    },
    {
      id: "gus-tcj-v2.horizon.valid-until",
      area: "gus-tcj-v2",
      kind: "positive",
      title: "inclusive horizon validUntilUnixSeconds (2027-05-01T00:00:00Z) succeeds",
      check: "gus.tcj.unixToTcj",
      input: { unixSeconds: 1809129600, nanos: 0 },
    },
    {
      id: "gus-tcj-v2.horizon.extrapolated-plus-1s",
      area: "gus-tcj-v2",
      kind: "negative",
      title: "1 second past the IERS-C-2026.1 horizon fails closed with TABLE_EXTRAPOLATED",
      check: "gus.tcj.unixToTcj",
      input: { unixSeconds: 1809129601, nanos: 0 },
    },
    {
      id: "gus-tcj-v2.horizon.extrapolated-plus-1ns",
      area: "gus-tcj-v2",
      kind: "negative",
      title: "1 nanosecond past the IERS-C-2026.1 horizon fails closed with TABLE_EXTRAPOLATED",
      check: "gus.tcj.unixToTcj",
      input: { unixSeconds: 1809129600, nanos: 1 },
    },
    {
      id: "gus-tcj-v2.parity.gerarion-time",
      area: "gus-tcj-v2",
      kind: "positive",
      title: "embedded IERS-C-2026.1 matches @verared/gerarion-time@0.2.0 bit-for-bit",
      check: "gus.tcj.parity",
      input: { unixSecondsList: [1483228799, 1483228800, 1798761599, 1809129600] },
    },
    {
      id: "gus-tcj-v2.reject.utc-labeled-tcj",
      area: "gus-tcj-v2",
      kind: "negative",
      title: "rejects a legacy UTC instant mislabeled as TCJ+0 (8437s post-2017 offset)",
      check: "gus.tcj.rejectUtcLabeledTcj",
      input: {
        utc: "2026-11-25T12:00:00.000Z",
        claimedGt: "gt-2031DY-09-14-L-12:00:00-SC-TCJ+0",
      },
    },

    // --- hybrid-v2 (L1) ---
    {
      id: "hybrid-v2.verify.ok",
      area: "hybrid-v2",
      kind: "positive",
      title: "portaless-pqc-hybrid/v2 envelope with signed alg and kid verifies",
      check: "hybrid.v2.verify",
      input: {
        domain: "apw-provenance",
        payload: hybridPayload,
        envelope: envV2,
        ed25519PublicKeyJwk: edPubJwk,
        mlDsa65PublicKeyB64u: mlPub,
        minVersion: 2,
      },
    },
    {
      id: "hybrid-v2.reject.alg-substitution",
      area: "hybrid-v2",
      kind: "negative",
      title: "alg substitution in v2 envelope is rejected fail-closed",
      check: "hybrid.v2.verify",
      input: {
        domain: "apw-provenance",
        payload: hybridPayload,
        envelope: { ...envV2, alg: "ed25519" },
        ed25519PublicKeyJwk: edPubJwk,
        mlDsa65PublicKeyB64u: mlPub,
      },
    },
    {
      id: "hybrid-v2.reject.kid-substitution",
      area: "hybrid-v2",
      kind: "negative",
      title: "kid substitution in v2 envelope breaks the signed preimage",
      check: "hybrid.v2.verify",
      input: {
        domain: "apw-provenance",
        payload: hybridPayload,
        envelope: { ...envV2, kid: "k-attacker" },
        ed25519PublicKeyJwk: edPubJwk,
        mlDsa65PublicKeyB64u: mlPub,
      },
    },
    {
      id: "hybrid-v2.reject.min-version-downgrade",
      area: "hybrid-v2",
      kind: "negative",
      title: "valid v1 envelope is rejected with pqc_downgrade_rejected when minVersion is 2",
      check: "hybrid.v2.verify",
      input: {
        domain: "apw-provenance",
        payload: hybridPayload,
        envelope: envV1,
        ed25519PublicKeyJwk: edPubJwk,
        mlDsa65PublicKeyB64u: mlPub,
        minVersion: 2,
      },
    },
    {
      id: "hybrid-v2.reject.invalid-min-version",
      area: "hybrid-v2",
      kind: "negative",
      title: "out-of-range minVersion (3) fails closed instead of falling back to v1",
      check: "hybrid.v2.verify",
      input: {
        domain: "apw-provenance",
        payload: hybridPayload,
        envelope: envV2,
        ed25519PublicKeyJwk: edPubJwk,
        mlDsa65PublicKeyB64u: mlPub,
        minVersion: 3,
      },
    },

    // --- gst-v2 (L1) ---
    {
      id: "gst-v2.verify.offline-ok",
      area: "gst-v2",
      kind: "positive",
      title: "GST v2 seal verifies offline against authorized issuer policy",
      check: "gst.v2.verify",
      input: {
        envelope: gstEnvelope,
        eventHash: gstEventHash,
        trustedIssuers: gstTrustedIssuers,
      },
    },
    {
      id: "gst-v2.reject.blank-kid",
      area: "gst-v2",
      kind: "negative",
      title: "GST v2 seal with whitespace-only kid is rejected fail-closed",
      check: "gst.v2.verify",
      input: {
        envelope: { ...gstEnvelope, kid: "   " },
        eventHash: gstEventHash,
        trustedIssuers: gstTrustedIssuers,
      },
    },
    {
      id: "gst-v2.reject.replay-detected",
      area: "gst-v2",
      kind: "negative",
      title: "repeating the same (scope, issuerId, nonce) tuple returns REPLAY_DETECTED",
      check: "gst.v2.replay",
      input: {
        first: { scope: "gst-v2", issuerId: "gerarion-parity-test", nonce: gstEnvelope.nonce },
        second: { scope: "gst-v2", issuerId: "gerarion-parity-test", nonce: gstEnvelope.nonce },
      },
    },
    {
      id: "gst-v2.reject.unsupported-seal-schema",
      area: "gst-v2",
      kind: "negative",
      title: "unknown seal schema is rejected with UNSUPPORTED_SEAL_SCHEMA",
      check: "gst.v2.schemaDispatch",
      input: { schema: "gst-v3" },
    },

    // --- c2pa-v2 (L2) ---
    {
      id: "c2pa-v2.jumbf.roundtrip-ok",
      area: "c2pa-v2",
      kind: "positive",
      title: "C2PA v2 manifest with org.verared.pqc survives JUMBF encode/decode round-trip",
      check: "c2pa.v2.roundtrip",
      input: {
        version: "2.1.0",
        record: {
          apwc: "AW2490000000GHPPESGD1",
          did: "did:apw:portaless.example",
          title: "APW v2 conformance sample",
          author: "did:apw:portaless.example",
          provenanceType: "manual",
          gusTimestamp: "gt-2031DY-09-14-L-14:20:37-SC-TCJ+0",
          utcTimestamp: "2026-11-25T12:00:00.000Z",
          content: "conformance body",
        },
        pqc: {
          hybridAlg: PQC_HYBRID_ALG,
          v2: {
            alg: PQC_HYBRID_ALG,
            kid: "k-conformance-v2",
            tcjTimestamp: "2031DY-03-08-T-09:30:00-SC-TCJ+0",
          },
        },
      },
    },
    {
      id: "c2pa-v2.reject.tampered-jumbf",
      area: "c2pa-v2",
      kind: "negative",
      title: "corrupted JUMBF payload is rejected fail-closed on decode",
      check: "c2pa.v2.decode",
      input: {
        jumbfBase64: Buffer.from("not-a-valid-jumbf-superbox").toString("base64"),
      },
    },

    // --- release-manifest-v2 (L3) ---
    {
      id: "release-manifest-v2.verify.ok",
      area: "release-manifest-v2",
      kind: "positive",
      title: "portaless-release-manifest/v2 with signed alg, kid and hybrid signatures verifies",
      check: "release.v2.verify",
      input: {
        repo: "geroiloyola/portaless",
        tag: "v2.1.0",
        trustedDids: [signerDid],
        expectedMlDsa65PublicKeyB64u: releaseMlPub,
        manifest: releaseManifestV2,
      },
    },
    {
      id: "release-manifest-v2.reject.alg-substitution",
      area: "release-manifest-v2",
      kind: "negative",
      title: "alg substitution in release manifest v2 is rejected fail-closed",
      check: "release.v2.verify",
      input: {
        repo: "geroiloyola/portaless",
        tag: "v2.1.0",
        trustedDids: [signerDid],
        manifest: { ...releaseManifestV2, alg: "ed25519" },
      },
    },
    {
      id: "release-manifest-v2.reject.kid-substitution",
      area: "release-manifest-v2",
      kind: "negative",
      title: "kid substitution in release manifest v2 invalidates the canonical payload signature",
      check: "release.v2.verify",
      input: {
        repo: "geroiloyola/portaless",
        tag: "v2.1.0",
        trustedDids: [signerDid],
        manifest: { ...releaseManifestV2, kid: "attacker-kid" },
      },
    },
    {
      id: "release-manifest-v2.reject.unknown-schema",
      area: "release-manifest-v2",
      kind: "negative",
      title: "unknown release manifest schema is rejected fail-closed",
      check: "release.v2.verify",
      input: {
        repo: "geroiloyola/portaless",
        tag: "v2.1.0",
        trustedDids: [signerDid],
        manifest: { ...releaseManifestV2, schema: "portaless-release-manifest/v3" },
      },
    },
    {
      id: "release-manifest-v2.reject.pqc-unavailable",
      area: "release-manifest-v2",
      kind: "negative",
      title: "release manifest v2 without verifyMlDsa65 callback fails closed with pqc_unavailable",
      check: "release.v2.verify",
      input: {
        repo: "geroiloyola/portaless",
        tag: "v2.1.0",
        trustedDids: [signerDid],
        omitMlDsa65Verifier: true,
        manifest: releaseManifestV2,
      },
    },
  ];

  // Compute expected results from the reference evaluator so any future drift breaks CI.
  const evaluated = [];
  for (const vector of vectors) {
    const expected = await evaluateStaticVectorV2(vector);
    evaluated.push({ ...vector, expected });
  }

  return {
    vectorSet: STATIC_VECTOR_SET_ID_V2,
    version: SUITE_VERSION,
    suite: SUITE_ID_V2,
    specVersion: "0.2.0",
    materialNotice: "Public verification fixtures only (ephemeral public keys, digests, envelopes, and expected verdicts).",
    vectorCount: evaluated.length,
    vectors: evaluated,
  };
}

const doc = await buildVectors();
const json = JSON.stringify(doc, null, 2) + "\n";

if (/private\s*key|secret\s*key|PRIVATE KEY|seedPhrase|"seed"/i.test(json)) {
  throw new Error("Refusing to write apw-apwc-2.0.json: forbidden material pattern detected");
}

mkdirSync(dirname(OUTPUT), { recursive: true });
writeFileSync(OUTPUT, json, "utf8");
console.log(`Wrote ${OUTPUT} (${doc.vectorCount} vectors)`);
