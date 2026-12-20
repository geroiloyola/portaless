// v0.9.0 — Post-quantum hybrid crypto (Ed25519 + ML-DSA-65, FIPS 204) and
// SLH-DSA (FIPS 205) long-lived GUS timestamp seals: generation, signing,
// fail-closed verification, domain separation, downgrade rejection and
// tamper detection.

import { describe, it, expect } from "vitest";
import {
  PQC_HYBRID_ALG,
  PQC_DOMAINS,
  assertPqcDomain,
  base64UrlToBytes,
  bytesToBase64Url,
  domainSeparatedMessage,
  generateHybridKeyPair,
  signHybrid,
  signEd25519Only,
  verifyHybrid,
  isHybridEnvelope,
  generateSlhKeyPair,
  verifySlhTimestampSeal,
  canonicalGusSealPayload,
  isValidGusTimestamp,
  parseSignatureInput,
  buildSignatureBase,
} from "@portaless/pqc-crypto";
import { buildHistoricalSlhV1SealFixture } from "./_helpers/legacy-v1-fixtures";

const PAYLOAD = JSON.stringify({ hello: "portaless", n: 42 });

describe("PQC hybrid: key generation and encoding", () => {
  it("generates a hybrid Ed25519 + ML-DSA-65 key pair", async () => {
    const kp = await generateHybridKeyPair();
    expect(kp.alg).toBe("ed25519+ml-dsa-65");
    expect(kp.ed25519.privateKeyJwk.kty).toBe("OKP");
    expect(kp.ed25519.privateKeyJwk.crv).toBe("Ed25519");
    expect(typeof kp.ed25519.publicKeyJwk.x).toBe("string");
    // ML-DSA-65: 1952-byte public key; @noble 0.5.x secret key is the
    // expanded 4032-byte form of the FIPS 204 key (seed + expanded).
    const pub = base64UrlToBytes(kp.mlDsa65.publicKeyB64u)!;
    const sec = base64UrlToBytes(kp.mlDsa65.secretKeyB64u)!;
    expect(pub.length).toBe(1952);
    expect(sec.length).toBe(4032);
  });

  it("round-trips base64url", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252]);
    expect(base64UrlToBytes(bytesToBase64Url(bytes))!.join(",")).toBe(bytes.join(","));
    expect(base64UrlToBytes("!!!")).toBeNull();
  });
});

describe("PQC hybrid: domain separation", () => {
  it("binds the domain into the message bytes and rejects unknown domains", () => {
    const m = domainSeparatedMessage("apw-vote", PAYLOAD);
    const decoded = new TextDecoder().decode(m);
    expect(decoded).toContain("portaless-pqc-hybrid/v1\napw-vote\n");
    expect(decoded.endsWith(PAYLOAD)).toBe(true);
    // different domain -> different bytes for the same payload
    const other = domainSeparatedMessage("apw-plugin", PAYLOAD);
    expect(Buffer.compare(Buffer.from(m), Buffer.from(other))).not.toBe(0);
    expect(() => assertPqcDomain("apw-not-a-domain")).toThrow(/Unknown PQC domain/);
    expect(PQC_DOMAINS).toContain("apw-bot-auth");
  });
});

