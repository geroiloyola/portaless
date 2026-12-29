// v0.14.0 (Fase R3) — Key Event Log de did:apw: inception -> rotation (con
// nextKeyCommitment) -> revocation, cadena de hashes y firmas por transicion.
// Todas las claves se generan en runtime: el test no contiene material privado.

import { describe, expect, it } from "vitest";
import {
  DID_KEY_LOG_VERSION,
  computeKeyCommitment,
  createEd25519DidKeySigner,
  didKeyEventHash,
  isKeyActive,
  signDidKeyEvent,
  verifyDidKeyLog,
} from "@portaless/pqc-crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendDidKeyEvent,
  describeDidKeyState,
  isDidKeyActive,
  loadDidKeyLog,
  readDidKeyState,
} from "../../functions/_shared/did-key-log.js";
import { onRequestGet as keyLogGet } from "../../functions/api/did/key-log.js";

const DID = "did:apw:nodo.example";
const OCCURRED = "2026-12-05T00:00:00.000Z";

function b64u(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

async function ed25519Key() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  return { publicKey: b64u(raw), jwk };
}

function mlDsaKey(seedByte: number) {
  const { publicKey, secretKey } = ml_dsa65.keygen(new Uint8Array(32).fill(seedByte));
  return {
    publicKey: b64u(publicKey),
    signer: (keyId: string) => ({
      keyId,
      alg: "ml-dsa-65" as const,
      signBytes: (bytes: Uint8Array) => ml_dsa65.sign(bytes, secretKey),
    }),
  };
}

