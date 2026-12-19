// v0.9.0 — Integración PQC híbrida (Ed25519 + ML-DSA-65, FIPS 204) y sellos
// SLH-DSA (FIPS 205) sobre las 7 superficies de firma del Core:
//   1. did:apw (did.json)      5. plugins (manifiestos firmados)
//   2. votos (/api/votes)      6. release-manifest.json + CI
//   3. federación (feed)       7. Web Bot Auth (middleware)
//   4. provenance / APWC
// Todas fail-closed: un sobre declarado híbrido exige AMBAS mitades válidas;
// los artefactos legados Ed25519-only siguen verificando (retrocompatibles).

import { describe, it, expect, beforeAll } from "vitest";
import { generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

import {
  PQC_HYBRID_ALG,
  bytesToBase64Url,
  domainSeparatedMessage,
  generateHybridKeyPair,
  signHybrid,
  base64UrlToBytes,
  generateSlhKeyPair,
} from "@portaless/pqc-crypto";
import {
  appendHybridVerificationMethod,
  loadActiveKeyPqc,
} from "../../functions/_shared/pqc-node-keys.js";
import { canonicalVoteMessage, signContentVote } from "../../src/lib/did-vote";
import { onRequestPost as votePost } from "../../functions/api/votes.js";
import {
  signFederationFeedHybrid,
  verifyFederationFeedHybrid,
} from "../../functions/_shared/federation-pqc.js";
import { FEDERATION_FEED_SCHEMA } from "../../src/lib/content-federation";
import { buildProvenancePqc, verifyProvenancePqc } from "../../functions/_shared/provenance-pqc.js";
import { formatGusTimestampV1Utc } from "../../src/lib/lineage-summary";
import { buildHistoricalSlhV1SealFixture } from "./_helpers/legacy-v1-fixtures";
import { createProvenanceStore } from "../../functions/_shared/provenance-store.js";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";
import {
  buildPluginSignatureCanonical,
  PLUGIN_SIGNATURE_SCHEMA,
  verifyPluginTrust,
} from "../../src/lib/plugin-trust";
import { onRequestPost as pluginVerifyPost } from "../../functions/admin/api/plugins/verify.js";
import {
  isHybridAgentKeyJwk,
  verifyHybridBotAuth,
} from "../../functions/_shared/bot-auth-pqc.js";
import {
  buildSignatureBase,
  parseSignatureHeader,
  parseSignatureInput,
} from "@portaless/pqc-crypto";
import { rawEd25519ToDidKey } from "../../src/lib/ed25519-signing-core.mjs";

const cleanupDirs: string[] = [];
function tempDbPath(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), `portaless-pqc-${prefix}-`));
  cleanupDirs.push(dir);
  return join(dir, "data.sqlite");
}

process.on("exit", () => {
  for (const dir of cleanupDirs) rmSync(dir, { recursive: true, force: true });
});

function b64u(bytes: Uint8Array): string {
  return bytesToBase64Url(bytes);
}

/** Par Ed25519 extractable (JWK) + clave ML-DSA-65 del "votante/agente". */
async function makeHybridIdentity() {
  const kp = await generateHybridKeyPair();
  return kp;
}

