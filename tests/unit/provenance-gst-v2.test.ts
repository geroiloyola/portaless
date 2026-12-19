// Fase 2 / Lote 2.2 — despacho por `schema` en functions/_shared/provenance-pqc.js:
//   - portaless-gus-seal/v1 (histórico) verifica intacto via SLH-DSA.
//   - gst-v2 verifica offline con @verared/gerarion-time (vectores spec v0.2.0)
//     + anti-replay opcional sobre gst_replay_nonces (migración v28).
//   - schema desconocido / vacío / tipo inválido -> UNSUPPORTED_SEAL_SCHEMA.
// Los imports de @verared/* viven SOLO en tests/ (nunca en src/).
import { describe, it, expect, afterEach } from "vitest";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { createHash, generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { migrateSqlite } from "../../packages/persistence-migrations/src/runner";
import { applySchema } from "../../scripts/setup.mjs";
import { createProvenanceStore } from "../../functions/_shared/provenance-store.js";
import { rawEd25519ToDidKey } from "../../src/lib/ed25519-signing-core.mjs";
import { SQLiteReplayStore, GST_REPLAY_SCOPE } from "@portaless/persistence-migrations/replay-store";
import { generateHybridKeyPair, generateSlhKeyPair, signHybrid } from "@portaless/pqc-crypto";
import {
  buildHistoricalHybridV1Fixture,
  buildHistoricalSlhV1SealFixture,
} from "./_helpers/legacy-v1-fixtures";
import {
  buildProvenancePqc,
  verifyProvenancePqc,
  GST_V2_SEAL_SCHEMA,
} from "../../functions/_shared/provenance-pqc.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");
const VECTORS_V2 = join(root, "node_modules/@verared/spec/spec/vectors/v2/conformance-v2.0.json");

const doc = JSON.parse(readFileSync(VECTORS_V2, "utf8"));
const ENVELOPE = structuredClone(doc.materials.envelope);
const TRUSTED_ISSUERS = structuredClone(doc.materials.trustedIssuers);
const EVENT_HASH = doc.materials.eventHash as string;

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "portaless-gstv2-"));
  cleanup.push(dir);
  return join(dir, "portaless.db");
}

function gstV2Evidence(overrides: Record<string, unknown> = {}) {
  return {
    eventHash: EVENT_HASH,
    slhSeal: JSON.stringify({ schema: GST_V2_SEAL_SCHEMA, envelope: structuredClone(ENVELOPE) }),
    ...overrides,
  };
}