describe("did:apw Key Event Log: inception -> rotation -> revocation", () => {
  it("acepta la cadena completa y calcula el estado efectivo", async () => {
    const key1 = await ed25519Key();
    const key2 = await ed25519Key();
    const commitment2 = await computeKeyCommitment({ ed25519PublicKey: key2.publicKey });

    const inception = await signDidKeyEvent(
      {
        seq: 0,
        did: DID,
        eventType: "inception",
        prevEventHash: null,
        ed25519PublicKey: key1.publicKey,
        nextKeyCommitment: commitment2,
        occurredAt: OCCURRED,
      },
      [createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk)]
    );
    const rotation = await signDidKeyEvent(
      {
        seq: 1,
        did: DID,
        eventType: "rotation",
        prevEventHash: inception.eventHash,
        ed25519PublicKey: key2.publicKey,
        nextKeyCommitment: null,
        occurredAt: OCCURRED,
      },
      [
        createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk),
        createEd25519DidKeySigner(`${DID}#key-2`, key2.jwk),
      ]
    );

    const afterRotation = await verifyDidKeyLog([inception, rotation]);
    expect(afterRotation.valid).toBe(true);
    expect(afterRotation.reason).toBe("ok");
    expect(afterRotation.historyLength).toBe(2);
    expect(afterRotation.activeKeys).toEqual([
      expect.objectContaining({ ed25519PublicKey: key2.publicKey }),
    ]);
    expect(afterRotation.revokedKeys).toEqual([]);
    expect(isKeyActive(afterRotation, key2.publicKey)).toBe(true);
    expect(isKeyActive(afterRotation, key1.publicKey)).toBe(false);

    const revocation = await signDidKeyEvent(
      {
        seq: 2,
        did: DID,
        eventType: "revocation",
        prevEventHash: rotation.eventHash,
        ed25519PublicKey: key2.publicKey,
        nextKeyCommitment: null,
        reason: "key_compromise",
        occurredAt: OCCURRED,
      },
      [createEd25519DidKeySigner(`${DID}#key-2`, key2.jwk)]
    );

    const afterRevocation = await verifyDidKeyLog([inception, rotation, revocation]);
    expect(afterRevocation.valid).toBe(true);
    expect(afterRevocation.historyLength).toBe(3);
    expect(afterRevocation.activeKeys).toEqual([]);
    expect(afterRevocation.revokedKeys).toHaveLength(1);
    expect(isKeyActive(afterRevocation, key2.publicKey)).toBe(false);
    // El historial sigue siendo auditable: los eventos previos no se tocan.
    expect(afterRevocation.lastEventHash).toBe(revocation.eventHash);
  });

  it("rechaza una rotacion cuya clave no coincide con el nextKeyCommitment", async () => {
    const key1 = await ed25519Key();
    const promised = await ed25519Key();
    const attacker = await ed25519Key();
    const inception = await signDidKeyEvent(
      {
        seq: 0,
        did: DID,
        eventType: "inception",
        prevEventHash: null,
        ed25519PublicKey: key1.publicKey,
        nextKeyCommitment: await computeKeyCommitment({ ed25519PublicKey: promised.publicKey }),
        occurredAt: OCCURRED,
      },
      [createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk)]
    );
    const swapped = await signDidKeyEvent(
      {
        seq: 1,
        did: DID,
        eventType: "rotation",
        prevEventHash: inception.eventHash,
        ed25519PublicKey: attacker.publicKey,
        nextKeyCommitment: null,
        occurredAt: OCCURRED,
      },
      [
        createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk),
        createEd25519DidKeySigner(`${DID}#key-2`, attacker.jwk),
      ]
    );
    const result = await verifyDidKeyLog([inception, swapped]);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("next_key_commitment_mismatch");
  });

  it("rechaza la cadena si se altera 1 byte de un evento", async () => {
    const key1 = await ed25519Key();
    const key2 = await ed25519Key();
    const inception = await signDidKeyEvent(
      {
        seq: 0,
        did: DID,
        eventType: "inception",
        prevEventHash: null,
        ed25519PublicKey: key1.publicKey,
        nextKeyCommitment: await computeKeyCommitment({ ed25519PublicKey: key2.publicKey }),
        occurredAt: OCCURRED,
      },
      [createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk)]
    );
    const tampered = { ...inception, occurredAt: "2026-12-05T00:00:01.000Z" };
    const result = await verifyDidKeyLog([tampered]);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("event_hash_mismatch");
    // y la huella recalculada del original si coincide
    expect(await didKeyEventHash(inception)).toBe(inception.eventHash);
  });

  it("rechaza huecos de seq, incepciones duplicadas y firmas que no son de la clave", async () => {
    const key1 = await ed25519Key();
    const key2 = await ed25519Key();
    const stranger = await ed25519Key();
    const inception = await signDidKeyEvent(
      {
        seq: 0,
        did: DID,
        eventType: "inception",
        prevEventHash: null,
        ed25519PublicKey: key1.publicKey,
        nextKeyCommitment: await computeKeyCommitment({ ed25519PublicKey: key2.publicKey }),
        occurredAt: OCCURRED,
      },
      [createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk)]
    );
    const rotation = await signDidKeyEvent(
      {
        seq: 1,
        did: DID,
        eventType: "rotation",
        prevEventHash: inception.eventHash,
        ed25519PublicKey: key2.publicKey,
        nextKeyCommitment: null,
        occurredAt: OCCURRED,
      },
      [
        createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk),
        createEd25519DidKeySigner(`${DID}#key-2`, key2.jwk),
      ]
    );

    expect((await verifyDidKeyLog([inception, rotation])).valid).toBe(true);
    // hueco: falta el evento 1
    expect(await verifyDidKeyLog([inception, { ...rotation, seq: 2 }])).toMatchObject({
      valid: false,
      reason: "seq_not_contiguous",
    });
    // sin incepcion
    expect(await verifyDidKeyLog([rotation])).toMatchObject({ valid: false, reason: "missing_inception" });
    // firma de una clave ajena a la transicion
    const foreign = await signDidKeyEvent(
      {
        seq: 0,
        did: DID,
        eventType: "inception",
        prevEventHash: null,
        ed25519PublicKey: key1.publicKey,
        nextKeyCommitment: null,
        occurredAt: OCCURRED,
      },
      [createEd25519DidKeySigner(`${DID}#key-1`, stranger.jwk)]
    );
    expect(await verifyDidKeyLog([foreign])).toMatchObject({ valid: false, reason: "signature_invalid" });
    // rotacion sin la firma saliente
    const missingOutgoing = await signDidKeyEvent(
      {
        seq: 1,
        did: DID,
        eventType: "rotation",
        prevEventHash: inception.eventHash,
        ed25519PublicKey: key2.publicKey,
        nextKeyCommitment: null,
        occurredAt: OCCURRED,
      },
      [createEd25519DidKeySigner(`${DID}#key-2`, key2.jwk)]
    );
    expect(await verifyDidKeyLog([inception, missingOutgoing])).toMatchObject({
      valid: false,
      reason: "signature_missing",
    });
  });

  it("una clave revocada no puede firmar la rotacion siguiente (historial intacto)", async () => {
    const key1 = await ed25519Key();
    const key2 = await ed25519Key();
    const key3 = await ed25519Key();
    const inception = await signDidKeyEvent(
      {
        seq: 0,
        did: DID,
        eventType: "inception",
        prevEventHash: null,
        ed25519PublicKey: key1.publicKey,
        nextKeyCommitment: await computeKeyCommitment({ ed25519PublicKey: key2.publicKey }),
        occurredAt: OCCURRED,
      },
      [createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk)]
    );
    const revocation = await signDidKeyEvent(
      {
        seq: 1,
        did: DID,
        eventType: "revocation",
        prevEventHash: inception.eventHash,
        ed25519PublicKey: key1.publicKey,
        nextKeyCommitment: null,
        reason: "suspected_compromise",
        occurredAt: OCCURRED,
      },
      [createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk)]
    );
    // la clave revocada intenta rotar hacia key2
    const postRevocation = await signDidKeyEvent(
      {
        seq: 2,
        did: DID,
        eventType: "rotation",
        prevEventHash: revocation.eventHash,
        ed25519PublicKey: key2.publicKey,
        nextKeyCommitment: null,
        occurredAt: OCCURRED,
      },
      [
        createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk),
        createEd25519DidKeySigner(`${DID}#key-2`, key2.jwk),
      ]
    );
    const result = await verifyDidKeyLog([inception, revocation, postRevocation]);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("key_revoked");

    // la revocacion en si misma es valida y deja el historial auditable
    expect(await verifyDidKeyLog([inception, revocation])).toMatchObject({ valid: true, historyLength: 2 });
    expect(key3.publicKey).not.toBe(key2.publicKey);
  });

  it("soporta bundles hibridos: firma Ed25519 + ML-DSA-65 en la misma transicion", async () => {
    const key1 = await ed25519Key();
    const ml1 = mlDsaKey(11);
    const inception = await signDidKeyEvent(
      {
        seq: 0,
        did: DID,
        eventType: "inception",
        prevEventHash: null,
        ed25519PublicKey: key1.publicKey,
        mlDsa65PublicKey: ml1.publicKey,
        nextKeyCommitment: null,
        occurredAt: OCCURRED,
      },
      [createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk), ml1.signer(`${DID}#key-1-mldsa65`)]
    );
    expect(JSON.parse(inception.signatureJson).version).toBe(DID_KEY_LOG_VERSION);
    const result = await verifyDidKeyLog([inception]);
    expect(result.valid).toBe(true);
    expect(result.activeKeys[0]).toMatchObject({ ed25519PublicKey: key1.publicKey, mlDsa65PublicKey: ml1.publicKey });
    expect(isKeyActive(result, ml1.publicKey)).toBe(true);
  });

  it("VERAPQC: rechaza bundle hibrido firmado por una sola primitiva (hybrid_signature_incomplete) y exige PoP hibrida en rotacion", async () => {
    const key1 = await ed25519Key();
    const ml1 = mlDsaKey(21);
    const key2 = await ed25519Key();
    const ml2 = mlDsaKey(22);

    // 1) Inception hibrida firmada solo con Ed25519 => hybrid_signature_incomplete
    const singlePrimitiveInception = await signDidKeyEvent(
      {
        seq: 0,
        did: DID,
        eventType: "inception",
        prevEventHash: null,
        ed25519PublicKey: key1.publicKey,
        mlDsa65PublicKey: ml1.publicKey,
        nextKeyCommitment: null,
        occurredAt: OCCURRED,
      },
      [createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk)]
    );
    expect(await verifyDidKeyLog([singlePrimitiveInception])).toMatchObject({
      valid: false,
      reason: "hybrid_signature_incomplete",
    });

    // 2) Inception hibrida valida con commitment a bundle hibrido #2
    const nextCommitment = await computeKeyCommitment({
      ed25519PublicKey: key2.publicKey,
      mlDsa65PublicKey: ml2.publicKey,
    });
    const validInception = await signDidKeyEvent(
      {
        seq: 0,
        did: DID,
        eventType: "inception",
        prevEventHash: null,
        ed25519PublicKey: key1.publicKey,
        mlDsa65PublicKey: ml1.publicKey,
        nextKeyCommitment: nextCommitment,
        occurredAt: OCCURRED,
      },
      [createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk), ml1.signer(`${DID}#key-1-mldsa65`)]
    );

    // 3) Rotacion sin PoP ML-DSA-65 de la nueva clave => hybrid_signature_incomplete
    const missingIncomingPqcPop = await signDidKeyEvent(
      {
        seq: 1,
        did: DID,
        eventType: "rotation",
        prevEventHash: validInception.eventHash,
        ed25519PublicKey: key2.publicKey,
        mlDsa65PublicKey: ml2.publicKey,
        nextKeyCommitment: null,
        occurredAt: OCCURRED,
      },
      [
        createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk),
        ml1.signer(`${DID}#key-1-mldsa65`),
        createEd25519DidKeySigner(`${DID}#key-2`, key2.jwk),
      ]
    );
    expect(await verifyDidKeyLog([validInception, missingIncomingPqcPop])).toMatchObject({
      valid: false,
      reason: "hybrid_signature_incomplete",
    });

    // 4) Rotacion hibrida completa (ambas salientes + ambas entrantes PoP) => valid
    const validHybridRotation = await signDidKeyEvent(
      {
        seq: 1,
        did: DID,
        eventType: "rotation",
        prevEventHash: validInception.eventHash,
        ed25519PublicKey: key2.publicKey,
        mlDsa65PublicKey: ml2.publicKey,
        nextKeyCommitment: null,
        occurredAt: OCCURRED,
      },
      [
        createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk),
        ml1.signer(`${DID}#key-1-mldsa65`),
        createEd25519DidKeySigner(`${DID}#key-2`, key2.jwk),
        ml2.signer(`${DID}#key-2-mldsa65`),
      ]
    );
    const verified = await verifyDidKeyLog([validInception, validHybridRotation]);
    expect(verified.valid).toBe(true);
    expect(verified.activeKeys[0]).toMatchObject({
      ed25519PublicKey: key2.publicKey,
      mlDsa65PublicKey: ml2.publicKey,
    });
  });
});

