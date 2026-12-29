// v0.14.0 (Fase R3) — Witnessing / transparency log de sellos SLH-DSA:
// arbol de Merkle RFC 6962, prueba de inclusion, recibo firmado por el testigo,
// verificacion de extremo a extremo y rechazo SSRF del egress.
// Todas las claves se generan en runtime: el test no contiene material privado.

import { describe, expect, it } from "vitest";
import {
  WITNESS_RECEIPT_VERSION,
  buildInclusionProof,
  buildWitnessReceipt,
  computeSealHash,
  hashLeaf,
  hashNode,
  merkleRoot,
  sha256Hex,
  verifyInclusionProof,
  verifyRfc6962LeafInclusion,
  verifyWitnessReceipt,
} from "@portaless/pqc-crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { generateSlhKeyPair } from "@portaless/pqc-crypto";
import { buildHistoricalSlhV1SealFixture } from "./_helpers/legacy-v1-fixtures";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatGusTimestamp } from "../../src/lib/lineage-summary";
import {
  WITNESS_MAX_RESPONSE_BYTES,
  loadWitnessReceipts,
  submitSealToWitness,
  verifyWitnessedSlhSeal,
} from "../../functions/_shared/slh-witness.js";

const SUBJECT_DID = "did:apw:nodo.example";
const CONTENT_HASH = "b".repeat(64);
const UTC = "2026-12-05T00:00:00.000Z";
const GUS = formatGusTimestamp(UTC) as string;

// SLH-DSA keygen + firma son caros en JS puro (~8 s en frio): el par y el
// sello se generan UNA vez y se reutilizan, para no multiplicar el coste por
// test bajo cobertura y carga paralela (timeout de 15 s del repo).
let fixture: Promise<{ seal: Awaited<ReturnType<typeof buildHistoricalSlhV1SealFixture>>; publicKeyB64u: string }> | null = null;

