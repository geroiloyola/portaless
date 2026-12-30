import { describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToBase64Url, verifyMlDsa65 } from "@portaless/pqc-crypto";
import {
  APPLINS_HYBRID_ALG,
  APPLINS_INDEX_SCHEMA,
  PLUGIN_SIGNATURE_SCHEMA,
  PLUGIN_SIGNATURE_V2_SCHEMA,
  buildApplinsIndexCanonical,
  buildPluginSignatureCanonical,
  buildPluginSignatureV2Canonical,
  computePublisherFingerprint,
  verifyApplinsIndex,
  verifyPluginSignature,
} from "../../src/lib/plugin-trust";
import { onRequestPost as verifyEndpointPost } from "../../functions/admin/api/plugins/verify.js";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58Encode(bytes: Uint8Array): string {
  let num = 0n;
  for (const b of bytes) num = (num << 8n) + BigInt(b);
  let out = "";
  while (num > 0n) {
    out = BASE58_ALPHABET[Number(num % 58n)] + out;
    num /= 58n;
  }
  for (const b of bytes) {
    if (b === 0) out = "1" + out;
    else break;
  }
  return out || "1";
}

function ed25519PubKeyToDidKey(rawPub: Uint8Array): string {
  const prefixed = new Uint8Array(2 + rawPub.length);
  prefixed[0] = 0xed;
  prefixed[1] = 0x01;
  prefixed.set(rawPub, 2);
  return `did:key:z${base58Encode(prefixed)}`;
}