describe("S1 — did:apw: verificationMethod híbrido en did.json", () => {
  it("publica la clave ML-DSA-65 junto a la Ed25519 cuando el nodo la tiene (v24)", async () => {
    const dbPath = tempDbPath("did");
    const db = new Database(dbPath);
    db.exec(
      "CREATE TABLE site_identity_keys (kid TEXT PRIMARY KEY, site_id TEXT, public_key_jwk TEXT, key_algorithm TEXT, valid_from TEXT, valid_to TEXT, key_id TEXT, key_sequence INTEGER, ml_dsa65_public_key TEXT, pqc_alg TEXT)"
    );
    db.prepare(
      "INSERT INTO site_identity_keys (kid, site_id, public_key_jwk, key_algorithm, valid_from, key_id, key_sequence, ml_dsa65_public_key, pqc_alg) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run("kid-1", "default", "{}", "Ed25519", "2026-01-01", "#key-1", 1, "MLDSAPUBB64U", "ed25519+ml-dsa-65");
    db.close();

    const pqc = await loadActiveKeyPqc({ PORTALESS_SQLITE_PATH: dbPath });
    expect(pqc).toMatchObject({ mlDsa65PublicKey: "MLDSAPUBB64U", pqcAlg: "ed25519+ml-dsa-65" });

    const did = "did:apw:node.example";
    const doc: any = { id: did, verificationMethod: [{ id: `${did}#key-1`, type: "Ed25519Key" }] };
    appendHybridVerificationMethod(doc, did, pqc);
    expect(doc.verificationMethod).toHaveLength(2);
    expect(doc.verificationMethod[1]).toMatchObject({
      id: `${did}#ml-dsa-65`,
      type: "ML-DSA-65",
      publicKeyBase64url: "MLDSAPUBB64U",
      algorithm: "ed25519+ml-dsa-65",
    });
    // idempotente
    appendHybridVerificationMethod(doc, did, pqc);
    expect(doc.verificationMethod).toHaveLength(2);
  });

  it("sin clave PQC el documento DID sale idéntico (retrocompatible)", async () => {
    const dbPath = tempDbPath("did-legacy");
    const db = new Database(dbPath);
    db.exec(
      "CREATE TABLE site_identity_keys (kid TEXT PRIMARY KEY, site_id TEXT, public_key_jwk TEXT, key_algorithm TEXT, valid_from TEXT, valid_to TEXT, key_id TEXT, key_sequence INTEGER, ml_dsa65_public_key TEXT, pqc_alg TEXT)"
    );
    db.close();
    const pqc = await loadActiveKeyPqc({ PORTALESS_SQLITE_PATH: dbPath });
    expect(pqc).toBeNull();
    const doc: any = { id: "did:apw:x", verificationMethod: [{ id: "did:apw:x#key-1" }] };
    appendHybridVerificationMethod(doc, "did:apw:x", pqc);
    expect(doc.verificationMethod).toHaveLength(1);
    // y ante una base sin columnas v24 tampoco se rompe
    const dbPath2 = tempDbPath("did-nocol");
    const db2 = new Database(dbPath2);
    db2.exec("CREATE TABLE site_identity_keys (kid TEXT PRIMARY KEY, site_id TEXT)");
    db2.close();
    expect(await loadActiveKeyPqc({ PORTALESS_SQLITE_PATH: dbPath2 })).toBeNull();
  });
});

describe("S2 — votos: sobre híbrido ed25519+ml-dsa-65 en /api/votes", () => {
  let identity: Awaited<ReturnType<typeof makeHybridIdentity>>;
  let voterDid: string;
  let dbPath: string;

  beforeAll(async () => {
    identity = await makeHybridIdentity();
    const raw = base64UrlToBytes(String(identity.ed25519.publicKeyJwk.x))!;
    voterDid = rawEd25519ToDidKey(raw);
    dbPath = tempDbPath("votes");
  });

  async function makeHybridVoteBody(vote: 1 | -1, withPqc: boolean, tamper?: "ml" | "drop-ml") {
    const votePayload = await signContentVote({
      targetKey: "/blog/welcome/",
      vote,
      voterDid,
      privateKey: await crypto.subtle.importKey(
        "jwk",
        identity.ed25519.privateKeyJwk,
        { name: "Ed25519" } as Algorithm,
        false,
        ["sign"]
      ),
    });
    const message = canonicalVoteMessage({
      targetKey: votePayload.targetKey,
      vote: votePayload.vote,
      voterDid: votePayload.voterDid,
      issuedAt: votePayload.issuedAt,
      jti: votePayload.jti,
    });
    const body: Record<string, unknown> = { ...votePayload };
    if (withPqc) {
      const envelope = await signHybrid({
        domain: "apw-vote",
        payload: message,
        ed25519PrivateKeyJwk: identity.ed25519.privateKeyJwk,
        mlDsa65SecretKeyB64u: identity.mlDsa65.secretKeyB64u,
      });
      if (tamper === "ml") {
        const ml = base64UrlToBytes(envelope.mlDsa65!)!;
        ml[3] ^= 0x01;
        envelope.mlDsa65 = b64u(ml);
      }
      if (tamper === "drop-ml") delete envelope.mlDsa65;
      body.pqc = { ...envelope, mlDsa65PublicKey: identity.mlDsa65.publicKeyB64u };
    }
    return body;
  }

  function ctx(body: unknown) {
    return {
      request: new Request("https://node.example/api/votes", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.77" },
        body: JSON.stringify(body),
      }),
      env: { PORTALESS_SQLITE_PATH: dbPath, VOTES_RATE_LIMIT_MAX: "100" },
    } as never;
  }

  it("acepta un voto híbrido válido y persiste la evidencia PQC (columnas v24)", async () => {
    const res = await votePost(ctx(await makeHybridVoteBody(1, true)));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    const db = new Database(dbPath);
    const row = db.prepare("SELECT hybrid_alg, ml_dsa65_signature FROM content_votes WHERE voter_did = ?").get(voterDid) as any;
    db.close();
    expect(row.hybrid_alg).toBe(PQC_HYBRID_ALG);
    expect(typeof row.ml_dsa65_signature).toBe("string");
    expect(row.ml_dsa65_signature.length).toBeGreaterThan(100);
  });

  it("RECHAZA fail-closed un voto híbrido con la mitad ML-DSA-65 alterada", async () => {
    const res = await votePost(ctx(await makeHybridVoteBody(1, true, "ml")));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("pqc_hybrid_ml_dsa65_invalid");
  });

  it("RECHAZA fail-closed un sobre híbrido incompleto (sin mitad ML-DSA-65)", async () => {
    const res = await votePost(ctx(await makeHybridVoteBody(1, true, "drop-ml")));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("pqc_hybrid_signature_incomplete");
  });

  it("los votos legados Ed25519-only siguen pasando sin sobre pqc", async () => {
    const res = await votePost(ctx(await makeHybridVoteBody(1, false)));
    expect(res.status).toBe(200);
  });

  it("pinning: un DID con clave ML-DSA-65 pineada exige la mitad PQC y la verifica contra esa clave", async () => {
    const pins = (key: string) => new Map<string, string>([[voterDid, key]]);
    const withPins = (body: unknown, key: string) => {
      const base = ctx(body) as any;
      return { ...base, env: { ...base.env, __PORTALESS_PQC_KEY_PINS: pins(key) } };
    };

    // 1) Sin sobre pqc: el DID pineado no puede votar solo con Ed25519.
    const noPqc = await votePost(withPins(await makeHybridVoteBody(1, false), identity.mlDsa65.publicKeyB64u));
    expect(noPqc.status).toBe(401);
    expect((await noPqc.json()).error).toBe("pqc_required_for_pinned_did");

    // 2) Sobre con una clave auto-afirmada distinta de la pineada: rechazado.
    const foreign = await makeHybridIdentity();
    const swapped = await votePost(withPins(await makeHybridVoteBody(1, true), foreign.mlDsa65.publicKeyB64u));
    expect(swapped.status).toBe(401);
    expect((await swapped.json()).error).toBe("pqc_pinned_key_mismatch");

    // 3) Con el pin correcto el voto hibrido pasa.
    const ok = await votePost(withPins(await makeHybridVoteBody(1, true), identity.mlDsa65.publicKeyB64u));
    expect(ok.status).toBe(200);
    expect((await ok.json()).ok).toBe(true);

    // 4) Configuracion de pins invalida: 503 fail-closed (nunca degrada a "sin pinning").
    const base = ctx(await makeHybridVoteBody(1, true)) as any;
    const broken = await votePost({
      ...base,
      env: { ...base.env, PORTALESS_PQC_KEY_PINS: "{not-json" },
    });
    expect(broken.status).toBe(503);
    expect((await broken.json()).error).toBe("pqc_key_pins_misconfigured");
  });
});