describe("PQC hybrid: sign & verify (fail-closed)", () => {
  it("accepts a valid hybrid signature and verifies both halves", async () => {
    const kp = await generateHybridKeyPair();
    const envelope = await signHybrid({
      domain: "apw-provenance",
      payload: PAYLOAD,
      ed25519PrivateKeyJwk: kp.ed25519.privateKeyJwk,
      mlDsa65SecretKeyB64u: kp.mlDsa65.secretKeyB64u,
    });
    expect(envelope.alg).toBe(PQC_HYBRID_ALG);
    expect(isHybridEnvelope(envelope)).toBe(true);
    const res = await verifyHybrid({
      domain: "apw-provenance",
      payload: PAYLOAD,
      envelope,
      ed25519PublicKey: kp.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: kp.mlDsa65.publicKeyB64u,
    });
    expect(res).toEqual({ valid: true, reason: "ok" });
  });

  it("rejects when the Ed25519 half fails (1 tampered byte)", async () => {
    const kp = await generateHybridKeyPair();
    const envelope = await signHybrid({
      domain: "apw-vote",
      payload: PAYLOAD,
      ed25519PrivateKeyJwk: kp.ed25519.privateKeyJwk,
      mlDsa65SecretKeyB64u: kp.mlDsa65.secretKeyB64u,
    });
    const edBytes = base64UrlToBytes(envelope.ed25519!)!;
    edBytes[0] ^= 0x01;
    const res = await verifyHybrid({
      domain: "apw-vote",
      payload: PAYLOAD,
      envelope: { ...envelope, ed25519: bytesToBase64Url(edBytes) },
      ed25519PublicKey: kp.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: kp.mlDsa65.publicKeyB64u,
    });
    expect(res).toEqual({ valid: false, reason: "hybrid_ed25519_invalid" });
  });

  it("rejects when the ML-DSA-65 half fails (1 tampered byte)", async () => {
    const kp = await generateHybridKeyPair();
    const envelope = await signHybrid({
      domain: "apw-release",
      payload: PAYLOAD,
      ed25519PrivateKeyJwk: kp.ed25519.privateKeyJwk,
      mlDsa65SecretKeyB64u: kp.mlDsa65.secretKeyB64u,
    });
    const mlBytes = base64UrlToBytes(envelope.mlDsa65!)!;
    mlBytes[10] ^= 0x01;
    const res = await verifyHybrid({
      domain: "apw-release",
      payload: PAYLOAD,
      envelope: { ...envelope, mlDsa65: bytesToBase64Url(mlBytes) },
      ed25519PublicKey: kp.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: kp.mlDsa65.publicKeyB64u,
    });
    expect(res).toEqual({ valid: false, reason: "hybrid_ml_dsa65_invalid" });
  });

  it("rejects incomplete hybrid envelopes (missing half) — no silent downgrade", async () => {
    const kp = await generateHybridKeyPair();
    const envelope = await signHybrid({
      domain: "apw-federation",
      payload: PAYLOAD,
      ed25519PrivateKeyJwk: kp.ed25519.privateKeyJwk,
      mlDsa65SecretKeyB64u: kp.mlDsa65.secretKeyB64u,
    });
    const missingMl = await verifyHybrid({
      domain: "apw-federation",
      payload: PAYLOAD,
      envelope: { alg: PQC_HYBRID_ALG, ed25519: envelope.ed25519 },
      ed25519PublicKey: kp.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: kp.mlDsa65.publicKeyB64u,
    });
    expect(missingMl).toEqual({ valid: false, reason: "hybrid_signature_incomplete" });
    const missingEd = await verifyHybrid({
      domain: "apw-federation",
      payload: PAYLOAD,
      envelope: { alg: PQC_HYBRID_ALG, mlDsa65: envelope.mlDsa65 },
      ed25519PublicKey: kp.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: kp.mlDsa65.publicKeyB64u,
    });
    expect(missingEd).toEqual({ valid: false, reason: "hybrid_signature_incomplete" });
  });

  it("accepts legacy Ed25519-only envelopes unless PQC is required (no silent downgrade)", async () => {
    const kp = await generateHybridKeyPair();
    const legacy = await signEd25519Only({
      domain: "apw-plugin",
      payload: PAYLOAD,
      ed25519PrivateKeyJwk: kp.ed25519.privateKeyJwk,
    });
    expect(legacy.alg).toBe("ed25519");
    const defaultRejected = await verifyHybrid({
      domain: "apw-plugin",
      payload: PAYLOAD,
      envelope: legacy,
      ed25519PublicKey: kp.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: kp.mlDsa65.publicKeyB64u,
    });
    expect(defaultRejected).toEqual({ valid: false, reason: "pqc_downgrade_rejected" });

    const okLegacy = await verifyHybrid({
      domain: "apw-plugin",
      payload: PAYLOAD,
      envelope: legacy,
      ed25519PublicKey: kp.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: kp.mlDsa65.publicKeyB64u,
      requirePqc: false,
    });
    expect(okLegacy).toEqual({ valid: true, reason: "ok" });
    const strict = await verifyHybrid({
      domain: "apw-plugin",
      payload: PAYLOAD,
      envelope: legacy,
      ed25519PublicKey: kp.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: kp.mlDsa65.publicKeyB64u,
      requirePqc: true,
    });
    expect(strict).toEqual({ valid: false, reason: "pqc_downgrade_rejected" });
  });

  it("cross-domain signatures do not verify (apw-vote sig is invalid for apw-did)", async () => {
    const kp = await generateHybridKeyPair();
    const envelope = await signHybrid({
      domain: "apw-vote",
      payload: PAYLOAD,
      ed25519PrivateKeyJwk: kp.ed25519.privateKeyJwk,
      mlDsa65SecretKeyB64u: kp.mlDsa65.secretKeyB64u,
    });
    const res = await verifyHybrid({
      domain: "apw-did",
      payload: PAYLOAD,
      envelope,
      ed25519PublicKey: kp.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: kp.mlDsa65.publicKeyB64u,
    });
    expect(res.valid).toBe(false);
  });

  it("rejects a wrong ML-DSA public key and malformed envelopes", async () => {
    const kp = await generateHybridKeyPair();
    const other = await generateHybridKeyPair();
    const envelope = await signHybrid({
      domain: "apw-did",
      payload: PAYLOAD,
      ed25519PrivateKeyJwk: kp.ed25519.privateKeyJwk,
      mlDsa65SecretKeyB64u: kp.mlDsa65.secretKeyB64u,
    });
    const wrongKey = await verifyHybrid({
      domain: "apw-did",
      payload: PAYLOAD,
      envelope,
      ed25519PublicKey: kp.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: other.mlDsa65.publicKeyB64u,
    });
    expect(wrongKey.valid).toBe(false);
    const malformed = await verifyHybrid({
      domain: "apw-did",
      payload: PAYLOAD,
      envelope: { alg: "rot13" },
      ed25519PublicKey: kp.ed25519.publicKeyJwk,
    });
    expect(malformed).toEqual({ valid: false, reason: "invalid_envelope" });
    const noEnvelope = await verifyHybrid({
      domain: "apw-did",
      payload: PAYLOAD,
      envelope: null,
      ed25519PublicKey: kp.ed25519.publicKeyJwk,
    });
    expect(noEnvelope).toEqual({ valid: false, reason: "invalid_envelope" });
  });
});

