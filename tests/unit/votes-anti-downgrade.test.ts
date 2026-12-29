// v1.2.1 — Anti-downgrade estricto en POST /api/votes.
//
// Replica en el voto el patron fail-closed de functions/_shared/provenance-pqc.js:
// una identidad que ya declaro su clave ML-DSA-65 (registrada en el Key Event Log
// del nodo o pineada en el trust anchor) no puede degradar su voto a Ed25519.
// Los tres vectores negativos de esta suite son explicitos:
//
//   1. DOWNGRADE  sobre {alg:"ed25519"} contra un votante con PQC requerido
//   2. STRIP      sobre hibrido con la mitad ML-DSA-65 eliminada o vaciada
//   3. SUSTITUCION firma valida con una clave que no es la registrada/pineada
//
// Todas las claves se generan en runtime: el test no contiene material privado.

import { beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PQC_HYBRID_ALG,
  base64UrlToBytes,
  createEd25519DidKeySigner,
  domainSeparatedMessage,
  generateHybridKeyPair,
  signDidKeyEvent,
  signHybrid,
} from "@portaless/pqc-crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { buildHistoricalHybridV1Fixture } from "./_helpers/legacy-v1-fixtures";
import { canonicalVoteMessage, signContentVote } from "../../src/lib/did-vote";
import { rawEd25519ToDidKey } from "../../src/lib/ed25519-signing-core.mjs";
import { onRequestPost as postVote } from "../../functions/api/votes.js";
import { appendDidKeyEvent } from "../../functions/_shared/did-key-log.js";

const cleanupDirs: string[] = [];

function tempDbPath(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `portaless-votes-downgrade-${prefix}-`));
  cleanupDirs.push(dir);
  return join(dir, "data.sqlite");
}

process.on("exit", () => {
  for (const dir of cleanupDirs) rmSync(dir, { recursive: true, force: true });
});

type HybridIdentity = Awaited<ReturnType<typeof generateHybridKeyPair>>;

/** DID did:key derivado de la clave Ed25519 de la identidad hibrida. */
function didFor(identity: HybridIdentity): string {
  const raw = new Uint8Array(
    Buffer.from(String(identity.ed25519.publicKeyJwk.x), "base64url")
  );
  return rawEd25519ToDidKey(raw);
}

function ed25519PublicB64u(identity: HybridIdentity): string {
  return Buffer.from(String(identity.ed25519.publicKeyJwk.x), "base64url").toString("base64url");
}

async function ed25519CryptoKey(identity: HybridIdentity): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "jwk",
    identity.ed25519.privateKeyJwk,
    { name: "Ed25519" } as Algorithm,
    false,
    ["sign"]
  );
}

/** Cuerpo de voto firmado (Ed25519) + sobre hibrido opcional. */
async function voteBody(
  identity: HybridIdentity,
  voterDid: string,
  options: {
    vote?: 1 | -1;
    targetKey?: string;
    withPqc: boolean;
    /** "drop-ml" arranca la firma ML-DSA-65, "empty-ml" la deja vacia. */
    tamper?: "drop-ml" | "empty-ml";
    /** Clave ML-DSA-65 con la que se firma la mitad PQC (por defecto, la propia). */
    signWith?: HybridIdentity;
    /** Clave publica ML-DSA-65 declarada en el sobre (por defecto, la de signWith). */
    declareKey?: string;
    keyId?: string;
    alg?: string;
    issuedAt?: string;
  }
): Promise<Record<string, unknown>> {
  const vote = options.vote ?? 1;
  const targetKey = options.targetKey ?? "/pages/anti-downgrade/";
  const payload = await signContentVote({
    targetKey,
    vote,
    issuedAt: options.issuedAt,
    voterDid,
    privateKey: await ed25519CryptoKey(identity),
  });
  const body: Record<string, unknown> = { ...payload };
  if (!options.withPqc) return body;

  const signer = options.signWith ?? identity;
  const message = canonicalVoteMessage({
    targetKey: payload.targetKey,
    vote: payload.vote,
    voterDid: payload.voterDid,
    issuedAt: payload.issuedAt,
    jti: payload.jti,
  });
  // Lote 3.1: emisión por defecto v2 (signHybrid); el fixture de downgrade
  // {alg:"ed25519"} se firma explícitamente como v1 (signHybridV1).
  const envelope =
    options.alg === "ed25519"
      ? await buildHistoricalHybridV1Fixture({
          domain: "apw-vote",
          payload: message,
          ed25519PrivateKeyJwk: identity.ed25519.privateKeyJwk,
          mlDsa65SecretKeyB64u: signer.mlDsa65.secretKeyB64u,
        })
      : await signHybrid({
          domain: "apw-vote",
          payload: message,
          ed25519PrivateKeyJwk: identity.ed25519.privateKeyJwk,
          mlDsa65SecretKeyB64u: signer.mlDsa65.secretKeyB64u,
        });
  const pqc: Record<string, unknown> = {
    ...envelope,
    mlDsa65PublicKey: options.declareKey ?? signer.mlDsa65.publicKeyB64u,
  };
  if (options.alg) pqc.alg = options.alg;
  if (options.keyId) pqc.keyId = options.keyId;
  if (options.tamper === "drop-ml") delete pqc.mlDsa65;
  if (options.tamper === "empty-ml") pqc.mlDsa65 = "";
  body.pqc = pqc;
  return body;
}