describe("S3 — federación: feed firmado con sobre híbrido", () => {
  let identity: Awaited<ReturnType<typeof makeHybridIdentity>>;
  const origin = "https://peer.example";
  const issuerDid = "did:apw:peer.example";

  beforeAll(async () => {
    identity = await makeHybridIdentity();
  });

  function feedBody() {
    return {
      schema: FEDERATION_FEED_SCHEMA,
      issuerDid,
      origin,
      generatedAt: "2026-12-05T00:00:00.000Z",
      items: [
        {
          slug: "hola",
          url: `${origin}/blog/hola/`,
          title: "Hola",
          description: "",
          flairs: [],
          publishedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    };
  }

  it("firma y verifica el feed híbrido (AMBAS mitades), y el verificador falla closed ante alteración", async () => {
    const signed = await signFederationFeedHybrid({
      feedBody: feedBody(),
      ed25519PrivateKeyJwk: identity.ed25519.privateKeyJwk,
      publicKeyB64: String(identity.ed25519.publicKeyJwk.x),
      mlDsa65SecretKeyB64u: identity.mlDsa65.secretKeyB64u,
    });
    expect(signed.signature?.pqc?.alg).toBe(PQC_HYBRID_ALG);

    const ok = await verifyFederationFeedHybrid({
      rawFeed: signed,
      expectedOrigin: origin,
      expectedDid: issuerDid,
      expectedPublicKeyB64: String(identity.ed25519.publicKeyJwk.x),
      expectedMlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.hybridVerified).toBe(true);

    // 1 byte alterado en la mitad ML-DSA-65 -> RECHAZA fail-closed
    const tampered = JSON.parse(JSON.stringify(signed));
    const ml = base64UrlToBytes(tampered.signature.pqc.mlDsa65)!;
    ml[9] ^= 0x01;
    tampered.signature.pqc.mlDsa65 = b64u(ml);
    const bad = await verifyFederationFeedHybrid({
      rawFeed: tampered,
      expectedOrigin: origin,
      expectedDid: issuerDid,
      expectedPublicKeyB64: String(identity.ed25519.publicKeyJwk.x),
      expectedMlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
    });
    expect(bad.ok).toBe(false);

    // peer sin clave ML-DSA registrada -> RECHAZA (no hay downgrade)
    const noPeerKey = await verifyFederationFeedHybrid({
      rawFeed: signed,
      expectedOrigin: origin,
      expectedDid: issuerDid,
      expectedPublicKeyB64: String(identity.ed25519.publicKeyJwk.x),
      expectedMlDsa65PublicKeyB64u: null,
    });
    expect(noPeerKey.ok).toBe(false);

    // sobre híbrido declarado pero incompleto -> RECHAZA
    const incomplete = JSON.parse(JSON.stringify(signed));
    delete incomplete.signature.pqc.mlDsa65;
    const badShape = await verifyFederationFeedHybrid({
      rawFeed: incomplete,
      expectedOrigin: origin,
      expectedDid: issuerDid,
      expectedPublicKeyB64: String(identity.ed25519.publicKeyJwk.x),
      expectedMlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
    });
    expect(badShape.ok).toBe(false);
  });

  it("los feeds legados Ed25519-only siguen verificando (retrocompatible)", async () => {
    const { signFederationFeed } = await import("../../src/lib/content-federation");
    const legacy = await signFederationFeed(
      feedBody(),
      identity.ed25519.privateKeyJwk,
      String(identity.ed25519.publicKeyJwk.x)
    );
    const ok = await verifyFederationFeedHybrid({
      rawFeed: legacy,
      expectedOrigin: origin,
      expectedDid: issuerDid,
      expectedPublicKeyB64: String(identity.ed25519.publicKeyJwk.x),
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.hybridVerified).toBe(false);
  });

  it("pinning: un peer con clave ML-DSA-65 registrada no puede degradar a Ed25519-only", async () => {
    const { signFederationFeed } = await import("../../src/lib/content-federation");
    const legacy = await signFederationFeed(
      feedBody(),
      identity.ed25519.privateKeyJwk,
      String(identity.ed25519.publicKeyJwk.x)
    );
    const pinned = await verifyFederationFeedHybrid({
      rawFeed: legacy,
      expectedOrigin: origin,
      expectedDid: issuerDid,
      expectedPublicKeyB64: String(identity.ed25519.publicKeyJwk.x),
      expectedMlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
    });
    expect(pinned.ok).toBe(false);
    if (!pinned.ok) expect(pinned.message).toContain("pineada");

    // El mismo feed sin clave PQC registrada sigue verificando como hoy.
    const unpinned = await verifyFederationFeedHybrid({
      rawFeed: legacy,
      expectedOrigin: origin,
      expectedDid: issuerDid,
      expectedPublicKeyB64: String(identity.ed25519.publicKeyJwk.x),
      expectedMlDsa65PublicKeyB64u: null,
    });
    expect(unpinned.ok).toBe(true);
    if (unpinned.ok) expect(unpinned.hybridVerified).toBe(false);
  });
});

describe("S4 — provenance/APWC: firma híbrida + sello SLH-DSA sobre (contentHash + gt-*)", { timeout: 120000 }, () => {
  const GT = "gt-2031DY-09-22-M-06:19:00-SC-TCJ+0";
  const SUBJECT = "did:apw:node.example:publications:welcome:v1";
  const HASH = "sha256:6fe0da841a23457d5f4d8ff2e3e339b2789f8fc145bea32921bc7ff0a06d2106";

  it("adjunta y verifica evidencia PQC completa en un evento de la cadena (SQLite real)", async () => {
    const dbPath = tempDbPath("prov");
    const env: any = { PORTALESS_SQLITE_PATH: dbPath };
    const pubs = await createPublicationsStore(env);
    await pubs!.create({
      slug: "welcome", title: "W", description: "", body: "b", flairs: [], status: "published",
      lang: "es", pubDate: new Date().toISOString(), updatedAt: new Date().toISOString(), updatedBy: "u",
    });
    pubs!.db?.close?.();

    const { privateKey } = generateKeyPairSync("ed25519");
    const spki = privateKey.export && (await crypto.subtle.importKey) ? null : null;
    // signer del nodo (Ed25519 via node:crypto, igual que provenance.test.ts)
    const { publicKey } = generateKeyPairSync("ed25519");
    const spkiPub = publicKey.export({ format: "der", type: "spki" }) as Buffer;
    const nodeDid = rawEd25519ToDidKey(new Uint8Array(spkiPub.subarray(-32)));
    const signer = {
      did: nodeDid,
      signBytes: async (payload: Uint8Array) => new Uint8Array(nodeSign(null, Buffer.from(payload), privateKey)),
    };

    const identity = await makeHybridIdentity();
    const slhKey = await generateSlhKeyPair("slh-node-1");

    const store = await createProvenanceStore(env);
    await store!.upsertActor({ did: nodeDid, type: "human", displayName: "Nodo", verification: "node_key" });
    const event = await store!.appendProvenanceEvent({
      targetType: "publication",
      targetKey: "welcome",
      actorDid: nodeDid,
      actorType: "human",
      action: "publish",
      signer,
      pqc: async (signedEvent: any) => {
        const envelope = await signHybrid({
          domain: "apw-provenance",
          payload: signedEvent.event_hash,
          ed25519PrivateKeyJwk: identity.ed25519.privateKeyJwk,
          mlDsa65SecretKeyB64u: identity.mlDsa65.secretKeyB64u,
        });
        const historicalSeal = await buildHistoricalSlhV1SealFixture({
          subjectDid: SUBJECT,
          contentHash: HASH,
          gusTimestamp: GT,
          utcTimestamp: "2026-12-03T06:19:00.000Z",
          version: 1,
          keyId: slhKey.keyId,
          secretKeyB64u: slhKey.secretKeyB64u,
        });
        return {
          hybridAlg: envelope.alg,
          hybridSignature: JSON.stringify(envelope),
          slhSeal: JSON.stringify(historicalSeal),
        };
      },
    });

    const evidence = await store!.getEventPqcEvidence(event.event_id);
    expect(evidence?.hybridAlg).toBe(PQC_HYBRID_ALG);
    expect(evidence?.slhSeal).toBeTruthy();

    // VERIFICA: sello válido + firma híbrida válida sobre el event_hash exacto
    const verified = await verifyProvenancePqc({
      evidence,
      ed25519PublicKey: identity.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
      slhPublicKeyB64u: slhKey.publicKeyB64u,
      expected: { subjectDid: SUBJECT, contentHash: HASH, gusTimestamp: GT },
    });
    expect(verified).toEqual({ ok: true, hybrid: true, seal: true });

    // RECHAZA: 1 segundo de shift en gt-* (fail-closed)
    const shifted = await verifyProvenancePqc({
      evidence,
      ed25519PublicKey: identity.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
      slhPublicKeyB64u: slhKey.publicKeyB64u,
      expected: { subjectDid: SUBJECT, contentHash: HASH, gusTimestamp: "gt-2031DY-09-22-M-06:19:01-SC-TCJ+0" },
    });
    expect(shifted.ok).toBe(false);
    expect((shifted as any).reason).toBe("slh_gus_timestamp_mismatch");

    // RECHAZA: 1 byte alterado en contentHash (fail-closed)
    const tamperedHash = HASH.slice(0, -2) + (HASH.endsWith("06") ? "07" : "06");
    const badHash = await verifyProvenancePqc({
      evidence,
      ed25519PublicKey: identity.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
      slhPublicKeyB64u: slhKey.publicKeyB64u,
      expected: { subjectDid: SUBJECT, contentHash: tamperedHash, gusTimestamp: GT },
    });
    expect(badHash.ok).toBe(false);
    expect((badHash as any).reason).toBe("slh_content_hash_mismatch");

    // RECHAZA: mitad ML-DSA alterada (1 byte del event_hash cubierto)
    const wrongKey = await verifyProvenancePqc({
      evidence,
      ed25519PublicKey: identity.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: (await makeHybridIdentity()).mlDsa65.publicKeyB64u,
      slhPublicKeyB64u: slhKey.publicKeyB64u,
      expected: { subjectDid: SUBJECT, contentHash: HASH, gusTimestamp: GT },
    });
    expect(wrongKey.ok).toBe(false);
    store!.db?.close?.();
  });

  it("verifyProvenancePqc verifica sellos historicos v1 en solo-lectura mientras buildProvenancePqc rechaza sealFormat v1", async () => {
    // v2.1.0 (Fase 4): buildProvenancePqc retira la emision v1 (fail-closed),
    // pero verifyProvenancePqc conserva permanentemente la verificacion de solo lectura
    // de sellos historicos portaless-gus-seal/v1 derivados con formatGusTimestampV1Utc.
    const identity = await makeHybridIdentity();
    const slhKey = await generateSlhKeyPair("slh-node-1");
    const utc = "2026-11-25T12:00:00.000Z";
    const gt = formatGusTimestampV1Utc(utc);
    expect(gt).toBe("gt-2031DY-09-14-L-12:00:00-SC-TCJ+0");
    const eventHash = `sha256:${"a".repeat(64)}`;

    await expect(
      buildProvenancePqc({
        event: { event_hash: eventHash },
        ed25519PrivateKeyJwk: identity.ed25519.privateKeyJwk,
        mlDsa65SecretKeyB64u: identity.mlDsa65.secretKeyB64u,
        sealFormat: "v1",
      })
    ).rejects.toThrow(/V1_EMISSION_RETIRED/);

    const pqc = await buildProvenancePqc({
      event: { event_hash: eventHash },
      ed25519PrivateKeyJwk: identity.ed25519.privateKeyJwk,
      mlDsa65SecretKeyB64u: identity.mlDsa65.secretKeyB64u,
    });
    const historicalSeal = await buildHistoricalSlhV1SealFixture({
      subjectDid: SUBJECT,
      contentHash: HASH,
      gusTimestamp: gt!,
      utcTimestamp: utc,
      version: 1,
      keyId: slhKey.keyId,
      secretKeyB64u: slhKey.secretKeyB64u,
    });
    expect(historicalSeal.gusTimestamp).toBe(gt);

    const verified = await verifyProvenancePqc({
      evidence: {
        eventHash,
        hybridAlg: pqc.hybridAlg,
        hybridSignature: pqc.hybridSignature,
        slhSeal: JSON.stringify(historicalSeal),
      },
      ed25519PublicKey: identity.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
      slhPublicKeyB64u: slhKey.publicKeyB64u,
      expected: { subjectDid: SUBJECT, contentHash: HASH, gusTimestamp: gt! },
    });
    expect(verified).toEqual({ ok: true, hybrid: true, seal: true });
  });

  it("los eventos legados (sin evidencia PQC) siguen verificando como hoy", async () => {
    const dbPath = tempDbPath("prov-legacy");
    const env: any = { PORTALESS_SQLITE_PATH: dbPath };
    const pubs = await createPublicationsStore(env);
    await pubs!.create({
      slug: "legacy", title: "L", description: "", body: "b", flairs: [], status: "published",
      lang: "es", pubDate: new Date().toISOString(), updatedAt: new Date().toISOString(), updatedBy: "u",
    });
    pubs!.db?.close?.();
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const spkiPub = publicKey.export({ format: "der", type: "spki" }) as Buffer;
    const nodeDid = rawEd25519ToDidKey(new Uint8Array(spkiPub.subarray(-32)));
    const store = await createProvenanceStore(env);
    await store!.upsertActor({ did: nodeDid, type: "human", displayName: "Nodo", verification: "node_key" });
    const event = await store!.appendProvenanceEvent({
      targetType: "publication",
      targetKey: "legacy",
      actorDid: nodeDid,
      actorType: "human",
      action: "publish",
      signer: {
        did: nodeDid,
        signBytes: async (payload: Uint8Array) => new Uint8Array(nodeSign(null, Buffer.from(payload), privateKey)),
      },
    });
    const evidence = await store!.getEventPqcEvidence(event.event_id);
    expect(evidence).toMatchObject({ hybridAlg: null, hybridSignature: null, slhSeal: null });
    store!.db?.close?.();
  });
});

describe("S5 — plugins: manifiesto con firma híbrida (sin romper hello-plugin E2E)", () => {
  it("verifica AMBAS mitades en el nodo; el núcleo satélite rechaza híbrido (fail-closed sin @noble)", async () => {
    const identity = await makeHybridIdentity();
    const raw = base64UrlToBytes(String(identity.ed25519.publicKeyJwk.x))!;
    const publisherDid = rawEd25519ToDidKey(raw);

    const envelope: any = {
      schema: PLUGIN_SIGNATURE_SCHEMA,
      pluginId: "test-plugin",
      version: "1.0.0",
      trustTier: "verified",
      publisherDid,
      files: { "manifest.json": "a".repeat(64), "dist/plugin-entry.js": "b".repeat(64) },
      signedAt: "2026-12-05T00:00:00.000Z",
      algorithm: PQC_HYBRID_ALG,
    };
    const canonical = buildPluginSignatureCanonical(envelope);
    // mitad Ed25519 (mismo canonico v1)
    const edKey = await crypto.subtle.importKey("jwk", identity.ed25519.privateKeyJwk, { name: "Ed25519" } as Algorithm, false, ["sign"]);
    envelope.signature = b64u(new Uint8Array(await crypto.subtle.sign("Ed25519", edKey, new TextEncoder().encode(canonical))));
    // mitad ML-DSA-65 (mismo canonico v1)
    const secret = base64UrlToBytes(identity.mlDsa65.secretKeyB64u)!;
    envelope.mlDsa65 = b64u(ml_dsa65.sign(new TextEncoder().encode(canonical), secret));
    envelope.mlDsa65PublicKey = identity.mlDsa65.publicKeyB64u;

    const manifest = {
      id: "test-plugin",
      version: "1.0.0",
      trustTier: "verified",
      publisher: { did: publisherDid },
      entry: "dist/plugin-entry.js",
    };

    // 1) El núcleo satélite zero-deps NO valida hibridos por si solo.
    const satellite = await verifyPluginTrust({ manifest, signatureEnvelope: envelope });
    expect(satellite.valid).toBe(false);
    expect(satellite.reasons).toContain("pqc_requires_node_verification");

    // 2) El endpoint del nodo verifica AMBAS mitades: valido.
    const okRes = await pluginVerifyPost({
      request: new Request("https://node.example/admin/api/plugins/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ manifest, signatureEnvelope: envelope }),
      }),
      data: { user: { username: "admin", role: "admin" } },
    } as never);
    expect(okRes.status).toBe(200);
    const okBody = await okRes.json();
    expect(okBody.ok).toBe(true);
    expect(okBody.result.reasons).toContain("verified_hybrid_pqc_signature");

    // 3) 1 byte alterado en la mitad ML-DSA-65 -> RECHAZA fail-closed.
    const bad = JSON.parse(JSON.stringify(envelope));
    const ml = base64UrlToBytes(bad.mlDsa65)!;
    ml[7] ^= 0x01;
    bad.mlDsa65 = b64u(ml);
    const badRes = await pluginVerifyPost({
      request: new Request("https://node.example/admin/api/plugins/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ manifest, signatureEnvelope: bad }),
      }),
      data: { user: { username: "admin", role: "admin" } },
    } as never);
    const badBody = await badRes.json();
    expect(badBody.ok).toBe(false);
    expect(badBody.result.reasons).toContain("pqc_ml_dsa65_invalid");

    // 4) Sobre hibrido sin mitad ML-DSA -> RECHAZA antes de tocar crypto.
    const incomplete = JSON.parse(JSON.stringify(envelope));
    delete incomplete.mlDsa65;
    const incRes = await pluginVerifyPost({
      request: new Request("https://node.example/admin/api/plugins/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ manifest, signatureEnvelope: incomplete }),
      }),
      data: { user: { username: "admin", role: "admin" } },
    } as never);
    const incBody = await incRes.json();
    expect(incBody.ok).toBe(false);
    expect(incBody.result.reasons).toContain("pqc_hybrid_signature_incomplete");

    // 5) Los manifiestos legados Ed25519-only siguen su flujo normal.
    const legacy = JSON.parse(JSON.stringify(envelope));
    delete legacy.algorithm;
    delete legacy.mlDsa65;
    delete legacy.mlDsa65PublicKey;
    const legacyRes = await pluginVerifyPost({
      request: new Request("https://node.example/admin/api/plugins/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ manifest, signatureEnvelope: legacy }),
      }),
      data: { user: { username: "admin", role: "admin" } },
    } as never);
    const legacyBody = await legacyRes.json();
    expect(legacyBody.ok).toBe(true);
    expect(legacyBody.result.reasons).not.toContain("pqc_requires_node_verification");
  });

  it("pinning: un DID con clave ML-DSA-65 pineada exige el sobre hibrido y rechaza la clave sustituida", async () => {
    const identity = await makeHybridIdentity();
    const publisherDid = rawEd25519ToDidKey(base64UrlToBytes(String(identity.ed25519.publicKeyJwk.x))!);
    const manifest = {
      id: "pinned-plugin",
      version: "1.0.0",
      trustTier: "verified",
      publisher: { did: publisherDid },
      entry: "dist/plugin-entry.js",
    };
    const baseEnvelope: any = {
      schema: PLUGIN_SIGNATURE_SCHEMA,
      pluginId: "pinned-plugin",
      version: "1.0.0",
      trustTier: "verified",
      publisherDid,
      files: { "manifest.json": "a".repeat(64), "dist/plugin-entry.js": "b".repeat(64) },
      signedAt: "2026-12-05T00:00:00.000Z",
    };
    const canonical = buildPluginSignatureCanonical(baseEnvelope);
    const edKey = await crypto.subtle.importKey(
      "jwk",
      identity.ed25519.privateKeyJwk,
      { name: "Ed25519" } as Algorithm,
      false,
      ["sign"]
    );
    const edSignature = b64u(
      new Uint8Array(await crypto.subtle.sign("Ed25519", edKey, new TextEncoder().encode(canonical)))
    );

    // Sobre hibrido valido del publicador.
    const hybrid = {
      ...baseEnvelope,
      algorithm: PQC_HYBRID_ALG,
      signature: edSignature,
      mlDsa65PublicKey: identity.mlDsa65.publicKeyB64u,
      mlDsa65: b64u(ml_dsa65.sign(new TextEncoder().encode(canonical), base64UrlToBytes(identity.mlDsa65.secretKeyB64u)!)),
    };
    const pins = (key: string) => new Map<string, string>([[publisherDid, key]]);
    const verifyWith = (env: Record<string, unknown>, signatureEnvelope: unknown) =>
      pluginVerifyPost({
        request: new Request("https://node.example/admin/api/plugins/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ manifest, signatureEnvelope }),
        }),
        data: { user: { username: "admin", role: "admin" } },
        env,
      } as never);

    // 1) Con el pin correcto, el sobre hibrido verifica.
    const okRes = await verifyWith({ __PORTALESS_PQC_KEY_PINS: pins(identity.mlDsa65.publicKeyB64u) }, hybrid);
    expect((await okRes.json()).ok).toBe(true);

    // 2) Un DID pineado no puede traer un manifest Ed25519-only.
    const legacyEnvelope = { ...baseEnvelope, signature: edSignature };
    const legacyRes = await verifyWith(
      { __PORTALESS_PQC_KEY_PINS: pins(identity.mlDsa65.publicKeyB64u) },
      legacyEnvelope
    );
    const legacyBody = await legacyRes.json();
    expect(legacyBody.ok).toBe(false);
    expect(legacyBody.result.reasons).toContain("pqc_required_for_pinned_did");

    // 3) Sustituir la mitad PQC por la clave de un atacante: la Ed25519 sigue
    //    siendo valida (el canonico v1 no cubre los campos PQC), asi que sin pin
    //    el manifiesto pasaria. El pin es lo que cierra el vector.
    const attacker = await makeHybridIdentity();
    const substituted = {
      ...hybrid,
      mlDsa65PublicKey: attacker.mlDsa65.publicKeyB64u,
      mlDsa65: b64u(
        ml_dsa65.sign(new TextEncoder().encode(canonical), base64UrlToBytes(attacker.mlDsa65.secretKeyB64u)!)
      ),
    };
    expect((await (await verifyWith({}, substituted)).json()).ok).toBe(true); // sin pin: aceptado (v0.12.1)
    const pinnedRes = await verifyWith(
      { __PORTALESS_PQC_KEY_PINS: pins(identity.mlDsa65.publicKeyB64u) },
      substituted
    );
    const pinnedBody = await pinnedRes.json();
    expect(pinnedBody.ok).toBe(false);
    expect(pinnedBody.result.reasons).toContain("pqc_pinned_key_mismatch");

    // 4) Config invalida de pins: 503 fail-closed.
    const brokenRes = await verifyWith({ PORTALESS_PQC_KEY_PINS: "{not-json" }, hybrid);
    expect(brokenRes.status).toBe(503);
    expect((await brokenRes.json()).error).toBe("pqc_key_pins_misconfigured");
  });
});