describe("Fase 4 (v2.1.0): emisión v1 retirada (V1_EMISSION_RETIRED) + verificación histórica portaless-gus-seal/v1 intacta", () => {
  it("buildProvenancePqc rechaza sealFormat: 'v1' y slh fail-closed; verifyProvenancePqc sigue verificando sellos históricos v1", async () => {
    const identity = await generateHybridKeyPair();
    const slhKey = await generateSlhKeyPair("slh-node-1");
    const subjectDid = "did:apw:example";
    const contentHash = `sha256:${"ab".repeat(32)}`;
    const gusTimestamp = "gt-2031DY-09-14-L-12:00:00-SC-TCJ+0";

    // Emisión v1 retirada en producción (fail-closed V1_EMISSION_RETIRED).
    await expect(
      buildProvenancePqc({
        event: { event_hash: EVENT_HASH },
        ed25519PrivateKeyJwk: identity.ed25519.privateKeyJwk,
        mlDsa65SecretKeyB64u: identity.mlDsa65.secretKeyB64u,
        sealFormat: "v1",
      })
    ).rejects.toThrow(/V1_EMISSION_RETIRED/);
    await expect(
      buildProvenancePqc({
        event: { event_hash: EVENT_HASH },
        slh: {
          subjectDid,
          contentHash,
          gusTimestamp,
          utcTimestamp: "2026-11-25T12:00:00.000Z",
          version: 1,
          keyId: slhKey.keyId,
          secretKeyB64u: slhKey.secretKeyB64u,
        },
      })
    ).rejects.toThrow(/V1_EMISSION_RETIRED/);

    // Verificación histórica de solo lectura de un sello portaless-gus-seal/v1 sigue intacta.
    const hybridV2 = await signHybrid({
      domain: "apw-provenance",
      payload: EVENT_HASH,
      ed25519PrivateKeyJwk: identity.ed25519.privateKeyJwk,
      mlDsa65SecretKeyB64u: identity.mlDsa65.secretKeyB64u,
    });
    const historicalSeal = await buildHistoricalSlhV1SealFixture({
      subjectDid,
      contentHash,
      gusTimestamp,
      utcTimestamp: "2026-11-25T12:00:00.000Z",
      version: 1,
      keyId: slhKey.keyId,
      secretKeyB64u: slhKey.secretKeyB64u,
    });
    expect(historicalSeal.schema).toBe("portaless-gus-seal/v1");

    const verified = await verifyProvenancePqc({
      evidence: {
        eventHash: EVENT_HASH,
        hybridAlg: hybridV2.alg,
        hybridSignature: JSON.stringify(hybridV2),
        slhSeal: JSON.stringify(historicalSeal),
      },
      ed25519PublicKey: identity.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
      slhPublicKeyB64u: slhKey.publicKeyB64u,
      expected: { subjectDid, contentHash, gusTimestamp },
    });
    expect(verified).toEqual({ ok: true, hybrid: true, seal: true });
    // SLH-DSA (keygen + sello + verificación) es lento bajo carga de CI.
  }, 120_000);
});

describe("Lote 2.2: despacho gst-v2 en verifyProvenancePqc", () => {
  it("sello gst-v2 válido (vector gst-v2.offline.sealed.ok del spec v0.2.0) verifica ok", async () => {
    const res = await verifyProvenancePqc({
      evidence: gstV2Evidence(),
      trustedIssuers: TRUSTED_ISSUERS,
    });
    expect(res).toEqual({ ok: true, hybrid: false, seal: true });
  });

  it("event_hash distinto al del sobre -> gst_v2_EVENT_HASH_MISMATCH (fail-closed)", async () => {
    const res = await verifyProvenancePqc({
      evidence: gstV2Evidence({ eventHash: `sha256:${"cd".repeat(32)}` }),
      trustedIssuers: TRUSTED_ISSUERS,
    });
    expect(res.ok).toBe(false);
    expect((res as any).reason).toBe("gst_v2_EVENT_HASH_MISMATCH");
  });

  it("emisor sin política autorizada -> falla cerrado (sin trustedIssuers)", async () => {
    const res = await verifyProvenancePqc({
      evidence: gstV2Evidence(),
      trustedIssuers: {},
    });
    expect(res.ok).toBe(false);
    expect((res as any).reason).toMatch(/^gst_v2_[A-Z_]+$/);
  });

  it("sobre adulterado (1 byte en la firma) -> falla cerrado", async () => {
    const envelope = structuredClone(ENVELOPE);
    const sigs = envelope.sigs.sigs;
    const key = Object.keys(sigs)[0];
    sigs[key] = (sigs[key] as string).slice(0, -2) + (sigs[key].endsWith("aa") ? "bb" : "aa");
    const res = await verifyProvenancePqc({
      evidence: gstV2Evidence({ slhSeal: JSON.stringify({ schema: GST_V2_SEAL_SCHEMA, envelope }) }),
      trustedIssuers: TRUSTED_ISSUERS,
    });
    expect(res.ok).toBe(false);
    expect((res as any).reason).toMatch(/^gst_v2_[A-Z_]+$/);
  });

  it("schema desconocido, vacío o de tipo inválido -> UNSUPPORTED_SEAL_SCHEMA", async () => {
    for (const schema of ["gst-v3", "", 42, true, ["gst-v2"]]) {
      const res = await verifyProvenancePqc({
        evidence: { eventHash: EVENT_HASH, slhSeal: JSON.stringify({ schema, envelope: structuredClone(ENVELOPE) }) },
        trustedIssuers: TRUSTED_ISSUERS,
      });
      expect(res.ok).toBe(false);
      expect((res as any).reason).toBe("UNSUPPORTED_SEAL_SCHEMA");
    }
  });

  it("sello gst-v2 sin envelope -> gst_v2_envelope_missing", async () => {
    const res = await verifyProvenancePqc({
      evidence: { eventHash: EVENT_HASH, slhSeal: JSON.stringify({ schema: GST_V2_SEAL_SCHEMA }) },
      trustedIssuers: TRUSTED_ISSUERS,
    });
    expect(res).toEqual({ ok: false, reason: "gst_v2_envelope_missing" });
  });

  it("H-3: sello gst-v2 con kid en blanco ('   ') o vacío -> gst_v2_kid_missing", async () => {
    for (const badKid of ["   ", "", null, undefined]) {
      const envelope = { ...structuredClone(ENVELOPE), kid: badKid };
      const res = await verifyProvenancePqc({
        evidence: gstV2Evidence({ slhSeal: JSON.stringify({ schema: GST_V2_SEAL_SCHEMA, envelope }) }),
        trustedIssuers: TRUSTED_ISSUERS,
      });
      expect(res).toEqual({ ok: false, reason: "gst_v2_kid_missing" });
    }
  });
});