describe("did:apw Key Event Log: capa de nodo (SQLite) y exposicion", () => {
  function tempEnv() {
    const dir = mkdtempSync(join(tmpdir(), "portaless-did-log-"));
    return { dir, env: { PORTALESS_SQLITE_PATH: join(dir, "portaless.db") } };
  }

  async function chain() {
    const key1 = await ed25519Key();
    const key2 = await ed25519Key();
    const inception = await signDidKeyEvent(
      {
        seq: 0,
        did: DID,
        eventType: "inception",
        prevEventHash: null,
        ed25519PublicKey: key1.publicKey,
        nextKeyCommitment: await computeKeyCommitment({ ed25519PublicKey: key2.publicKey }),
        occurredAt: OCCURRED,
      },
      [createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk)]
    );
    const rotation = await signDidKeyEvent(
      {
        seq: 1,
        did: DID,
        eventType: "rotation",
        prevEventHash: inception.eventHash,
        ed25519PublicKey: key2.publicKey,
        nextKeyCommitment: null,
        occurredAt: OCCURRED,
      },
      [
        createEd25519DidKeySigner(`${DID}#key-1`, key1.jwk),
        createEd25519DidKeySigner(`${DID}#key-2`, key2.jwk),
      ]
    );
    return { key1, key2, inception, rotation };
  }

  it("persiste el log append-only, es idempotente ante replays y rechaza transiciones invalidas", async () => {
    const { dir, env } = tempEnv();
    try {
      const { key2, inception, rotation } = await chain();
      const first = await appendDidKeyEvent(env, inception);
      expect(first).toMatchObject({ ok: true, duplicate: false });
      const replay = await appendDidKeyEvent(env, inception);
      expect(replay).toMatchObject({ ok: true, duplicate: true });

      const appended = await appendDidKeyEvent(env, rotation);
      expect(appended).toMatchObject({ ok: true, duplicate: false });
      expect(await loadDidKeyLog(env, DID)).toHaveLength(2);

      const state = await readDidKeyState(env, DID);
      expect(state?.valid).toBe(true);
      expect(state?.activeKeys[0].ed25519PublicKey).toBe(key2.publicKey);
      expect(await isDidKeyActive(env, DID, key2.publicKey)).toBe(true);

      // Rotacion con commitment incorrecto: no se persiste nada.
      const key1 = await ed25519Key();
      const bad = await signDidKeyEvent(
        {
          seq: 2,
          did: DID,
          eventType: "rotation",
          prevEventHash: rotation.eventHash,
          ed25519PublicKey: key1.publicKey,
          nextKeyCommitment: null,
          occurredAt: OCCURRED,
        },
        [
          createEd25519DidKeySigner(`${DID}#key-2`, key2.jwk),
          createEd25519DidKeySigner(`${DID}#key-3`, key1.jwk),
        ]
      );
      const rejected = await appendDidKeyEvent(env, bad);
      expect(rejected.ok).toBe(false);
      expect(rejected.error).toBe("missing_next_key_commitment");
      expect(await loadDidKeyLog(env, DID)).toHaveLength(2);

      const described = await describeDidKeyState(env, DID);
      expect(described).toMatchObject({ historyLength: 2, eventsUrl: "/api/did/key-log" });
      expect(described?.activeKeys).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sin storage el log es null (el sitio estatico no inventa historial)", async () => {
    expect(await loadDidKeyLog({}, DID)).toBeNull();
    expect(await readDidKeyState({}, DID)).toBeNull();
    expect(await describeDidKeyState({}, DID)).toBeNull();
    expect(await appendDidKeyEvent({}, {})).toMatchObject({ ok: false, error: "not_configured" });
  });

  it("GET /api/did/key-log responde 404 sin identidad de sitio o sin log", async () => {
    const noIdentity = await keyLogGet({
      request: new Request("https://nodo.example/api/did/key-log"),
      env: {},
    } as never);
    expect(noIdentity.status).toBe(404);
    expect((await noIdentity.json()).error).toBe("site_identity_not_found");
  });
});