describe("S7 — Web Bot Auth: verificación híbrida en el middleware", () => {
  it("exige y verifica la mitad ML-DSA-65 sobre el mismo signature base RFC 9421", async () => {
    const identity = await makeHybridIdentity();
    const created = Math.floor(Date.now() / 1000);
    const keyRecordJwk = {
      kty: "OKP",
      crv: "Ed25519",
      x: String(identity.ed25519.publicKeyJwk.x),
      pub: identity.mlDsa65.publicKeyB64u,
      alg: PQC_HYBRID_ALG,
    };
    expect(isHybridAgentKeyJwk(keyRecordJwk)).toBe(true);
    expect(isHybridAgentKeyJwk({ kty: "OKP", crv: "Ed25519", x: "AA" })).toBe(false);
    expect(isHybridAgentKeyJwk({ kty: "AKP", alg: "ML-DSA-65", pub: "AA" })).toBe(false);

    const signatureInput = `sig1=("@method" "@authority" "@path");created=${created};keyid="did:web:agent.example";alg="ed25519+ml-dsa-65";nonce="n1"`;

    function requestWith(pqcSignatureB64u?: string) {
      const headers: Record<string, string> = { "signature-input": signatureInput };
      if (pqcSignatureB64u !== undefined) headers["signature-pqc"] = `sig1=:${b64uToB64(pqcSignatureB64u)}:`;
      return new Request("https://node.example/trust/site", { headers });
    }
    function b64uToB64(b64u: string): string {
      return b64u.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64u.length % 4)) % 4);
    }

    const parsed = parseSignatureInput(signatureInput)!;
    const base = buildSignatureBase(requestWith(undefined), parsed)!;
    const secret = base64UrlToBytes(identity.mlDsa65.secretKeyB64u)!;
    const validSig = b64u(ml_dsa65.sign(domainSeparatedMessage("apw-bot-auth", base), secret));

    // válida -> ok
    const ok = await verifyHybridBotAuth({ request: requestWith(validSig), keyRecordJwk });
    expect(ok).toEqual({ ok: true, reason: "ok" });

    // 1 byte alterado -> RECHAZA
    const tampered = base64UrlToBytes(validSig)!;
    tampered[11] ^= 0x01;
    const bad = await verifyHybridBotAuth({ request: requestWith(b64u(tampered)), keyRecordJwk });
    expect(bad).toEqual({ ok: false, reason: "hybrid_signature_invalid" });

    // header ausente -> RECHAZA (fail-closed: el directorio declaró híbrido)
    const missing = await verifyHybridBotAuth({ request: requestWith(undefined), keyRecordJwk });
    expect(missing).toEqual({ ok: false, reason: "hybrid_signature_missing" });

    // clave ML-DSA no coincidente -> RECHAZA
    const other = await makeHybridIdentity();
    const wrongKeySig = b64u(
      ml_dsa65.sign(domainSeparatedMessage("apw-bot-auth", base), base64UrlToBytes(other.mlDsa65.secretKeyB64u)!)
    );
    const wrongKey = await verifyHybridBotAuth({
      request: requestWith(wrongKeySig),
      keyRecordJwk: { ...keyRecordJwk, pub: other.mlDsa65.publicKeyB64u === keyRecordJwk.pub ? "AA" : keyRecordJwk.pub },
    });
    expect(wrongKey.ok).toBe(false);

    // JWK no híbrido -> no aplica (flujo existente)
    const notHybrid = await verifyHybridBotAuth({
      request: requestWith(validSig),
      keyRecordJwk: { kty: "OKP", crv: "Ed25519", x: "AA" },
    });
    expect(notHybrid).toEqual({ ok: false, reason: "hybrid_key_not_declared" });
  });
});