describe("Lote 2.2: anti-replay GST v2 sobre SQLite real (migración v28)", () => {
  async function makeStore() {
    const path = tempDbPath();
    await applySchema(path, { quiet: true });
    const result = await migrateSqlite(path);
    expect(result.to).toBe(28);
    const db = new Database(path);
    cleanup.push(path);
    return { db, store: new SQLiteReplayStore(db) };
  }

  it("primer intento ok; segundo intento con el mismo nonce -> REPLAY_DETECTED", async () => {
    const { store } = await makeStore();
    const nowSec = 1_800_000_000;
    const first = await verifyProvenancePqc({
      evidence: gstV2Evidence(),
      trustedIssuers: TRUSTED_ISSUERS,
      replayStore: store,
      nowSec,
      replayTtlSec: 300,
    });
    expect(first).toEqual({ ok: true, hybrid: false, seal: true });

    const second = await verifyProvenancePqc({
      evidence: gstV2Evidence(),
      trustedIssuers: TRUSTED_ISSUERS,
      replayStore: store,
      nowSec: nowSec + 10,
      replayTtlSec: 300,
    });
    expect(second).toEqual({ ok: false, reason: "REPLAY_DETECTED" });
  });

  it("el nonce nunca se persiste crudo (solo SHA-256 hex) y se purga tras el TTL", async () => {
    const { db, store } = await makeStore();
    const nonce = ENVELOPE.nonce as string;
    const issuerId = ENVELOPE.issuer as string;

    expect(store.consumeNonce({ scope: GST_REPLAY_SCOPE, issuerId, nonce, nowSec: 1000, ttlSec: 300 })).toEqual({ ok: true, firstSeen: true });
    // Repetición dentro del TTL: replay detectado (INSERT OR IGNORE atómico).
    expect(store.consumeNonce({ scope: GST_REPLAY_SCOPE, issuerId, nonce, nowSec: 1200, ttlSec: 300 })).toEqual({ ok: false, code: "REPLAY_DETECTED" });
    // Tras el TTL la purga acotada elimina la fila y el nonce se acepta de nuevo.
    expect(store.consumeNonce({ scope: GST_REPLAY_SCOPE, issuerId, nonce, nowSec: 1301, ttlSec: 300 })).toEqual({ ok: true, firstSeen: true });

    const rows = db.prepare("SELECT nonce_hash FROM gst_replay_nonces").all() as Array<{ nonce_hash: string }>;
    expect(rows.length).toBe(1);
    expect(rows[0].nonce_hash).toBe(createHash("sha256").update(JSON.stringify([GST_REPLAY_SCOPE, issuerId, nonce]), "utf8").digest("hex"));
    expect(rows[0].nonce_hash).not.toContain(nonce);
  });

  it("entradas inválidas -> INVALID_INPUT (fail-closed)", async () => {
    const { store } = await makeStore();
    const base = { scope: GST_REPLAY_SCOPE, issuerId: "iss", nonce: "n", nowSec: 1000, ttlSec: 300 };
    for (const bad of [
      { ...base, scope: "" },
      { ...base, issuerId: "" },
      { ...base, nonce: "" },
      { ...base, ttlSec: 0 },
      { ...base, ttlSec: Number.NaN },
      { ...base, nowSec: Number.POSITIVE_INFINITY },
    ]) {
      expect(store.consumeNonce(bad)).toEqual({ ok: false, code: "INVALID_INPUT" });
    }
  });
});

