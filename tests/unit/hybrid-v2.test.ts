// Fase 2 / Lote 2.2 — híbrido v2 (portaless-pqc-hybrid/v2): paridad con los
// vectores hybrid/gstV2 del spec v0.2.0 + round-trip + ataques de tamper.
// Los imports de @verared/* y @noble/* viven SOLO en tests/ (nunca en src/).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyGstV2Offline } from "@verared/gerarion-time";
import * as pqcCrypto from "@portaless/pqc-crypto";
import {
  PQC_HYBRID_ALG,
  PQC_HYBRID_SCHEMA,
  PQC_HYBRID_SCHEMA_V2,
  generateHybridKeyPair,
  signHybrid,
  signHybridV2,
  verifyHybrid,
  isHybridEnvelopeV2,
  bytesToBase64Url,
  base64UrlToBytes,
} from "@portaless/pqc-crypto";
import { buildHistoricalHybridV1Fixture } from "./_helpers/legacy-v1-fixtures";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");
const VECTORS_V2 = join(root, "node_modules/@verared/spec/spec/vectors/v2/conformance-v2.0.json");

function deepMerge(target: any, patch: any): any {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const out = structuredClone(target);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) out[k] = null;
    else if (typeof v === "object" && !Array.isArray(v) && typeof out[k] === "object" && out[k] !== null) out[k] = deepMerge(out[k], v);
    else out[k] = v;
  }
  return out;
}

describe("Lote 2.2: vectores hybrid v2 del spec v0.2.0 (verifyGstV2Offline)", () => {
  const doc = JSON.parse(readFileSync(VECTORS_V2, "utf8"));
  const vectors = doc.vectors.filter((v: any) => v.op === "gstV2.verify");
  it(`hay ${vectors.length} vectores gstV2.verify (hybrid + gstV2) y todos pasan`, async () => {
    expect(vectors.length).toBe(13);
    for (const vector of vectors) {
      const envelope = deepMerge(structuredClone(doc.materials.envelope), vector.envelopePatch ?? {});
      const options = vector.dropTrustedIssuers
        ? {}
        : {
            trustedIssuers:
              vector.trustedIssuers !== undefined
                ? vector.trustedIssuers
                : deepMerge(structuredClone(doc.materials.trustedIssuers), vector.policyPatch ?? {}),
          };
      const res = await verifyGstV2Offline(envelope, vector.expectedEventHash ?? doc.materials.eventHash, options);
      const actual: Record<string, unknown> = { verdict: res.verdict, sealed: res.sealed, anchored: res.anchored, code: res.code };
      if ((vector.expected as any).replayChecked !== undefined) actual.replayChecked = "replay" in res;
      expect(actual, vector.id).toEqual(vector.expected);
    }
  });
});