// v0.13.0 — El label de `Signature-Input` lo elige el cliente: el parser RFC
// 9421 no puede interpolarlo crudo en un RegExp (`.`/`*` son metacaracteres) ni
// aceptar un match parcial (`sig` casando con `mysig=:...:`).
describe("S8 — RFC 9421: parser de labels endurecido", () => {
  const PAYLOAD_B64 = Buffer.from("portaless-rfc9421").toString("base64");

  it("escapa los metacaracteres del label (`.` y `*` son literales)", () => {
    expect(parseSignatureHeader(`a.sig1=:${PAYLOAD_B64}:`, "a.sig1")).not.toBeNull();
    expect(parseSignatureHeader(`a*sig1=:${PAYLOAD_B64}:`, "a*sig1")).not.toBeNull();
    // Sin escape, el `.` casaria cualquier caracter y el `*` seria un cuantificador.
    expect(parseSignatureHeader(`aXs1g1=:${PAYLOAD_B64}:`, "a.sig1")).toBeNull();
    expect(parseSignatureHeader(`aXs1g1=:${PAYLOAD_B64}:`, "a*sig1")).toBeNull();
    expect(parseSignatureHeader(`sig1=:${PAYLOAD_B64}:`, "sig.")).toBeNull();
    expect(parseSignatureHeader(`sig1=:${PAYLOAD_B64}:`, "sig*")).toBeNull();
  });

  it("ancla el diccionario: `sig` no casa con `mysig=:...:`", () => {
    expect(parseSignatureHeader(`mysig=:${PAYLOAD_B64}:`, "sig")).toBeNull();
    expect(parseSignatureHeader(`xsig=:${PAYLOAD_B64}:`, "sig")).toBeNull();
    // El diccionario real sigue funcionando, en cualquier posicion.
    const header = `sig1=:${PAYLOAD_B64}:, sig2=:${PAYLOAD_B64}:`;
    expect(parseSignatureHeader(header, "sig1")).not.toBeNull();
    expect(parseSignatureHeader(header, "sig2")).not.toBeNull();
    expect(parseSignatureHeader(`sig1=:${PAYLOAD_B64}:,  sig2=:${PAYLOAD_B64}:`, "sig2")).not.toBeNull();
    // bytes decodificados intactos
    expect(Buffer.from(parseSignatureHeader(`sig=:${PAYLOAD_B64}:`, "sig")!).toString()).toBe(
      "portaless-rfc9421"
    );
  });

  it("rechaza labels vacios y cabeceras no-string", () => {
    expect(parseSignatureHeader(`sig=:${PAYLOAD_B64}:`, "")).toBeNull();
    expect(parseSignatureHeader(null, "sig")).toBeNull();
    expect(parseSignatureHeader(undefined as any, "sig")).toBeNull();
  });
});