describe("Lote 3.1: buildProvenancePqc emite gst-v2 POR DEFECTO con par híbrido", () => {
  it("con gstV2.envelope emite { schema: 'gst-v2', envelope }; con par híbrido (default) también gst-v2; sin nada, null", async () => {
    const v2 = await buildProvenancePqc({
      event: { event_hash: EVENT_HASH },
      gstV2: { envelope: structuredClone(ENVELOPE) },
    });
    const seal = JSON.parse(v2.slhSeal!);
    expect(seal.schema).toBe(GST_V2_SEAL_SCHEMA);
    expect(seal.envelope.event_hash).toBe(ENVELOPE.event_hash);

    const none = await buildProvenancePqc({ event: { event_hash: EVENT_HASH } });
    expect(none.slhSeal).toBeNull();
  });

  it("default con par híbrido: sello gst-v2 real (TCJ + firma dual) que verifica offline y con anti-replay", async () => {
    const identity = await generateHybridKeyPair();
    const b64uToHex = (b64u: string) =>
      [...Buffer.from(b64u, "base64url")].map((b) => b.toString(16).padStart(2, "0")).join("");
    const trustedIssuers = {
      "portaless-node": {
        ed25519: b64uToHex(String(identity.ed25519.publicKeyJwk.x)),
        mldsa: b64uToHex(identity.mlDsa65.publicKeyB64u),
      },
    };

    const pqc = await buildProvenancePqc({
      event: { event_hash: EVENT_HASH },
      ed25519PrivateKeyJwk: identity.ed25519.privateKeyJwk,
      mlDsa65SecretKeyB64u: identity.mlDsa65.secretKeyB64u,
      nowMs: new Date("2026-12-17T12:00:00.000Z").getTime(),
    });
    const seal = JSON.parse(pqc.slhSeal!);
    expect(seal.schema).toBe(GST_V2_SEAL_SCHEMA);
    expect(seal.envelope.gst_version).toBe("2.0");
    expect(seal.envelope.scale).toBe("TCJ");
    expect(seal.envelope.event_hash).toBe(EVENT_HASH);
    expect(seal.envelope.issuer).toBe("portaless-node");
    expect(typeof seal.envelope.nonce).toBe("string");
    expect(seal.envelope.nonce).toMatch(/^[0-9a-f]{32}$/);
    // Firma híbrida v2 por defecto en la mitad hybridSignature
    expect(JSON.parse(pqc.hybridSignature!).schema).toBe("portaless-pqc-hybrid/v2");

    // Verificación completa: firma híbrida v2 + sello gst-v2 + anti-replay (SQLite real v28)
    const path = tempDbPath();
    await applySchema(path, { quiet: true });
    await migrateSqlite(path);
    const db = new Database(path);
    cleanup.push(path);
    const store = new SQLiteReplayStore(db);
    const nowSec = Math.floor(new Date("2026-12-17T12:00:00.000Z").getTime() / 1000);

    const evidence = {
      eventHash: EVENT_HASH,
      hybridAlg: pqc.hybridAlg,
      hybridSignature: pqc.hybridSignature,
      slhSeal: pqc.slhSeal,
    };
    const verified = await verifyProvenancePqc({
      evidence,
      ed25519PublicKey: identity.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
      trustedIssuers,
      replayStore: store,
      nowSec,
      replayTtlSec: 300,
      artifactCreatedAt: "2026-12-17T12:00:00.000Z", // post-cutover => minVersion 2 en la firma híbrida
    });
    expect(verified).toEqual({ ok: true, hybrid: true, seal: true });

    // Replay del mismo sello: REPLAY_DETECTED fail-closed
    const replay = await verifyProvenancePqc({
      evidence,
      ed25519PublicKey: identity.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
      trustedIssuers,
      replayStore: store,
      nowSec: nowSec + 5,
      replayTtlSec: 300,
      artifactCreatedAt: "2026-12-17T12:00:00.000Z",
    });
    expect(replay).toEqual({ ok: false, reason: "REPLAY_DETECTED" });
  }, 120_000);
});