describe("Lote 2.2: signHybridV2 / verifyHybrid dual v1|v2", () => {
  async function keys() {
    const kp = await generateHybridKeyPair();
    return {
      edPriv: kp.ed25519.privateKeyJwk,
      edPub: kp.ed25519.publicKeyJwk,
      edPubX: kp.ed25519.publicKeyJwk.x!,
      mlSec: kp.mlDsa65.secretKeyB64u,
      mlPub: kp.mlDsa65.publicKeyB64u,
    };
  }

  it("round-trip v2 válido (schema+version+alg+kid firmados)", async () => {
    const k = await keys();
    const env = await signHybridV2({
      domain: "apw-provenance",
      payload: "sha256:evento-123",
      kid: "k1",
      ed25519PrivateKeyJwk: k.edPriv,
      mlDsa65SecretKeyB64u: k.mlSec,
    });
    expect(env.schema).toBe(PQC_HYBRID_SCHEMA_V2);
    expect(env.version).toBe(2);
    expect(env.alg).toBe(PQC_HYBRID_ALG);
    expect(env.kid).toBe("k1");
    expect(isHybridEnvelopeV2(env)).toBe(true);

    const res = await verifyHybrid({
      domain: "apw-provenance",
      payload: "sha256:evento-123",
      envelope: env,
      ed25519PublicKey: k.edPubX,
      mlDsa65PublicKeyB64u: k.mlPub,
    });
    expect(res).toEqual({ valid: true, reason: "ok" });
  });

  it("ataque de sustitución de alg en v2 → rechazo fail-closed (sin fallback v1)", async () => {
    const k = await keys();
    const env = await signHybridV2({ domain: "apw-vote", payload: "p", kid: "k1", ed25519PrivateKeyJwk: k.edPriv, mlDsa65SecretKeyB64u: k.mlSec });
    const tampered = { ...env, alg: "ed25519" }; // downgrade dentro de v2
    const res = await verifyHybrid({ domain: "apw-vote", payload: "p", envelope: tampered, ed25519PublicKey: k.edPubX, mlDsa65PublicKeyB64u: k.mlPub });
    expect(res.valid).toBe(false);
    expect(["invalid_envelope", "hybrid_ed25519_invalid"]).toContain(res.reason);
  });

  it("ataque de sustitución de kid en v2 → la preimagen cambia y ambas firmas fallan", async () => {
    const k = await keys();
    const env = await signHybridV2({ domain: "apw-vote", payload: "p", kid: "k1", ed25519PrivateKeyJwk: k.edPriv, mlDsa65SecretKeyB64u: k.mlSec });
    const tampered = { ...env, kid: "k2" };
    const res = await verifyHybrid({ domain: "apw-vote", payload: "p", envelope: tampered, ed25519PublicKey: k.edPubX, mlDsa65PublicKeyB64u: k.mlPub });
    expect(res).toEqual({ valid: false, reason: "hybrid_ed25519_invalid" });
  });

  it("mutación de 1 byte en cada firma (Ed25519 y ML-DSA-65) → rechazo", async () => {
    const k = await keys();
    const env = await signHybridV2({ domain: "apw-federation", payload: "p", kid: "k1", ed25519PrivateKeyJwk: k.edPriv, mlDsa65SecretKeyB64u: k.mlSec });
    const flip = (b64u: string) => {
      const bytes = base64UrlToBytes(b64u)!;
      bytes[0] ^= 0x01;
      return bytesToBase64Url(bytes);
    };
    const edBad = await verifyHybrid({ domain: "apw-federation", payload: "p", envelope: { ...env, ed25519: flip(env.ed25519) }, ed25519PublicKey: k.edPubX, mlDsa65PublicKeyB64u: k.mlPub });
    expect(edBad).toEqual({ valid: false, reason: "hybrid_ed25519_invalid" });
    const mlBad = await verifyHybrid({ domain: "apw-federation", payload: "p", envelope: { ...env, mlDsa65: flip(env.mlDsa65) }, ed25519PublicKey: k.edPubX, mlDsa65PublicKeyB64u: k.mlPub });
    expect(mlBad).toEqual({ valid: false, reason: "hybrid_ml_dsa65_invalid" });
  });

  it("downgrade v2 → v1 quitando campos o bajando version → rechazo, nunca fallback silencioso", async () => {
    const k = await keys();
    const env = await signHybridV2({ domain: "apw-plugin", payload: "p", kid: "k1", ed25519PrivateKeyJwk: k.edPriv, mlDsa65SecretKeyB64u: k.mlSec });
    // Quitar schema/version para hacelo pasar por v1: alg sigue hybrid pero la
    // preimagen v1 no incluye kid/payloadSha256 → ambas firmas fallan.
    const stripped = { alg: env.alg, ed25519: env.ed25519, mlDsa65: env.mlDsa65 };
    const r1 = await verifyHybrid({ domain: "apw-plugin", payload: "p", envelope: stripped, ed25519PublicKey: k.edPubX, mlDsa65PublicKeyB64u: k.mlPub });
    expect(r1.valid).toBe(false);
    // version desconocida → invalid_envelope
    const r2 = await verifyHybrid({ domain: "apw-plugin", payload: "p", envelope: { ...env, version: 3 }, ed25519PublicKey: k.edPubX, mlDsa65PublicKeyB64u: k.mlPub });
    expect(r2).toEqual({ valid: false, reason: "invalid_envelope" });
    // kid vacío en v2 → invalid_envelope
    const r3 = await verifyHybrid({ domain: "apw-plugin", payload: "p", envelope: { ...env, kid: "" }, ed25519PublicKey: k.edPubX, mlDsa65PublicKeyB64u: k.mlPub });
    expect(r3).toEqual({ valid: false, reason: "invalid_envelope" });
  });

  it("minVersion: 2 rechaza un sobre v1 válido (pqc_downgrade_rejected)", async () => {
    const k = await keys();
    const v1 = await buildHistoricalHybridV1Fixture({ domain: "apw-vote", payload: "p", ed25519PrivateKeyJwk: k.edPriv, mlDsa65SecretKeyB64u: k.mlSec });
    const okDefault = await verifyHybrid({ domain: "apw-vote", payload: "p", envelope: v1, ed25519PublicKey: k.edPubX, mlDsa65PublicKeyB64u: k.mlPub });
    expect(okDefault).toEqual({ valid: true, reason: "ok" }); // default minVersion=1: v1 lectura histórica sigue andando
    const strict = await verifyHybrid({ domain: "apw-vote", payload: "p", envelope: v1, ed25519PublicKey: k.edPubX, mlDsa65PublicKeyB64u: k.mlPub, minVersion: 2 });
    expect(strict).toEqual({ valid: false, reason: "pqc_downgrade_rejected" });
    // y un sobre v2 sí pasa con minVersion: 2
    const v2 = await signHybridV2({ domain: "apw-vote", payload: "p", kid: "k1", ed25519PrivateKeyJwk: k.edPriv, mlDsa65SecretKeyB64u: k.mlSec });
    const okV2 = await verifyHybrid({ domain: "apw-vote", payload: "p", envelope: v2, ed25519PublicKey: k.edPubX, mlDsa65PublicKeyB64u: k.mlPub, minVersion: 2 });
    expect(okV2).toEqual({ valid: true, reason: "ok" });
  });

  it("Fase 4 (v2.1.0): signHybrid emite v2, signHybridV1 está retirado de la API pública, y verifyHybrid lee v1 históricos", async () => {
    expect((pqcCrypto as Record<string, unknown>).signHybridV1).toBeUndefined();
    expect((pqcCrypto as Record<string, unknown>).sealGusTimestamp).toBeUndefined();

    const k = await keys();
    const def = await signHybrid({ domain: "apw-provenance", payload: "evt", ed25519PrivateKeyJwk: k.edPriv, mlDsa65SecretKeyB64u: k.mlSec });
    expect(def.schema).toBe(PQC_HYBRID_SCHEMA_V2);
    expect(def.version).toBe(2);
    expect(typeof def.kid).toBe("string");
    expect(def.kid.length).toBeGreaterThan(0);
    // kid derivado determinista: misma clave -> mismo kid
    const def2 = await signHybrid({ domain: "apw-provenance", payload: "evt", ed25519PrivateKeyJwk: k.edPriv, mlDsa65SecretKeyB64u: k.mlSec });
    expect(def2.kid).toBe(def.kid);
    const okDef = await verifyHybrid({ domain: "apw-provenance", payload: "evt", envelope: def, ed25519PublicKey: k.edPubX, mlDsa65PublicKeyB64u: k.mlPub, requirePqc: true, minVersion: 2 });
    expect(okDef).toEqual({ valid: true, reason: "ok" });

    const v1 = await buildHistoricalHybridV1Fixture({ domain: "apw-provenance", payload: "evt", ed25519PrivateKeyJwk: k.edPriv, mlDsa65SecretKeyB64u: k.mlSec });
    expect(v1).toEqual({ alg: PQC_HYBRID_ALG, ed25519: expect.any(String), mlDsa65: expect.any(String) });
    expect((v1 as any).schema).toBeUndefined();
    expect((v1 as any).version).toBeUndefined();
    expect(PQC_HYBRID_SCHEMA).toBe("portaless-pqc-hybrid/v1");
    const res = await verifyHybrid({ domain: "apw-provenance", payload: "evt", envelope: v1, ed25519PublicKey: k.edPubX, mlDsa65PublicKeyB64u: k.mlPub, requirePqc: true });
    expect(res).toEqual({ valid: true, reason: "ok" });
    // payload mutado en v1 → rechazo
    const bad = await verifyHybrid({ domain: "apw-provenance", payload: "evt-2", envelope: v1, ed25519PublicKey: k.edPubX, mlDsa65PublicKeyB64u: k.mlPub });
    expect(bad.valid).toBe(false);
  });

  it("H-2: minVersion inválido (0, 3, NaN) rechaza fail-closed sin caer al default", async () => {
    const k = await keys();
    const v2 = await signHybridV2({ domain: "apw-vote", payload: "p", kid: "k1", ed25519PrivateKeyJwk: k.edPriv, mlDsa65SecretKeyB64u: k.mlSec });
    for (const badMin of [0, 3, Number.NaN]) {
      const res = await verifyHybrid({
        domain: "apw-vote",
        payload: "p",
        envelope: v2,
        ed25519PublicKey: k.edPubX,
        mlDsa65PublicKeyB64u: k.mlPub,
        minVersion: badMin as any,
      });
      expect(res).toEqual({ valid: false, reason: "invalid_envelope" });
    }
  });

  it("P2-02: verifyHybrid rechaza fail-closed ed25519-only por defecto cuando se omite requirePqc", async () => {
    const k = await keys();
    const res = await verifyHybrid({
      domain: "apw-vote",
      payload: "p",
      envelope: { alg: "ed25519", ed25519: "AAAA" },
      ed25519PublicKey: k.edPubX,
      mlDsa65PublicKeyB64u: k.mlPub,
    });
    expect(res).toEqual({ valid: false, reason: "pqc_downgrade_rejected" });
  });
});