async function generateHybridPublisher() {
  const edPair = (await webcrypto.subtle.generateKey(
    { name: "Ed25519" },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;
  const edRawPub = new Uint8Array(await webcrypto.subtle.exportKey("raw", edPair.publicKey));
  const publisherDid = ed25519PubKeyToDidKey(edRawPub);
  const ed25519PublicKey = bytesToBase64Url(edRawPub);

  const mlKeys = ml_dsa65.keygen();
  const mlDsa65PublicKey = bytesToBase64Url(mlKeys.publicKey);

  return {
    publisherDid,
    edPair,
    ed25519PublicKey,
    mlKeys,
    mlDsa65PublicKey,
    kid: `${publisherDid}#hybrid-1`,
  };
}

async function signV2Envelope(
  pub: Awaited<ReturnType<typeof generateHybridPublisher>>,
  overrides: Record<string, unknown> = {}
) {
  const unsigned: Record<string, unknown> = {
    schema: PLUGIN_SIGNATURE_V2_SCHEMA,
    alg: APPLINS_HYBRID_ALG,
    kid: pub.kid,
    publisherDid: pub.publisherDid,
    ed25519PublicKey: pub.ed25519PublicKey,
    mlDsa65PublicKey: pub.mlDsa65PublicKey,
    plugin: {
      id: "community-analytics",
      version: "1.0.0",
      coreMinVersion: "1.3.0",
      capabilities: ["content:read", "storage:kv"],
    },
    files: [
      {
        path: "dist/plugin-entry.js",
        sha256: "a".repeat(64),
      },
    ],
    signedAt: "2026-12-07T00:00:00Z",
    ...overrides,
  };

  const canonical = buildPluginSignatureV2Canonical(unsigned);
  const payloadBytes = new TextEncoder().encode(canonical);
  const edSig = new Uint8Array(
    await webcrypto.subtle.sign({ name: "Ed25519" }, pub.edPair.privateKey, payloadBytes)
  );
  const mlSig = ml_dsa65.sign(payloadBytes, pub.mlKeys.secretKey);

  return {
    ...unsigned,
    signatures: {
      ed25519: bytesToBase64Url(edSig),
      mlDsa65: bytesToBase64Url(mlSig),
    },
  };
}

async function signApplinsIndex(
  pub: Awaited<ReturnType<typeof generateHybridPublisher>>,
  applins: Array<Record<string, unknown>>,
  overrides: Record<string, unknown> = {}
) {
  const unsigned: Record<string, unknown> = {
    schema: APPLINS_INDEX_SCHEMA,
    alg: APPLINS_HYBRID_ALG,
    kid: pub.kid,
    repoId: "community-applins",
    name: "Community Applins",
    publisherDid: pub.publisherDid,
    ed25519PublicKey: pub.ed25519PublicKey,
    mlDsa65PublicKey: pub.mlDsa65PublicKey,
    updatedAt: "2026-12-07T00:00:00Z",
    applins,
    ...overrides,
  };

  const canonical = buildApplinsIndexCanonical(unsigned);
  const payloadBytes = new TextEncoder().encode(canonical);
  const edSig = new Uint8Array(
    await webcrypto.subtle.sign({ name: "Ed25519" }, pub.edPair.privateKey, payloadBytes)
  );
  const mlSig = ml_dsa65.sign(payloadBytes, pub.mlKeys.secretKey);

  return {
    ...unsigned,
    signatures: {
      ed25519: bytesToBase64Url(edSig),
      mlDsa65: bytesToBase64Url(mlSig),
    },
  };
}

describe("portaless-plugin-signature/v2 & portaless-applins-index/v1", () => {
  it("verifies a valid v2 hybrid Ed25519 + ML-DSA-65 envelope", async () => {
    const pub = await generateHybridPublisher();
    const env = await signV2Envelope(pub);

    const result = await verifyPluginSignature(env, {
      verifyMlDsa65,
      requirePqc: true,
    });

    expect(result.ok).toBe(true);
    expect(result.schema).toBe(PLUGIN_SIGNATURE_V2_SCHEMA);
    expect(result.trustTier).toBe("verified_v2_hybrid");
    expect(result.pluginId).toBe("community-analytics");
    expect(result.version).toBe("1.0.0");
    expect(result.reason).toBe("ok");
  });

  it("rejects tampering with alg after signing", async () => {
    const pub = await generateHybridPublisher();
    const env = await signV2Envelope(pub);
    const tampered = { ...env, alg: "ed25519+ml-dsa-87" };

    const result = await verifyPluginSignature(tampered, { verifyMlDsa65 });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("unsupported_alg");
  });

  it("rejects tampering with kid after signing", async () => {
    const pub = await generateHybridPublisher();
    const env = await signV2Envelope(pub);
    const tampered = { ...env, kid: `${pub.publisherDid}#rotated-99` };

    const result = await verifyPluginSignature(tampered, { verifyMlDsa65 });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/signature_invalid|invalid/);
  });

  it("rejects a substituted mlDsa65PublicKey even if Ed25519 key is unchanged", async () => {
    const pub = await generateHybridPublisher();
    const attacker = await generateHybridPublisher();
    const env = await signV2Envelope(pub);
    const tampered = { ...env, mlDsa65PublicKey: attacker.mlDsa65PublicKey };

    const result = await verifyPluginSignature(tampered, { verifyMlDsa65 });
    expect(result.ok).toBe(false);
    expect(result.reason).toBeTruthy();
  });

  it("rejects downgrade to ed25519-only in v2 when requirePqc is enabled (default)", async () => {
    const pub = await generateHybridPublisher();
    const env = await signV2Envelope(pub, { alg: "ed25519" });

    const result = await verifyPluginSignature(env, { verifyMlDsa65 });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("pqc_downgrade_rejected");
  });

  it("fails closed with pqc_unavailable when verifyMlDsa65 is not provided", async () => {
    const pub = await generateHybridPublisher();
    const env = await signV2Envelope(pub);

    const result = await verifyPluginSignature(env);
    expect(result.ok).toBe(false);
    expect(result.trustTier).toBe("untrusted");
    expect(result.reason).toBe("pqc_unavailable");
  });

  it("verifies a legacy v1 Ed25519 envelope as legacy_v1 when requirePqc is false", async () => {
    const pub = await generateHybridPublisher();
    const v1Base = {
      schema: PLUGIN_SIGNATURE_SCHEMA,
      pluginId: "legacy-forms",
      version: "0.9.0",
      publisherDid: pub.publisherDid,
      files: { "dist/plugin-entry.js": "b".repeat(64) },
      signedAt: "2026-12-07T00:00:00Z",
    };
    const canonical = buildPluginSignatureCanonical(v1Base);
    const sig = new Uint8Array(
      await webcrypto.subtle.sign(
        { name: "Ed25519" },
        pub.edPair.privateKey,
        new TextEncoder().encode(canonical)
      )
    );
    const v1Env = { ...v1Base, signature: bytesToBase64Url(sig) };

    const legacyResult = await verifyPluginSignature(v1Env, { requirePqc: false });
    expect(legacyResult.ok).toBe(true);
    expect(legacyResult.trustTier).toBe("legacy_v1");

    const strictResult = await verifyPluginSignature(v1Env, { requirePqc: true });
    expect(strictResult.ok).toBe(false);
    expect(strictResult.reason).toBe("pqc_downgrade_rejected");
  });

  it("verifies a valid signed portaless-applins-index/v1 with hybrid Applins and TOFU fingerprint", async () => {
    const pub = await generateHybridPublisher();
    const applinSig = await signV2Envelope(pub);
    const index = await signApplinsIndex(pub, [
      {
        id: "community-analytics",
        name: "Community Analytics",
        version: "1.0.0",
        category: "tools",
        summary: "Zero-egress analytics Applin",
        capabilities: ["content:read", "storage:kv"],
        egress: "none",
        signature: applinSig,
      },
    ]);

    const expectedFingerprint = await computePublisherFingerprint({
      publisherDid: pub.publisherDid,
      ed25519PublicKey: pub.ed25519PublicKey,
      mlDsa65PublicKey: pub.mlDsa65PublicKey,
    });

    const ok = await verifyApplinsIndex(index, {
      verifyMlDsa65,
      expectedPublisherDid: pub.publisherDid,
      expectedFingerprint,
    });
    expect(ok.ok).toBe(true);
    expect(ok.fingerprint).toBe(expectedFingerprint);
    expect(ok.entries).toHaveLength(1);
    expect(ok.entries[0].ok).toBe(true);

    // Tampered index fails
    const tamperedIndex = { ...index, name: "Hijacked Repo" };
    const tamperedRes = await verifyApplinsIndex(tamperedIndex, { verifyMlDsa65 });
    expect(tamperedRes.ok).toBe(false);

    // TOFU fingerprint mismatch fails
    const tofuMismatch = await verifyApplinsIndex(index, {
      verifyMlDsa65,
      expectedFingerprint: "0".repeat(64),
    });
    expect(tofuMismatch.ok).toBe(false);
    expect(tofuMismatch.reason).toBe("fingerprint_mismatch");

    // Non-hybrid index rejected
    const nonHybrid = { ...index, alg: "ed25519" };
    const nonHybridRes = await verifyApplinsIndex(nonHybrid, { verifyMlDsa65 });
    expect(nonHybridRes.ok).toBe(false);
    expect(nonHybridRes.reason).toBe("index_requires_hybrid_pqc");
  });
});

// ---------------------------------------------------------------------------
// SEC-07a (v1.3.1): el requisito PQC no es negociable por el cliente.
// POST /admin/api/plugins/verify fuerza requirePqc: true para sobres v2 y
// rechaza índices Applins degradados aunque el body mande { requirePqc: false }.
// ---------------------------------------------------------------------------

async function signV2Ed25519OnlyEnvelope(
  pub: Awaited<ReturnType<typeof generateHybridPublisher>>
) {
  const unsigned: Record<string, unknown> = {
    schema: PLUGIN_SIGNATURE_V2_SCHEMA,
    alg: "ed25519",
    kid: `${pub.publisherDid}#ed-1`,
    publisherDid: pub.publisherDid,
    ed25519PublicKey: pub.ed25519PublicKey,
    plugin: {
      id: "downgraded-plugin",
      version: "1.0.0",
      coreMinVersion: "1.3.0",
      capabilities: ["content:read"],
    },
    files: [{ path: "dist/plugin-entry.js", sha256: "b".repeat(64) }],
    signedAt: "2026-12-07T00:00:00Z",
  };
  const canonical = buildPluginSignatureV2Canonical(unsigned);
  const payloadBytes = new TextEncoder().encode(canonical);
  const edSig = new Uint8Array(
    await webcrypto.subtle.sign({ name: "Ed25519" }, pub.edPair.privateKey, payloadBytes)
  );
  return { ...unsigned, signatures: { ed25519: bytesToBase64Url(edSig) } };
}

function verifyEndpointRequest(body: unknown) {
  return verifyEndpointPost({
    request: new Request("https://node.example/admin/api/plugins/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    data: { user: { username: "admin", role: "admin" } },
  } as never);
}

describe("SEC-07a: requirePqc no negociable en POST /admin/api/plugins/verify", () => {
  it("rechaza un sobre v2 ed25519-only válidamente firmado aunque el body mande requirePqc:false", async () => {
    const pub = await generateHybridPublisher();
    const env = await signV2Ed25519OnlyEnvelope(pub);

    // Vector que SEC-07a cierra: a nivel de librería el downgrade explícito
    // (requirePqc:false) aceptaría el sobre degradado como legacy_v1...
    const libDowngrade = await verifyPluginSignature(env, { requirePqc: false });
    expect(libDowngrade.ok).toBe(true);
    expect(libDowngrade.trustTier).toBe("legacy_v1");

    // ...pero el endpoint lo fuerza a true y lo rechaza fail-closed.
    const res = await verifyEndpointRequest({ signatureEnvelope: env, requirePqc: false });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.result.valid).toBe(false);
    expect(body.result.reasons).toContain("pqc_downgrade_rejected");
  });

  it("rechaza un índice Applins ed25519-only aunque el body mande requirePqc:false", async () => {
    const pub = await generateHybridPublisher();
    const indexDoc = {
      schema: APPLINS_INDEX_SCHEMA,
      alg: "ed25519",
      kid: pub.kid,
      repoId: "downgraded-repo",
      name: "Downgraded Repo",
      publisherDid: pub.publisherDid,
      ed25519PublicKey: pub.ed25519PublicKey,
      updatedAt: "2026-12-07T00:00:00Z",
      applins: [],
      signatures: { ed25519: "a".repeat(64) },
    };
    const res = await verifyEndpointRequest({ index: indexDoc, requirePqc: false });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.index.reason).toBe("index_requires_hybrid_pqc");
  });
});