describe("Lote 3.2 (H-2) + Fase 4 (H-C): artifactCreatedAt estricto y fail-closed en verifyProvenancePqc", () => {
  it("post-cutover con sobre v1 -> rechazado; pre-cutover con sobre v1 -> aceptado; ausente o malformado con sobre v1 -> fail-closed", async () => {
    const identity = await generateHybridKeyPair();
    const v1Envelope = await buildHistoricalHybridV1Fixture({
      domain: "apw-provenance",
      payload: EVENT_HASH,
      ed25519PrivateKeyJwk: identity.ed25519.privateKeyJwk,
      mlDsa65SecretKeyB64u: identity.mlDsa65.secretKeyB64u,
    });
    const evidenceV1 = {
      eventHash: EVENT_HASH,
      hybridAlg: v1Envelope.alg,
      hybridSignature: JSON.stringify(v1Envelope),
      slhSeal: null,
    };

    // H-C: fecha ausente en AMBAS fuentes (ni artifactCreatedAt ni evidence.createdAt) -> fail-closed (minVersion: 2).
    const missingBoth = await verifyProvenancePqc({
      evidence: evidenceV1,
      ed25519PublicKey: identity.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
    });
    expect(missingBoth).toEqual({ ok: false, reason: "hybrid_pqc_downgrade_rejected" });

    // Post-cutover (>= 2026-12-18T00:00:00.000Z) con sobre v1 -> rechazado (hybrid_pqc_downgrade_rejected).
    const postCutover = await verifyProvenancePqc({
      evidence: evidenceV1,
      ed25519PublicKey: identity.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
      artifactCreatedAt: "2026-12-19T00:00:00.000Z",
    });
    expect(postCutover).toEqual({ ok: false, reason: "hybrid_pqc_downgrade_rejected" });

    // También aplica cuando viene en el campo persistido `evidence.createdAt`.
    const postCutoverFromEvent = await verifyProvenancePqc({
      evidence: { ...evidenceV1, createdAt: "2026-12-18T00:00:00.000Z" },
      ed25519PublicKey: identity.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
    });
    expect(postCutoverFromEvent).toEqual({ ok: false, reason: "hybrid_pqc_downgrade_rejected" });

    // Pre-cutover con sobre v1 histórico -> aceptado en solo-lectura (incl. offset TZ numérico: 2026-12-18T01:00:00+02:00 == 2026-12-17T23:00:00Z).
    for (const preTs of ["2026-12-17T23:59:59.000Z", "2026-12-18T01:00:00+02:00"]) {
      const preCutover = await verifyProvenancePqc({
        evidence: evidenceV1,
        ed25519PublicKey: identity.ed25519.publicKeyJwk,
        mlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
        artifactCreatedAt: preTs,
      });
      expect(preCutover, `preTs=${preTs}`).toEqual({ ok: true, hybrid: true, seal: false });
    }

    // artifactCreatedAt malformado ("invalid", "", NaN, fecha sin zona, o espacios circundantes P2-2) -> fail-closed (minVersion: 2 -> rechazado).
    for (const badTs of [
      "invalid",
      "",
      Number.NaN,
      "2026-12-15",
      "2026-12-15 12:00:00",
      " 2026-12-10T00:00:00Z ",
      " 2026-12-10T00:00:00Z",
      "2026-12-10T00:00:00Z ",
    ]) {
      const res = await verifyProvenancePqc({
        evidence: evidenceV1,
        ed25519PublicKey: identity.ed25519.publicKeyJwk,
        mlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
        artifactCreatedAt: badTs as any,
      });
      expect(res, `badTs=${String(badTs)}`).toEqual({ ok: false, reason: "hybrid_pqc_downgrade_rejected" });
    }
  });
});