function b64u(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

async function ed25519Key() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const publicKey = b64u(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  return {
    publicKey,
    sign: async (bytes: Uint8Array) =>
      new Uint8Array(await crypto.subtle.sign("Ed25519", pair.privateKey, bytes as unknown as BufferSource)),
  };
}

function mlDsaWitnessKey(seedByte = 77) {
  const { publicKey, secretKey } = ml_dsa65.keygen(new Uint8Array(32).fill(seedByte));
  return {
    publicKey: b64u(publicKey),
    sign: (bytes: Uint8Array) => ml_dsa65.sign(bytes, secretKey),
  };
}

async function buildSeal() {
  if (!fixture) {
    fixture = (async () => {
      const slh = await generateSlhKeyPair("slh-witness-1");
      const seal = await buildHistoricalSlhV1SealFixture({
        subjectDid: SUBJECT_DID,
        contentHash: CONTENT_HASH,
        gusTimestamp: GUS,
        utcTimestamp: UTC,
        version: 1,
        keyId: slh.keyId,
        secretKeyB64u: slh.secretKeyB64u,
      });
      return { seal, publicKeyB64u: slh.publicKeyB64u };
    })();
  }
  return fixture;
}

/** Sella `sealHash` (con prefijo de hoja RFC 6962 0x00) en un arbol de 3 hojas y devuelve su recibo firmado. */
async function buildReceiptFixture(sealHash: string, options: { hybrid?: boolean } = {}) {
  const leafHashes = [await hashLeaf("hermano-1"), await hashLeaf(sealHash), await hashLeaf("hermano-3")];
  const rootHash = await merkleRoot(leafHashes);
  const auditPath = await buildInclusionProof(leafHashes, 1);
  const witness = await ed25519Key();
  const ml = options.hybrid ? mlDsaWitnessKey() : null;
  const receipt = await buildWitnessReceipt({
    sealHash,
    gusTimestamp: GUS,
    witnessId: "witness-node-1",
    logOrigin: "https://witness.example",
    treeSize: leafHashes.length,
    leafIndex: 1,
    rootHash,
    auditPath,
    witnessedAt: "2026-12-05T00:05:00.000Z",
    signers: ml ? { ed25519: witness.sign, mlDsa65: ml.sign } : { ed25519: witness.sign },
  });
  return {
    receipt,
    witnessPublicKey: ml
      ? { ed25519: witness.publicKey, mlDsa65: ml.publicKey }
      : { ed25519: witness.publicKey },
    rootHash,
    auditPath,
    leafHashes,
  };
}

describe("witness: arbol de Merkle RFC 6962", () => {
  it("calcula raiz y pruebas de inclusion validas para cualquier tamano", async () => {
    const leaves = await Promise.all(["a", "b", "c", "d", "e"].map((leaf) => hashLeaf(leaf)));
    const root = await merkleRoot(leaves);
    expect(root).toMatch(/^[0-9a-f]{64}$/);
    for (let index = 0; index < leaves.length; index += 1) {
      const auditPath = await buildInclusionProof(leaves, index);
      await expect(
        verifyInclusionProof({
          leafHash: leaves[index] as string,
          leafIndex: index,
          treeSize: leaves.length,
          auditPath,
          rootHash: root,
        })
      ).resolves.toBe(true);
    }
  });

  it("rechaza una prueba alterada, una raiz ajena y un indice fuera de rango", async () => {
    const leaves = await Promise.all(["a", "b", "c"].map((leaf) => hashLeaf(leaf)));
    const root = await merkleRoot(leaves);
    const auditPath = await buildInclusionProof(leaves, 0);
    const tampered = [...auditPath];
    tampered[0] = await hashNode("00".repeat(32), "11".repeat(32));

    await expect(
      verifyInclusionProof({
        leafHash: leaves[0] as string,
        leafIndex: 0,
        treeSize: 3,
        auditPath: tampered,
        rootHash: root,
      })
    ).resolves.toBe(false);
    await expect(
      verifyInclusionProof({
        leafHash: leaves[0] as string,
        leafIndex: 0,
        treeSize: 3,
        auditPath,
        rootHash: await sha256Hex("otra-raiz"),
      })
    ).resolves.toBe(false);
    await expect(
      verifyInclusionProof({
        leafHash: leaves[0] as string,
        leafIndex: 7,
        treeSize: 3,
        auditPath,
        rootHash: root,
      })
    ).resolves.toBe(false);
  });
});

describe("witness: recibo firmado", { timeout: 120_000 }, () => {
  it("acepta un recibo valido de un sello real", async () => {
    const { seal } = await buildSeal();
    const sealHash = await computeSealHash(seal);
    const { receipt, witnessPublicKey } = await buildReceiptFixture(sealHash);

    expect(receipt.receiptVersion).toBe(WITNESS_RECEIPT_VERSION);
    await expect(
      verifyWitnessReceipt({ receipt, witnessPublicKey, expectedSealHash: sealHash, expectedGusTimestamp: GUS })
    ).resolves.toEqual({ valid: true, reason: "ok" });
  });

  it("rechaza un recibo alterado (audit path, leafIndex, sealHash o firma)", async () => {
    const { seal } = await buildSeal();
    const sealHash = await computeSealHash(seal);
    const { receipt, witnessPublicKey } = await buildReceiptFixture(sealHash);

    const auditTampered = { ...receipt, auditPath: [await sha256Hex("falso"), ...receipt.auditPath.slice(1)] };
    await expect(verifyWitnessReceipt({ receipt: auditTampered, witnessPublicKey })).resolves.toEqual({
      valid: false,
      reason: "inclusion_proof_failed",
    });

    await expect(
      verifyWitnessReceipt({ receipt: { ...receipt, leafIndex: 0 }, witnessPublicKey })
    ).resolves.toEqual({ valid: false, reason: "inclusion_proof_failed" });

    await expect(
      verifyWitnessReceipt({ receipt, witnessPublicKey, expectedSealHash: await sha256Hex("otro-sello") })
    ).resolves.toEqual({ valid: false, reason: "seal_hash_mismatch" });

    await expect(
      verifyWitnessReceipt({ receipt: { ...receipt, witnessSignature: `${receipt.witnessSignature}x` }, witnessPublicKey })
    ).resolves.toEqual({ valid: false, reason: "witness_signature_invalid" });

    const otherWitness = await ed25519Key();
    await expect(
      verifyWitnessReceipt({ receipt, witnessPublicKey: { ed25519: otherWitness.publicKey } })
    ).resolves.toEqual({ valid: false, reason: "witness_signature_invalid" });
  });

  it("rechaza un recibo anterior al sello que testifica", async () => {
    const { seal } = await buildSeal();
    const sealHash = await computeSealHash(seal);
    const { receipt, witnessPublicKey } = await buildReceiptFixture(sealHash);
    await expect(
      verifyWitnessReceipt({ receipt, witnessPublicKey, notBefore: "2026-12-05T00:10:00.000Z" })
    ).resolves.toEqual({ valid: false, reason: "temporal_incoherence" });
  });

  it("VERAPQC: rechaza downgrade Ed25519-only cuando hay ML-DSA-65 pineada o requirePqc", async () => {
    const { seal } = await buildSeal();
    const sealHash = await computeSealHash(seal);
    const { receipt, witnessPublicKey } = await buildReceiptFixture(sealHash, { hybrid: false });
    const ml = mlDsaWitnessKey(88);

    // Clave ML-DSA-65 pineada + recibo Ed25519-only => pqc_downgrade_rejected
    await expect(
      verifyWitnessReceipt({
        receipt,
        witnessPublicKey: { ed25519: witnessPublicKey.ed25519, mlDsa65: ml.publicKey },
      })
    ).resolves.toEqual({ valid: false, reason: "pqc_downgrade_rejected" });

    // requirePqc: true + recibo Ed25519-only => pqc_downgrade_rejected
    await expect(
      verifyWitnessReceipt({
        receipt,
        witnessPublicKey,
        requirePqc: true,
      })
    ).resolves.toEqual({ valid: false, reason: "pqc_downgrade_rejected" });

    // Recibo hibrido valido => ok
    const hybrid = await buildReceiptFixture(sealHash, { hybrid: true });
    await expect(
      verifyWitnessReceipt({
        receipt: hybrid.receipt,
        witnessPublicKey: hybrid.witnessPublicKey,
        expectedSealHash: sealHash,
        requirePqc: true,
      })
    ).resolves.toEqual({ valid: true, reason: "ok" });
  });

  it("VERAPQC: aplica separacion de dominio RFC 6962 (0x00 hoja vs 0x01 nodo interno)", async () => {
    const { seal } = await buildSeal();
    const sealHash = await computeSealHash(seal);
    // Arbol construido SIN prefijo 0x00 (inyeccion directa de sealHash crudo) => inclusion_proof_failed
    const rawLeaves = [await hashLeaf("hermano-1"), sealHash, await hashLeaf("hermano-3")];
    const badRoot = await merkleRoot(rawLeaves);
    const badPath = await buildInclusionProof(rawLeaves, 1);
    const witness = await ed25519Key();
    const unprefixedReceipt = await buildWitnessReceipt({
      sealHash,
      gusTimestamp: GUS,
      witnessId: "witness-node-1",
      logOrigin: "https://witness.example",
      treeSize: 3,
      leafIndex: 1,
      rootHash: badRoot,
      auditPath: badPath,
      witnessedAt: "2026-12-05T00:05:00.000Z",
      signers: { ed25519: witness.sign },
    });
    await expect(
      verifyWitnessReceipt({
        receipt: unprefixedReceipt,
        witnessPublicKey: { ed25519: witness.publicKey },
      })
    ).resolves.toEqual({ valid: false, reason: "inclusion_proof_failed" });

    // verifyRfc6962LeafInclusion rechaza explicitamente leafDomainByte 0x01 (nodo interno)
    const leaves = await Promise.all(["l0", "l1", "l2"].map((x) => hashLeaf(x)));
    const root = await merkleRoot(leaves);
    const path = await buildInclusionProof(leaves, 1);
    await expect(
      verifyRfc6962LeafInclusion({
        leafData: "l1",
        leafDomainByte: "00",
        leafIndex: 1,
        treeSize: 3,
        auditPath: path,
        rootHash: root,
      })
    ).resolves.toEqual({ valid: true, reason: "ok" });
    await expect(
      verifyRfc6962LeafInclusion({
        leafData: "l1",
        leafDomainByte: "01",
        leafIndex: 1,
        treeSize: 3,
        auditPath: path,
        rootHash: root,
      })
    ).resolves.toEqual({ valid: false, reason: "invalid_merkle_leaf_domain" });
  });
});

describe("witness: sello testificado de extremo a extremo", { timeout: 120_000 }, () => {
  it("acepta sello + recibo coherentes", async () => {
    const { seal, publicKeyB64u } = await buildSeal();
    const sealHash = await computeSealHash(seal);
    const { receipt, witnessPublicKey } = await buildReceiptFixture(sealHash);

    const result = await verifyWitnessedSlhSeal({
      seal,
      receipt,
      slhPublicKeyB64u: publicKeyB64u,
      witnessPublicKey,
      expected: { subjectDid: SUBJECT_DID, contentHash: CONTENT_HASH, gusTimestamp: GUS },
    });
    expect(result).toMatchObject({ ok: true, reason: "ok", sealHash, witnessId: "witness-node-1" });
  });

  it("rechaza fail-closed si se altera el sello o el recibo", async () => {
    const { seal, publicKeyB64u } = await buildSeal();
    const sealHash = await computeSealHash(seal);
    const { receipt, witnessPublicKey } = await buildReceiptFixture(sealHash);
    const expected = { subjectDid: SUBJECT_DID, contentHash: CONTENT_HASH, gusTimestamp: GUS };

    const tamperedSeal = await verifyWitnessedSlhSeal({
      seal: { ...seal, contentHash: "c".repeat(64) },
      receipt,
      slhPublicKeyB64u: publicKeyB64u,
      witnessPublicKey,
      expected,
    });
    expect(tamperedSeal.ok).toBe(false);

    const tamperedReceipt = await verifyWitnessedSlhSeal({
      seal,
      receipt: { ...receipt, rootHash: await sha256Hex("raiz-falsa") },
      slhPublicKeyB64u: publicKeyB64u,
      witnessPublicKey,
      expected,
    });
    expect(tamperedReceipt).toMatchObject({ ok: false, reason: "witness_inclusion_proof_failed" });
  });
});

describe("witness: egress anti-SSRF", { timeout: 120_000 }, () => {
  it("rechaza testigos no https o internos sin llamar a la red", async () => {
    const { seal } = await buildSeal();
    const calls: string[] = [];
    const fetchImpl = async (url: string) => {
      calls.push(url);
      return new Response("{}", { status: 200 });
    };

    const result = await submitSealToWitness({
      seal,
      persist: false,
      fetchImpl,
      witnesses: [
        { id: "w1", logOrigin: "http://witness.example" },
        { id: "w2", logOrigin: "https://localhost./" },
        { id: "w3", logOrigin: "https://169.254.169.254" },
        { id: "w4", logOrigin: "https://[::1]" },
      ],
    });

    expect(calls).toEqual([]);
    expect(result.ok).toBe(false);
    expect(result.rejected).toHaveLength(4);
    for (const rejected of result.rejected) expect(rejected.reason).toBeTruthy();
  });

  it("rechaza un submitPath que se sale del origen validado", async () => {
    const { seal } = await buildSeal();
    const calls: string[] = [];
    const result = await submitSealToWitness({
      seal,
      persist: false,
      fetchImpl: async (url: string) => {
        calls.push(url);
        return new Response("{}", { status: 200 });
      },
      witnesses: [{ id: "w1", logOrigin: "https://witness.example", submitPath: "https://evil.example/submit" }],
    });
    expect(calls).toEqual([]);
    expect(result.rejected).toEqual([{ witnessId: "w1", reason: "submit_path_cross_origin" }]);
  });

  it("rechaza respuestas enormes y errores HTTP", async () => {
    const { seal } = await buildSeal();
    const big = await submitSealToWitness({
      seal,
      persist: false,
      fetchImpl: async () => new Response("x".repeat(WITNESS_MAX_RESPONSE_BYTES + 1), { status: 200 }),
      witnesses: [{ id: "w1", logOrigin: "https://witness.example" }],
    });
    expect(big.rejected).toEqual([{ witnessId: "w1", reason: "response_too_large" }]);

    const redirect = await submitSealToWitness({
      seal,
      persist: false,
      fetchImpl: async () => new Response("", { status: 307 }),
      witnesses: [{ id: "w1", logOrigin: "https://witness.example" }],
    });
    expect(redirect.rejected).toEqual([{ witnessId: "w1", reason: "witness_http_307" }]);
  });
});

describe("witness: persistencia del recibo en SQLite", { timeout: 120_000 }, () => {
  it("persiste un recibo verificado y lo devuelve por sealHash", async () => {
    const dir = mkdtempSync(join(tmpdir(), "witness-"));
    const env = { PORTALESS_SQLITE_PATH: join(dir, "witness.db") };
    try {
      const { seal } = await buildSeal();
      const sealHash = await computeSealHash(seal);
      const { receipt, witnessPublicKey } = await buildReceiptFixture(sealHash);

      const result = await submitSealToWitness({
        seal,
        env,
        fetchImpl: async () => new Response(JSON.stringify(receipt), { status: 200 }),
        witnesses: [{ id: "witness-node-1", logOrigin: "https://witness.example", ed25519: witnessPublicKey.ed25519 }],
      });
      expect(result.ok).toBe(true);
      expect(result.accepted).toHaveLength(1);

      const stored = await loadWitnessReceipts(env, sealHash);
      expect(stored).toHaveLength(1);
      expect(stored?.[0]).toMatchObject({
        sealHash,
        witnessId: "witness-node-1",
        logOrigin: "https://witness.example",
        treeSize: 3,
        leafIndex: 1,
        rootHash: receipt.rootHash,
      });
      expect(stored?.[0]?.auditPath).toEqual(receipt.auditPath);

      // El recibo persistido sigue verificando contra la clave pineada.
      await expect(
        verifyWitnessReceipt({
          receipt: stored?.[0] as never,
          witnessPublicKey,
          expectedSealHash: sealHash,
        })
      ).resolves.toEqual({ valid: true, reason: "ok" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("no persiste un recibo cuya firma no valida", async () => {
    const dir = mkdtempSync(join(tmpdir(), "witness-"));
    const env = { PORTALESS_SQLITE_PATH: join(dir, "witness.db") };
    try {
      const { seal } = await buildSeal();
      const sealHash = await computeSealHash(seal);
      const { receipt } = await buildReceiptFixture(sealHash);
      const otherWitness = await ed25519Key();

      const result = await submitSealToWitness({
        seal,
        env,
        fetchImpl: async () => new Response(JSON.stringify(receipt), { status: 200 }),
        witnesses: [{ id: "witness-node-1", logOrigin: "https://witness.example", ed25519: otherWitness.publicKey }],
      });
      expect(result.ok).toBe(false);
      expect(result.rejected).toEqual([{ witnessId: "witness-node-1", reason: "witness_signature_invalid" }]);
      await expect(loadWitnessReceipts(env, sealHash)).resolves.toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