// ---------------------------------------------------------------------------
// M-11 (Ola 4 PR-1): la verificación v2 strict está delegada en
// @portaless/plugin-sdk/isomorphic. Vector que cierra la delegación: un sobre
// que DECLARA un did:key legítimo pero aporta la ed25519PublicKey de un
// atacante debe rechazarse con key_did_mismatch INCLUSO cuando el caller
// inyecta un customVerifier que aceptaría la firma (el SDK valida el binding
// DID<->clave ANTES de invocar cualquier hook).
// ---------------------------------------------------------------------------
describe("M-11: key_did_mismatch fail-closed incluso con customVerifier (delegación SDK isomorphic)", () => {
  it("rechaza un sobre que declara un DID legítimo pero aporta la clave Ed25519 de un atacante", async () => {
    const publisher = await generateHybridPublisher();
    const attacker = await generateHybridPublisher();

    // Firmado por el atacante sobre un canónico que DECLARA el DID del
    // publisher legítimo pero aporta la ed25519PublicKey del atacante.
    const env = await signV2Envelope(attacker, {
      publisherDid: publisher.publisherDid,
      kid: `${publisher.publisherDid}#hybrid-1`,
    });
    expect(env.publisherDid).toBe(publisher.publisherDid);
    expect(env.ed25519PublicKey).toBe(attacker.ed25519PublicKey);

    let customVerifierCalls = 0;
    const result = await verifyPluginSignature(env, {
      verifyMlDsa65,
      // CustomVerifier permisivo: aceptaría cualquier firma. Aun así el
      // binding DID<->clave debe rechazarse antes de invocarlo.
      verifyEd25519: async () => {
        customVerifierCalls += 1;
        return true;
      },
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe("key_did_mismatch");
    expect(result.trustTier).toBe("untrusted");
    expect(customVerifierCalls).toBe(0);
  });

  it("acepta el sobre legítimo del publisher con el mismo customVerifier permisivo", async () => {
    const publisher = await generateHybridPublisher();
    const env = await signV2Envelope(publisher);

    const result = await verifyPluginSignature(env, {
      verifyMlDsa65,
      verifyEd25519: async () => true,
    });
    expect(result.ok).toBe(true);
    expect(result.reason).toBe("ok");
    expect(result.trustTier).toBe("verified_v2_hybrid");
  });
});

// ---------------------------------------------------------------------------
// v2.3.8: effectiveTier del endpoint con firma v2 REAL de un tercero (DID
// aleatorio fuera de las raíces oficiales) debe quedar en "verified", no
// promocionarse a "official". El caso oficial se cubre en
// plugin-verify-tier.test.ts (no hay clave privada de DID-C en el repo).
// ---------------------------------------------------------------------------
describe("v2.3.8: effectiveTier verified para firmas v2 reales de terceros", () => {
  it("un sobre v2 híbrida válida de un DID aleatorio verifica ok con effectiveTier verified", async () => {
    const publisher = await generateHybridPublisher();
    const env = await signV2Envelope(publisher);

    const res = await verifyEndpointRequest({ signatureEnvelope: env });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.result.valid).toBe(true);
    expect(body.result.publisherDid).toBe(publisher.publisherDid);
    expect(body.result.effectiveTier).toBe("verified");
  });
});