describe("Lote 3.2 (H-A): getEventPqcEvidence expone createdAt y verifyProvenancePqc lo aplica con el store real", () => {
  async function makeStoreWithEvent(createdAt: string, identity: Awaited<ReturnType<typeof generateHybridKeyPair>>) {
    const path = tempDbPath();
    await applySchema(path, { quiet: true });
    await migrateSqlite(path);
    const env = { PORTALESS_SQLITE_PATH: path };
    const store = await createProvenanceStore(env);
    if (!store) throw new Error("createProvenanceStore returned null");

    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const spkiPub = publicKey.export({ format: "der", type: "spki" }) as Buffer;
    const nodeDid = rawEd25519ToDidKey(new Uint8Array(spkiPub.subarray(-32)));
    await store.upsertActor({ did: nodeDid, type: "human", displayName: "Nodo H-A", verification: "node_key" });

    const event = await store.appendProvenanceEvent({
      targetType: "publication",
      targetKey: "h-a-cutover",
      actorDid: nodeDid,
      actorType: "human",
      action: "publish",
      createdAt,
      signer: {
        did: nodeDid,
        signBytes: async (payload: Uint8Array) => new Uint8Array(nodeSign(null, Buffer.from(payload), privateKey)),
      },
      // Sobre híbrido v1 explícito (fixture histórico solo de test) sobre el event_hash.
      pqc: async (signedEvent: any) => {
        const envelope = await buildHistoricalHybridV1Fixture({
          domain: "apw-provenance",
          payload: signedEvent.event_hash,
          ed25519PrivateKeyJwk: identity.ed25519.privateKeyJwk,
          mlDsa65SecretKeyB64u: identity.mlDsa65.secretKeyB64u,
        });
        return { hybridAlg: envelope.alg, hybridSignature: JSON.stringify(envelope) };
      },
    });
    return { store, event, env };
  }

  it("post-cutover: createdAt del store real fuerza minVersion 2 y rechaza el sobre v1 (sin artifactCreatedAt)", async () => {
    const identity = await generateHybridKeyPair();
    const { store, event } = await makeStoreWithEvent("2026-12-19T00:00:00.000Z", identity);
    const evidence = await store.getEventPqcEvidence(event.event_id);
    expect(evidence?.createdAt).toBe("2026-12-19T00:00:00.000Z");
    expect(evidence?.hybridAlg).toBe("ed25519+ml-dsa-65");

    const res = await verifyProvenancePqc({
      evidence,
      ed25519PublicKey: identity.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
      // Sin artifactCreatedAt: la fecha sale de evidence.createdAt (store real).
    });
    expect(res).toEqual({ ok: false, reason: "hybrid_pqc_downgrade_rejected" });
    store.db?.close?.();
  }, 120_000);

  it("pre-cutover: createdAt del store real mantiene el histórico v1 en solo-lectura", async () => {
    const identity = await generateHybridKeyPair();
    const { store, event } = await makeStoreWithEvent("2026-12-10T00:00:00.000Z", identity);
    const evidence = await store.getEventPqcEvidence(event.event_id);
    expect(evidence?.createdAt).toBe("2026-12-10T00:00:00.000Z");

    const res = await verifyProvenancePqc({
      evidence,
      ed25519PublicKey: identity.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
    });
    expect(res).toEqual({ ok: true, hybrid: true, seal: false });
    store.db?.close?.();
  }, 120_000);
});
