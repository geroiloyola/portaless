import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  canonicalJson,
  getTrustBadgeMeta,
  OFFICIAL_PLUGIN_SIGNING_DIDS,
  verifyPluginTrust,
} from "../../src/lib/plugin-trust";
import { validateManifest } from "../../packages/plugin-sandbox/src/manifest/manifest-schema";
import { onRequestGet, onRequestPost } from "../../functions/admin/api/plugins/verify.js";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58Encode(bytes: Uint8Array): string {
  let num = 0n;
  for (const b of bytes) num = (num << 8n) | BigInt(b);
  let out = "";
  while (num > 0n) {
    const rem = Number(num % 58n);
    num = num / 58n;
    out = BASE58_ALPHABET[rem] + out;
  }
  for (const b of bytes) {
    if (b === 0) out = "1" + out;
    else break;
  }
  return out;
}

function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  const buf = bytes instanceof Uint8Array ? Buffer.from(bytes) : Buffer.from(new Uint8Array(bytes));
  return buf.toString("base64url");
}

async function sha256Hex(content: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function createEd25519Signer() {
  const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const multicodec = new Uint8Array(2 + rawPub.length);
  multicodec[0] = 0xed;
  multicodec[1] = 0x01;
  multicodec.set(rawPub, 2);
  const did = `did:key:z${base58Encode(multicodec)}`;

  return {
    did,
    async signEnvelope(manifest: Record<string, unknown>, files: Record<string, string>) {
      const fileHashes: Record<string, string> = {};
      for (const [k, v] of Object.entries(files)) {
        fileHashes[k] = await sha256Hex(v);
      }
      const payload = {
        schema: "portaless-plugin-signature/v1",
        pluginId: manifest.name as string,
        version: manifest.version as string,
        trustTier: manifest.trustTier as string | undefined,
        publisherDid: did,
        files: fileHashes,
        signedAt: "2026-11-29T01:00:00.000Z",
      };
      const canonical = canonicalJson(payload);
      const sig = await crypto.subtle.sign(
        "Ed25519",
        keyPair.privateKey,
        new TextEncoder().encode(canonical)
      );
      return {
        ...payload,
        algorithm: "Ed25519",
        signature: toBase64Url(sig),
      };
    },
  };
}

describe("Plugin Signature Verification & Trust Badges", () => {
  it("1. verifies valid Ed25519 + SHA-256 envelopes for official, certified, and verified tiers", async () => {
    const officialSigner = await createEd25519Signer();
    const certifiedSigner = await createEd25519Signer();
    const indieSigner = await createEd25519Signer();

    // Official
    const officialManifest = {
      name: "demo-official",
      version: "1.0.0",
      entry: "dist/plugin-entry.js",
      trustTier: "official",
      publisher: { name: "Portaless", did: officialSigner.did },
    };
    const officialFiles = {
      "manifest.json": JSON.stringify(officialManifest),
      "dist/plugin-entry.js": "export default { run() { return 'ok'; } };",
    };
    const officialEnv = await officialSigner.signEnvelope(officialManifest, officialFiles);
    const officialRes = await verifyPluginTrust({
      manifest: officialManifest,
      signatureEnvelope: officialEnv,
      fileContents: officialFiles,
      officialDids: [officialSigner.did],
    });
    expect(officialRes.valid).toBe(true);
    expect(officialRes.effectiveTier).toBe("official");
    expect(getTrustBadgeMeta(officialRes.effectiveTier).label).toBe("Oficial");

    // Certified
    const certManifest = {
      name: "demo-certified",
      version: "1.0.0",
      entry: "dist/plugin-entry.js",
      trustTier: "certified",
      publisher: { name: "Partner", did: certifiedSigner.did },
    };
    const certFiles = {
      "manifest.json": JSON.stringify(certManifest),
      "dist/plugin-entry.js": "export default {};",
    };
    const certEnv = await certifiedSigner.signEnvelope(certManifest, certFiles);
    const certRes = await verifyPluginTrust({
      manifest: certManifest,
      signatureEnvelope: certEnv,
      fileContents: certFiles,
      certifiedDids: [certifiedSigner.did],
    });
    expect(certRes.valid).toBe(true);
    expect(certRes.effectiveTier).toBe("certified");
    expect(getTrustBadgeMeta(certRes.effectiveTier).label).toBe("Certificado");

    // Verified (arbitrary DID, non-privileged tier)
    const indieManifest = {
      name: "demo-indie",
      version: "1.0.0",
      entry: "dist/plugin-entry.js",
      trustTier: "verified",
      publisher: { name: "Indie", did: indieSigner.did },
    };
    const indieFiles = {
      "manifest.json": JSON.stringify(indieManifest),
      "dist/plugin-entry.js": "export default {};",
    };
    const indieEnv = await indieSigner.signEnvelope(indieManifest, indieFiles);
    const indieRes = await verifyPluginTrust({
      manifest: indieManifest,
      signatureEnvelope: indieEnv,
      fileContents: indieFiles,
    });
    expect(indieRes.valid).toBe(true);
    expect(indieRes.effectiveTier).toBe("verified");
    expect(getTrustBadgeMeta(indieRes.effectiveTier).label).toBe("Verificado");

    // Gate (f): self-contained in-memory v2 official plugin fixture using @portaless/plugin-sdk/isomorphic
    // (zero local machine paths, zero fs.existsSync skips).
    const {
      APPLINS_HYBRID_ALG,
      PLUGIN_SIGNATURE_V2_SCHEMA,
      buildPluginSignatureV2Canonical,
      verifyPluginSignatureV2,
    } = await import("@portaless/plugin-sdk/isomorphic");
    const { ml_dsa65 } = await import("@noble/post-quantum/ml-dsa.js");
    const formsEdKp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const formsEdRawPub = new Uint8Array(await crypto.subtle.exportKey("raw", formsEdKp.publicKey));
    const formsMulticodec = new Uint8Array(2 + formsEdRawPub.length);
    formsMulticodec[0] = 0xed;
    formsMulticodec[1] = 0x01;
    formsMulticodec.set(formsEdRawPub, 2);
    const formsDid = `did:key:z${base58Encode(formsMulticodec)}`;
    const formsMl = ml_dsa65.keygen(new Uint8Array(32).fill(91));
    const formsManifest = {
      name: "portaless-plugin-forms",
      version: "0.2.0",
      entry: "dist/plugin-entry.js",
      trustTier: "official",
      publisher: { name: "Portaless Official", did: formsDid },
    };
    const formsFiles = {
      "manifest.json": JSON.stringify(formsManifest),
      "dist/plugin-entry.js": "export default { id: 'portaless-plugin-forms' };",
    };
    const formsFileEntries = await Promise.all(
      Object.entries(formsFiles).map(async ([filePath, content]) => ({
        path: filePath,
        sha256: await sha256Hex(content),
      }))
    );
    const formsUnsigned = {
      schema: PLUGIN_SIGNATURE_V2_SCHEMA,
      alg: APPLINS_HYBRID_ALG,
      kid: `${formsDid}#hybrid-1`,
      publisherDid: formsDid,
      ed25519PublicKey: toBase64Url(formsEdRawPub),
      mlDsa65PublicKey: toBase64Url(formsMl.publicKey),
      plugin: {
        id: formsManifest.name,
        version: formsManifest.version,
        coreMinVersion: "2.3.0",
        capabilities: ["storage:read", "storage:write"],
      },
      files: formsFileEntries,
      signedAt: "2026-12-29T00:00:00Z",
    };
    const formsCanonicalBytes = new TextEncoder().encode(buildPluginSignatureV2Canonical(formsUnsigned as any));
    const formsEdSig = new Uint8Array(await crypto.subtle.sign("Ed25519", formsEdKp.privateKey, formsCanonicalBytes));
    const formsMlSig = ml_dsa65.sign(formsCanonicalBytes, formsMl.secretKey);
    const formsV2Env = {
      ...formsUnsigned,
      signatures: {
        ed25519: toBase64Url(formsEdSig),
        mlDsa65: toBase64Url(formsMlSig),
      },
    };
    const { verifyPluginSignature } = await import("../../src/lib/plugin-trust");
    const sdkVerify = await verifyPluginSignatureV2(formsV2Env as any, {
      verifyMlDsa65: (msg: Uint8Array, sig: Uint8Array, pub: Uint8Array) => ml_dsa65.verify(sig, msg, pub),
    });
    expect(sdkVerify.ok).toBe(true);
    const formsRes = await verifyPluginSignature(formsV2Env as any, {
      requirePqc: true,
      verifyMlDsa65: (msg: Uint8Array, sig: string, pub: string) =>
        ml_dsa65.verify(Buffer.from(sig, "base64url"), msg, Buffer.from(pub, "base64url")),
    });
    expect(formsRes.ok).toBe(true);
    expect(formsRes.pluginId).toBe("portaless-plugin-forms");
    expect(formsRes.trustTier).toBe("verified_v2_hybrid");
  });

  it("2. fails closed on tier spoofing and 1-byte file/manifest tampering", async () => {
    expect(OFFICIAL_PLUGIN_SIGNING_DIDS).toContain(
      "did:key:z6MkrYPryAQgcdExSwCquabDzHjfKunpeLpZT9rgjD8Uo8WC" // gitleaks:allow
    );

    // Unsigned claiming official -> invalid
    const unsignedSpoof = await verifyPluginTrust({
      manifest: {
        name: "evil-plugin",
        version: "0.1.0",
        entry: "dist/plugin-entry.js",
        trustTier: "official",
      },
    });
    expect(unsignedSpoof.valid).toBe(false);
    expect(unsignedSpoof.effectiveTier).toBe("invalid");
    expect(unsignedSpoof.reasons).toContain("unsigned_privileged_tier");

    // Signed by arbitrary DID claiming official -> invalid
    const attacker = await createEd25519Signer();
    const attackerManifest = {
      name: "evil-signed",
      version: "0.1.0",
      entry: "dist/plugin-entry.js",
      trustTier: "official",
      publisher: { did: attacker.did },
    };
    const attackerFiles = {
      "manifest.json": JSON.stringify(attackerManifest),
      "dist/plugin-entry.js": "export default {};",
    };
    const attackerEnv = await attacker.signEnvelope(attackerManifest, attackerFiles);
    const spoofedOfficial = await verifyPluginTrust({
      manifest: attackerManifest,
      signatureEnvelope: attackerEnv,
      fileContents: attackerFiles,
    });
    expect(spoofedOfficial.valid).toBe(false);
    expect(spoofedOfficial.effectiveTier).toBe("invalid");
    expect(spoofedOfficial.reasons).toContain("unauthorized_official_tier");

    // Signed by arbitrary DID claiming certified -> invalid
    const certSpoofManifest = { ...attackerManifest, trustTier: "certified" };
    const certSpoofFiles = { ...attackerFiles, "manifest.json": JSON.stringify(certSpoofManifest) };
    const certSpoofEnv = await attacker.signEnvelope(certSpoofManifest, certSpoofFiles);
    const spoofedCertified = await verifyPluginTrust({
      manifest: certSpoofManifest,
      signatureEnvelope: certSpoofEnv,
      fileContents: certSpoofFiles,
    });
    expect(spoofedCertified.valid).toBe(false);
    expect(spoofedCertified.effectiveTier).toBe("invalid");
    expect(spoofedCertified.reasons).toContain("unauthorized_certified_tier");

    // 1-byte tampering in fileContents -> invalid
    const legitimate = await createEd25519Signer();
    const legManifest = {
      name: "tamper-test",
      version: "1.0.0",
      entry: "dist/plugin-entry.js",
      trustTier: "verified",
      publisher: { did: legitimate.did },
    };
    const legFiles = {
      "manifest.json": JSON.stringify(legManifest),
      "dist/plugin-entry.js": "export const x = 1;",
    };
    const legEnv = await legitimate.signEnvelope(legManifest, legFiles);
    const tamperedFileRes = await verifyPluginTrust({
      manifest: legManifest,
      signatureEnvelope: legEnv,
      fileContents: {
        ...legFiles,
        "dist/plugin-entry.js": "export const x = 2;",
      },
    });
    expect(tamperedFileRes.valid).toBe(false);
    expect(tamperedFileRes.effectiveTier).toBe("invalid");
    expect(tamperedFileRes.reasons[0]).toContain("hash_mismatch:");

    // 1-byte tampering in signed envelope metadata -> invalid Ed25519 signature
    const tamperedSigRes = await verifyPluginTrust({
      manifest: legManifest,
      signatureEnvelope: {
        ...legEnv,
        signedAt: "2026-11-29T01:00:00.001Z",
      },
    });
    expect(tamperedSigRes.valid).toBe(false);
    expect(tamperedSigRes.effectiveTier).toBe("invalid");
    expect(tamperedSigRes.reasons).toContain("invalid_ed25519_signature");
  });

  it("3. treats unsigned non-privileged plugin as community", async () => {
    const res = await verifyPluginTrust({
      manifest: {
        name: "community-widget",
        version: "0.2.0",
        entry: "dist/plugin-entry.js",
      },
    });
    expect(res.valid).toBe(true);
    expect(res.effectiveTier).toBe("community");
    expect(getTrustBadgeMeta(res.effectiveTier).label).toBe("Comunidad");
  });

  it("4. enforces strict RBAC on GET/POST /admin/api/plugins/verify", async () => {
    const makePostReq = () =>
      new Request("https://node.example/admin/api/plugins/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          manifest: { name: "pkg", version: "1.0.0", entry: "dist/plugin-entry.js" },
        }),
      });

    // Unauthenticated -> 401
    expect((await onRequestGet({ data: {} })).status).toBe(401);
    expect((await onRequestPost({ request: makePostReq(), data: {} })).status).toBe(401);

    // viewer & author -> 403
    for (const role of ["viewer", "author"]) {
      expect((await onRequestGet({ data: { user: { role } } })).status).toBe(403);
      expect((await onRequestPost({ request: makePostReq(), data: { user: { role } } })).status).toBe(403);
    }

    // editor -> GET 200, POST 403
    const editorGet = await onRequestGet({ data: { user: { role: "editor" } } });
    expect(editorGet.status).toBe(200);
    const editorBody = await editorGet.json();
    expect(editorBody.canVerifyExternal).toBe(false);
    expect((await onRequestPost({ request: makePostReq(), data: { user: { role: "editor" } } })).status).toBe(403);

    // admin -> GET 200, POST 200
    const adminGet = await onRequestGet({ data: { user: { role: "admin" } } });
    expect(adminGet.status).toBe(200);
    const adminBody = await adminGet.json();
    expect(adminBody.canVerifyExternal).toBe(true);

    const adminPost = await onRequestPost({
      request: makePostReq(),
      data: { user: { role: "admin" } },
    });
    expect(adminPost.status).toBe(200);
    const postBody = await adminPost.json();
    expect(postBody.ok).toBe(true);
    expect(postBody.result.effectiveTier).toBe("community");
    expect(postBody.badge.label).toBe("Comunidad");
  });

  it("5. /admin/plugins complies with CSP A-07 and validateManifest accepts trustTier/publisher", () => {
    const pluginsAstro = fs.readFileSync(
      path.resolve(process.cwd(), "src/pages/admin/plugins.astro"),
      "utf8"
    );
    expect(pluginsAstro).not.toMatch(/<script[^>]*is:inline/i);
    expect(pluginsAstro).not.toMatch(/<style[^>]*is:inline/i);
    expect(pluginsAstro).not.toMatch(/\son[a-z]+\s*=/i);
    expect(pluginsAstro).not.toContain("innerHTML");

    const valid = validateManifest({
      name: "portaless-plugin-forms",
      version: "0.1.0",
      entry: "dist/plugin-entry.js",
      runtime: "javascript",
      trustTier: "official",
      publisher: {
        name: "Portaless Official",
        github: "geroiloyola",
        did: "did:key:z6MkoLCsLN3TxQNZwP9jqJbws4fmnt93RNDqiCy22Vn93jtW", // gitleaks:allow
      },
      requestedCapabilities: [],
    });
    expect(valid.valid).toBe(true);
  });
});