describe("SLH-DSA: long-lived GUS timestamp seals (FIPS 205)", { timeout: 90000 }, () => {
  const SUBJECT = "did:apw:portaless.local:publications:welcome:v1";
  const HASH = "sha256:6fe0da841a23457d5f4d8ff2e3e339b2789f8fc145bea32921bc7ff0a06d2106";
  const GT = "gt-2031DY-09-22-M-06:19:00-SC-TCJ+0";
  const UTC = "2026-12-03T06:19:00.000Z";

  it("builds a deterministic canonical payload and validates gt-* format", () => {
    const payload = canonicalGusSealPayload({
      subjectDid: SUBJECT,
      contentHash: HASH,
      gusTimestamp: GT,
      utcTimestamp: UTC,
      version: 1,
    });
    expect(payload).toBe(
      `{"contentHash":"${HASH}","gusTimestamp":"${GT}","subjectDid":"${SUBJECT}","utcTimestamp":"${UTC}","version":1}`
    );
    expect(isValidGusTimestamp(GT)).toBe(true);
    expect(isValidGusTimestamp("2026-12-03")).toBe(false);
    expect(isValidGusTimestamp("gt-2026-12-03")).toBe(false);
  });

  it("emits a seal that VERIFIES against the expected binding", async () => {
    const key = await generateSlhKeyPair("slh-node-1");
    const seal = await buildHistoricalSlhV1SealFixture({
      subjectDid: SUBJECT,
      contentHash: HASH,
      gusTimestamp: GT,
      utcTimestamp: UTC,
      version: 1,
      keyId: key.keyId,
      secretKeyB64u: key.secretKeyB64u,
    });
    expect(seal.alg).toBe("slh-dsa-sha2-128s");
    expect(seal.schema).toBe("portaless-gus-seal/v1");
    const res = await verifySlhTimestampSeal({
      seal,
      publicKeyB64u: key.publicKeyB64u,
      expected: { subjectDid: SUBJECT, contentHash: HASH, gusTimestamp: GT },
    });
    expect(res).toEqual({ valid: true, reason: "ok" });
  });

  it("REJECTS a 1-second shift in gt-* (fail-closed)", async () => {
    const key = await generateSlhKeyPair();
    const seal = await buildHistoricalSlhV1SealFixture({
      subjectDid: SUBJECT,
      contentHash: HASH,
      gusTimestamp: GT,
      utcTimestamp: UTC,
      version: 1,
      keyId: key.keyId,
      secretKeyB64u: key.secretKeyB64u,
    });
    const shifted = await verifySlhTimestampSeal({
      seal,
      publicKeyB64u: key.publicKeyB64u,
      expected: { subjectDid: SUBJECT, contentHash: HASH, gusTimestamp: "gt-2031DY-09-22-M-06:19:01-SC-TCJ+0" },
    });
    expect(shifted).toEqual({ valid: false, reason: "gus_timestamp_mismatch" });
  });

  it("REJECTS a 1-byte change in contentHash (fail-closed)", async () => {
    const key = await generateSlhKeyPair();
    const seal = await buildHistoricalSlhV1SealFixture({
      subjectDid: SUBJECT,
      contentHash: HASH,
      gusTimestamp: GT,
      utcTimestamp: UTC,
      version: 1,
      keyId: key.keyId,
      secretKeyB64u: key.secretKeyB64u,
    });
    const tampered = HASH.slice(0, -2) + (HASH.endsWith("06") ? "07" : "06");
    const res = await verifySlhTimestampSeal({
      seal,
      publicKeyB64u: key.publicKeyB64u,
      expected: { subjectDid: SUBJECT, contentHash: tampered, gusTimestamp: GT },
    });
    expect(res).toEqual({ valid: false, reason: "content_hash_mismatch" });
  });

  it("rejects a tampered seal signature and a wrong subject (fail-closed)", async () => {
    const key = await generateSlhKeyPair();
    const seal = await buildHistoricalSlhV1SealFixture({
      subjectDid: SUBJECT,
      contentHash: HASH,
      gusTimestamp: GT,
      utcTimestamp: UTC,
      version: 1,
      keyId: key.keyId,
      secretKeyB64u: key.secretKeyB64u,
    });
    const sigBytes = base64UrlToBytes(seal.signature)!;
    sigBytes[5] ^= 0x01;
    const tampered = await verifySlhTimestampSeal({
      seal: { ...seal, signature: bytesToBase64Url(sigBytes) },
      publicKeyB64u: key.publicKeyB64u,
      expected: { subjectDid: SUBJECT, contentHash: HASH, gusTimestamp: GT },
    });
    expect(tampered).toEqual({ valid: false, reason: "signature_invalid" });
    const wrongSubject = await verifySlhTimestampSeal({
      seal,
      publicKeyB64u: key.publicKeyB64u,
      expected: { subjectDid: "did:apw:other", contentHash: HASH, gusTimestamp: GT },
    });
    expect(wrongSubject).toEqual({ valid: false, reason: "subject_mismatch" });
  });

  it("rejects malformed seals and non-canonical gt-* values", async () => {
    const key = await generateSlhKeyPair();
    const res = await verifySlhTimestampSeal({
      seal: { alg: "slh-dsa-sha2-128s" },
      publicKeyB64u: key.publicKeyB64u,
      expected: { subjectDid: SUBJECT, contentHash: HASH, gusTimestamp: GT },
    });
    expect(res).toEqual({ valid: false, reason: "invalid_seal" });
    const badGt = await buildHistoricalSlhV1SealFixture({
      subjectDid: SUBJECT,
      contentHash: HASH,
      gusTimestamp: "2026-12-03",
      utcTimestamp: UTC,
      version: 1,
      keyId: key.keyId,
      secretKeyB64u: key.secretKeyB64u,
    }).catch((err: Error) => err.message);
    expect(badGt).toMatch(/Invalid canonical GUS timestamp/);
  });
});