function voteCtx(body: unknown, env: Record<string, unknown>) {
  return {
    request: new Request("https://node.example/api/votes", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.90" },
      body: JSON.stringify(body),
    }),
    env: { VOTES_RATE_LIMIT_MAX: "500", ...env },
  } as never;
}

describe("v1.2.1 — anti-downgrade estricto en POST /api/votes", () => {
  let identity: HybridIdentity;
  let attacker: HybridIdentity;
  let voterDid: string;
  let dbPath: string;
  /** Clave pineada en el trust anchor del nodo para el votante. */
  let pinned: Map<string, string>;
  /** Clave registrada en el Key Event Log del nodo para el votante. */
  let registeredDbPath: string;

  beforeAll(async () => {
    identity = await generateHybridKeyPair();
    attacker = await generateHybridKeyPair();
    voterDid = didFor(identity);
    dbPath = tempDbPath("pinned");
    pinned = new Map<string, string>([[voterDid, identity.mlDsa65.publicKeyB64u]]);

    // Registro del votante en el Key Event Log del nodo: inception con la
    // clave Ed25519 del did:key y su clave ML-DSA-65.
    registeredDbPath = tempDbPath("registered");
    const inception = await signDidKeyEvent(
      {
        seq: 0,
        did: voterDid,
        eventType: "inception",
        prevEventHash: null,
        ed25519PublicKey: ed25519PublicB64u(identity),
        mlDsa65PublicKey: identity.mlDsa65.publicKeyB64u,
        nextKeyCommitment: null,
        occurredAt: "2026-12-05T00:00:00.000Z",
      },
      [
        createEd25519DidKeySigner(`${voterDid}#key-1`, identity.ed25519.privateKeyJwk),
        {
          keyId: `${voterDid}#key-1-mldsa65`,
          alg: "ml-dsa-65",
          signBytes: (bytes: Uint8Array) =>
            ml_dsa65.sign(bytes, base64UrlToBytes(identity.mlDsa65.secretKeyB64u)!),
        },
      ]
    );
    const appended = await appendDidKeyEvent({ PORTALESS_SQLITE_PATH: registeredDbPath }, inception);
    expect(appended.ok).toBe(true);
  });

  // ------------------------------------------------------------- línea base

  it("acepta el voto hibrido completo de una identidad con clave pineada", async () => {
    const res = await postVote(
      voteCtx(await voteBody(identity, voterDid, { withPqc: true }), {
        PORTALESS_SQLITE_PATH: dbPath,
        __PORTALESS_PQC_KEY_PINS: pinned,
      })
    );
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it("acepta el voto hibrido completo de una identidad registrada en el Key Event Log", async () => {
    const res = await postVote(
      voteCtx(await voteBody(identity, voterDid, { withPqc: true }), {
        PORTALESS_SQLITE_PATH: registeredDbPath,
      })
    );
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  // ------------------------------------- 1. DOWNGRADE (sobre {alg:"ed25519"})

  it("DOWNGRADE: rechaza {alg:\"ed25519\"} contra un votante con clave pineada", async () => {
    const body = await voteBody(identity, voterDid, { withPqc: true, alg: "ed25519" });
    const res = await postVote(
      voteCtx(body, { PORTALESS_SQLITE_PATH: dbPath, __PORTALESS_PQC_KEY_PINS: pinned })
    );
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("pqc_downgrade_rejected");
  });

  it("DOWNGRADE: rechaza {alg:\"ed25519\"} contra un votante con clave registrada", async () => {
    const body = await voteBody(identity, voterDid, { withPqc: true, alg: "ed25519" });
    const res = await postVote(voteCtx(body, { PORTALESS_SQLITE_PATH: registeredDbPath }));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("pqc_downgrade_rejected");
  });

  it("DOWNGRADE: rechaza un voto sin sobre pqc cuando la clave esta pineada", async () => {
    const res = await postVote(
      voteCtx(await voteBody(identity, voterDid, { withPqc: false }), {
        PORTALESS_SQLITE_PATH: dbPath,
        __PORTALESS_PQC_KEY_PINS: pinned,
      })
    );
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("pqc_required_for_pinned_did");
  });

  it("DOWNGRADE: rechaza un voto sin sobre pqc cuando la clave esta registrada", async () => {
    const res = await postVote(
      voteCtx(await voteBody(identity, voterDid, { withPqc: false }), {
        PORTALESS_SQLITE_PATH: registeredDbPath,
      })
    );
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("pqc_required_for_registered_did");
  });

  // ------------------------------------------- 2. STRIP (mitad PQC arrancada)

  it("STRIP: rechaza el sobre hibrido con la firma ML-DSA-65 eliminada", async () => {
    const body = await voteBody(identity, voterDid, { withPqc: true, tamper: "drop-ml" });
    const res = await postVote(
      voteCtx(body, { PORTALESS_SQLITE_PATH: dbPath, __PORTALESS_PQC_KEY_PINS: pinned })
    );
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("pqc_hybrid_signature_incomplete");
  });

  it("STRIP: rechaza el sobre hibrido con la firma ML-DSA-65 vaciada", async () => {
    const body = await voteBody(identity, voterDid, { withPqc: true, tamper: "empty-ml" });
    const res = await postVote(
      voteCtx(body, { PORTALESS_SQLITE_PATH: registeredDbPath })
    );
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("pqc_hybrid_signature_incomplete");
  });

  it("STRIP: rechaza el sobre hibrido sin clave ML-DSA-65 declarada ni registrada", async () => {
    const body = await voteBody(identity, voterDid, { withPqc: true });
    delete (body.pqc as Record<string, unknown>).mlDsa65PublicKey;
    const res = await postVote(voteCtx(body, { PORTALESS_SQLITE_PATH: tempDbPath("strip") }));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("pqc_hybrid_signature_incomplete");
  });

  // --------------------------------------- 3. SUSTITUCION (clave que no toca)

  it("SUSTITUCION: rechaza una firma valida con otra clave frente al pin del nodo", async () => {
    const body = await voteBody(identity, voterDid, {
      withPqc: true,
      signWith: attacker,
      declareKey: attacker.mlDsa65.publicKeyB64u,
    });
    const res = await postVote(
      voteCtx(body, { PORTALESS_SQLITE_PATH: dbPath, __PORTALESS_PQC_KEY_PINS: pinned })
    );
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("pqc_pinned_key_mismatch");
  });

  it("SUSTITUCION: rechaza una firma valida con otra clave frente a la clave registrada", async () => {
    const body = await voteBody(identity, voterDid, {
      withPqc: true,
      signWith: attacker,
      declareKey: attacker.mlDsa65.publicKeyB64u,
    });
    const res = await postVote(voteCtx(body, { PORTALESS_SQLITE_PATH: registeredDbPath }));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("pqc_registered_key_mismatch");
  });

  it("SUSTITUCION: rechaza declarar la clave registrada pero firmar con otra", async () => {
    // La clave declarada es la registrada, pero los bytes estan firmados por la
    // clave del atacante: la firma no verifica contra la clave del registro.
    const body = await voteBody(identity, voterDid, {
      withPqc: true,
      signWith: attacker,
      declareKey: identity.mlDsa65.publicKeyB64u,
    });
    const res = await postVote(voteCtx(body, { PORTALESS_SQLITE_PATH: registeredDbPath }));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("pqc_hybrid_ml_dsa65_invalid");
  });

  it("SUSTITUCION: rechaza un keyId que no corresponde a la clave registrada", async () => {
    const body = await voteBody(identity, voterDid, {
      withPqc: true,
      keyId: `${voterDid}#key-9`,
    });
    const res = await postVote(voteCtx(body, { PORTALESS_SQLITE_PATH: registeredDbPath }));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("pqc_key_id_mismatch");
  });

  it("SUSTITUCION: acepta el keyId correcto de la clave registrada", async () => {
    const body = await voteBody(identity, voterDid, {
      withPqc: true,
      keyId: `${voterDid}#key-1`,
    });
    const res = await postVote(voteCtx(body, { PORTALESS_SQLITE_PATH: registeredDbPath }));
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  // ------------------------------------------------------- compatibilidad

  it("un DID sin clave registrada ni pineada sigue votando en modo Ed25519-only", async () => {
    const plain = await generateHybridKeyPair();
    const plainDid = didFor(plain);
    const res = await postVote(
      voteCtx(await voteBody(plain, plainDid, { withPqc: false }), {
        PORTALESS_SQLITE_PATH: tempDbPath("legacy"),
      })
    );
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it("un DID sin registro sigue aceptando un sobre {alg:\"ed25519\"} (vector permisivo de hybrid.ts)", async () => {
    const plain = await generateHybridKeyPair();
    const plainDid = didFor(plain);
    const body = await voteBody(plain, plainDid, { withPqc: true, alg: "ed25519" });
    const res = await postVote(voteCtx(body, { PORTALESS_SQLITE_PATH: tempDbPath("legacy-ed") }));
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });
});

describe("v1.2.1 — el modo estricto no cambia hybrid.ts ni el sobre canonico", () => {
  it("PQC_HYBRID_ALG sigue siendo el identificador de suite del sobre hibrido", () => {
    expect(PQC_HYBRID_ALG).toBe("ed25519+ml-dsa-65");
  });

  it("el mensaje de dominio del voto es estable (sin cambios de wire-format)", () => {
    const message = canonicalVoteMessage({
      targetKey: "/pages/x/",
      vote: 1,
      voterDid: "did:key:zTest",
      issuedAt: "2026-12-05T00:00:00.000Z",
      jti: "jti-test",
    });
    expect(message).toContain("portaless:vote:v1");
    // El mismo mensaje alimenta la firma Ed25519 y la mitad ML-DSA-65.
    expect(domainSeparatedMessage("apw-vote", message)).toBeInstanceOf(Uint8Array);
  });

  it("el prefijo de dominio PQC del voto no cambia (apw-vote)", () => {
    const bytes = domainSeparatedMessage("apw-vote", "payload");
    const text = new TextDecoder().decode(bytes);
    expect(text.startsWith("portaless-pqc-hybrid/v1\napw-vote\n")).toBe(true);
  });

  it("v1.2.2 vector negativo: Ed25519 legítima + clave ML-DSA-65 sustituida es rechazada con requirePqc", async () => {
    const { verifyHybrid } = await import("@portaless/pqc-crypto");
    const legitimate = await generateHybridKeyPair();
    const attacker = await generateHybridKeyPair();

    const payload = canonicalVoteMessage({
      targetKey: "/pages/substituted-pqc/",
      vote: 1,
      voterDid: didFor(legitimate),
      issuedAt: "2026-12-07T00:00:00.000Z",
      jti: "jti-substituted-mldsa",
    });

    // Sign with legitimate Ed25519 + attacker's substituted ML-DSA-65 secret key
    const forgedEnvelope = await signHybrid({
      domain: "apw-vote",
      payload,
      ed25519PrivateKeyJwk: legitimate.ed25519.privateKeyJwk,
      mlDsa65SecretKeyB64u: attacker.mlDsa65.secretKeyB64u,
    });

    const verified = await verifyHybrid({
      domain: "apw-vote",
      payload,
      envelope: forgedEnvelope,
      ed25519PublicKey: legitimate.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: legitimate.mlDsa65.publicKeyB64u,
      requirePqc: true,
    });

    expect(verified.valid).toBe(false);
    expect(verified.reason).toBe("hybrid_ml_dsa65_invalid");
  });
});

describe("Fase 3 / Lote 3.1 — cutover v2 para identidades enroladas/pineadas (minVersion por fecha)", () => {
  let identity: HybridIdentity;
  let voterDid: string;
  let dbPath: string;
  let pinned: Map<string, string>;

  beforeAll(async () => {
    identity = await generateHybridKeyPair();
    voterDid = didFor(identity);
    dbPath = tempDbPath("cutover");
    pinned = new Map<string, string>([[voterDid, identity.mlDsa65.publicKeyB64u]]);
  });

  async function v1Body(issuedAt?: string): Promise<Record<string, unknown>> {
    const body = await voteBody(identity, voterDid, { withPqc: true, issuedAt });
    const message = canonicalVoteMessage({
      targetKey: body.targetKey as string,
      vote: body.vote as 1,
      voterDid: body.voterDid as string,
      issuedAt: (body.issuedAt as string) ?? new Date().toISOString(),
      jti: body.jti as string,
    });
    const v1Envelope = await buildHistoricalHybridV1Fixture({
      domain: "apw-vote",
      payload: message,
      ed25519PrivateKeyJwk: identity.ed25519.privateKeyJwk,
      mlDsa65SecretKeyB64u: identity.mlDsa65.secretKeyB64u,
    });
    (body.pqc as Record<string, unknown>) = {
      ...v1Envelope,
      mlDsa65PublicKey: identity.mlDsa65.publicKeyB64u,
    };
    return body;
  }

  it("post-cutover: un sobre v1 de votante pineado se rechaza (pqc_downgrade_rejected)", async () => {
    // Cutover fijado en el pasado (vía env) para poder firmar con issuedAt=now.
    const res = await postVote(
      voteCtx(await v1Body(), {
        PORTALESS_SQLITE_PATH: dbPath,
        __PORTALESS_PQC_KEY_PINS: pinned,
        __PORTALESS_PQC_V2_CUTOVER_AT: "2026-12-01T00:00:00.000Z",
      })
    );
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("pqc_downgrade_rejected");
  });

  it("pre-cutover: un sobre v1 de votante pineado sigue aceptándose (histórico solo lectura)", async () => {
    const res = await postVote(
      voteCtx(await v1Body(), {
        PORTALESS_SQLITE_PATH: dbPath,
        __PORTALESS_PQC_KEY_PINS: pinned,
        __PORTALESS_PQC_V2_CUTOVER_AT: "2027-06-01T00:00:00.000Z",
      })
    );
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it("H-1 fail-closed: un __PORTALESS_PQC_V2_CUTOVER_AT malformado cae al cutover seguro (v1 rechazado)", async () => {
    // El override de entorno solo se acepta si es ISO-8601 válido; "invalid",
    // "not-a-date", "" o no-string deben caer al default PQC_HYBRID_V2_CUTOVER_AT
    // (2026-12-18T00:00:00Z, ya pasado) y forzar minVersion: 2.
    for (const badCutover of ["invalid", "not-a-date", "2026-99-99T00:00:00Z", "", 42 as unknown as string]) {
      const res = await postVote(
        voteCtx(await v1Body(), {
          PORTALESS_SQLITE_PATH: dbPath,
          __PORTALESS_PQC_KEY_PINS: pinned,
          __PORTALESS_PQC_V2_CUTOVER_AT: badCutover,
        })
      );
      expect(res.status, `cutover=${String(badCutover)}`).toBe(401);
      expect((await res.json()).error, `cutover=${String(badCutover)}`).toBe("pqc_downgrade_rejected");
    }
  });

  it("post-cutover: la emisión por defecto v2 de votante pineado se acepta", async () => {
    const res = await postVote(
      voteCtx(await voteBody(identity, voterDid, { withPqc: true }), {
        PORTALESS_SQLITE_PATH: dbPath,
        __PORTALESS_PQC_KEY_PINS: pinned,
        __PORTALESS_PQC_V2_CUTOVER_AT: "2026-12-01T00:00:00.000Z",
      })
    );
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });
});