describe("RFC 9421 helpers (hybrid bot-auth base)", () => {
  it("parses Signature-Input and rebuilds the signature base", async () => {
    const created = Math.floor(Date.now() / 1000);
    const request = new Request("https://node.example/trust/site", {
      headers: {
        "content-type": "application/json",
        "content-digest": "sha-256=:AAAA:",
        "signature-input": `sig1=("@method" "@authority" "@path" "content-digest");created=${created};keyid="did:web:agent.example";alg="ed25519+ml-dsa-65";nonce="n1"`,
        signature: `sig1=:AAAA:`,
      },
    });
    const parsed = parseSignatureInput(request.headers.get("signature-input")!);
    expect(parsed).toBeTruthy();
    expect(parsed!.keyId).toBe("did:web:agent.example");
    expect(parsed!.algorithm).toBe("ed25519+ml-dsa-65");
    expect(parsed!.nonce).toBe("n1");
    const base = buildSignatureBase(request, parsed!);
    expect(base).toContain('"@method": GET');
    expect(base).toContain('"@authority": node.example');
    expect(base).toContain('"content-digest": sha-256=:AAAA:');
    expect(base!.endsWith(`;created=${created};keyid="did:web:agent.example";alg="ed25519+ml-dsa-65";nonce="n1"`)).toBe(true);
    // missing covered header -> null base
    const bad = new Request("https://node.example/", {
      headers: { "signature-input": `sig1=("@method" "x-missing");created=${created};keyid="k"` },
    });
    const parsedBad = parseSignatureInput(bad.headers.get("signature-input")!);
    expect(buildSignatureBase(bad, parsedBad!)).toBeNull();
    // keyid is mandatory
    expect(parseSignatureInput('sig1=("@method");created=1')).toBeNull();
  });
});
