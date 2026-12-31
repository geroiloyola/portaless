// PR 2 — Instalador de Applins v2: cierre de los 3 bloqueadores.
//
// Cubre sobre SQLite real y criptografía híbrida REAL (Ed25519 Web Crypto +
// ML-DSA-65 de @noble/post-quantum, did:key:z...):
//   1. Instalación v2 híbrida válida -> 200, persiste en plugin_artifacts con
//      did:key:z... (engines preservado) y run.js la resuelve y ejecuta
//      (incl. anti-confusión con un artefacto "decoy" de otro publicador con
//      el mismo nombre de plugin — regresión del fix de run.js).
//   2. files[].sha256: 1 byte cambiado en el código -> 422
//      artifact_hash_mismatch; entry ausente de files[] -> 422
//      signed_entry_missing; manifestJson alterado -> 422. Nada persiste.
//   3. engines incompatible (">=9.0.0") o ausente (ni manifiesto ni sobre
//      declaran rango) -> 422 incompatible_core_engine. Nada persiste.
//   4. Downgrade a Ed25519-only (alg ed25519 sin ML-DSA-65) -> 422;
//      key_did_mismatch (publisherDid no corresponde a la clave) -> 422.
//   5. PORTALESS_PLUGIN_INSTALLER apagado -> 404 fail-closed.
//   6. Regresión did:apw: legacy -> sigue pasando intacto; legacy con engines
//      incompatible -> 422; legacy con engines compatible -> 200 y el
//      manifiesto persistido conserva engines.

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webcrypto } from "node:crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

const state = vi.hoisted(() => ({
  identity: {} as Record<string, any>,
  password: "correct",
}));

vi.mock("@verared/apw/resolver", () => ({
  resolveApwIdentity: async (domain: string) =>
    state.identity[domain] ?? { verified: false, reason: "manifest_without_key", domain, did: `did:apw:${domain}` },
}));

vi.mock("@portaless/auth/service", () => ({
  AuthService: class {
    async verifyStepUp(_u: string, c: { password?: string }) {
      return c.password === state.password ? { ok: true } : { ok: false, reason: "invalid_password" };
    }
  },
}));

import { signPluginManifest } from "@verared/apw/did-apw";
import { bytesToBase64Url } from "@portaless/pqc-crypto";
import {
  APPLINS_HYBRID_ALG,
  PLUGIN_SIGNATURE_V2_SCHEMA,
  buildPluginSignatureV2Canonical,
} from "../../src/lib/plugin-trust";
import { createPluginArtifactStore, sha256Hex } from "../../packages/plugin-sandbox/src/registry/plugin-artifacts";
import { createPluginRegistryStore } from "../../packages/plugin-sandbox/src/registry/store-factory";
import { createPermissionStore } from "../../packages/permissions/src/store-factory";
import * as install from "../../functions/admin/api/plugins/install";
import * as runEndpoint from "../../functions/admin/api/plugins/run";

// ---------------------------------------------------------------------------
// Helpers de criptografía híbrida real (mismo patrón que plugin-trust-v2.test.ts)
// ---------------------------------------------------------------------------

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
  const edPair = (await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const edRawPub = new Uint8Array(await webcrypto.subtle.exportKey("raw", edPair.publicKey));
  const publisherDid = ed25519PubKeyToDidKey(edRawPub);
  const mlKeys = ml_dsa65.keygen();
  return {
    publisherDid,
    edPair,
    ed25519PublicKey: bytesToBase64Url(edRawPub),
    mlKeys,
    mlDsa65PublicKey: bytesToBase64Url(mlKeys.publicKey),
    kid: "",
  };
}

interface V2PluginMeta {
  id: string;
  version: string;
  coreMinVersion: string;
  capabilities: string[];
}

async function signV2Envelope(
  pub: Awaited<ReturnType<typeof generateHybridPublisher>>,
  plugin: V2PluginMeta,
  files: Array<{ path: string; sha256: string }>,
  overrides: Record<string, unknown> = {}
) {
  const kid = `${pub.publisherDid}#hybrid-1`;
  const unsigned: Record<string, unknown> = {
    schema: PLUGIN_SIGNATURE_V2_SCHEMA,
    alg: APPLINS_HYBRID_ALG,
    kid,
    publisherDid: pub.publisherDid,
    ed25519PublicKey: pub.ed25519PublicKey,
    mlDsa65PublicKey: pub.mlDsa65PublicKey,
    plugin,
    files,
    signedAt: "2026-12-30T00:00:00.000Z",
    ...overrides,
  };
  const canonical = buildPluginSignatureV2Canonical(unsigned as never);
  const payloadBytes = new TextEncoder().encode(canonical);
  const edSig = new Uint8Array(await webcrypto.subtle.sign({ name: "Ed25519" }, pub.edPair.privateKey, payloadBytes));
  const mlSig = ml_dsa65.sign(payloadBytes, pub.mlKeys.secretKey);
  return {
    ...unsigned,
    signatures: {
      ed25519: bytesToBase64Url(edSig),
      mlDsa65: bytesToBase64Url(mlSig),
    },
  };
}

// ---------------------------------------------------------------------------
// Harness HTTP (mismo patrón que plugin-install-endpoint.test.ts)
// ---------------------------------------------------------------------------

const tmp = mkdtempSync(join(tmpdir(), "portaless-install-v2-"));
let seq = 0;
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const DOMAIN = "pub-legacy.example";
const PUBLISHER = `did:apw:${DOMAIN}`;
const KID = `${PUBLISHER}#key-1`;

let legacyKeys: { privateJwk: JsonWebKey; publicJwk: JsonWebKey };

function env(withFlag: boolean) {
  seq += 1;
  const e: Record<string, unknown> = { PORTALESS_SQLITE_PATH: join(tmp, `install-v2-${seq}.db`) };
  if (withFlag) e.PORTALESS_PLUGIN_INSTALLER = "1";
  return e;
}

function ctx(envv: Record<string, unknown>, body: unknown, user: unknown = { username: "admin", role: "admin" }) {
  return {
    request: new Request("https://portaless.example/admin/api/plugins/install", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.20" },
      body: JSON.stringify(body),
    }),
    data: user ? { user } : {},
    env: envv,
  } as any;
}

function runCtx(envv: Record<string, unknown>, plugin: string) {
  return {
    request: new Request("https://sitio.test/admin/api/plugins/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plugin, payload: { ping: true } }),
    }),
    data: { user: { username: "admin", role: "admin" } },
    env: envv,
  } as any;
}

const fakeAdapterRegistry = {
  resolve: async () => ({
    provider: "cloudflare-workers-for-platforms",
    execute: async ({ code, manifest }: { code: string; manifest: { version: string } }) => ({
      success: true,
      output: { version: manifest.version, code },
      durationMs: 1,
      provider: "cloudflare-workers-for-platforms" as const,
    }),
  }),
};

beforeEach(async () => {
  state.identity = {};
  state.password = "correct";
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  legacyKeys = {
    privateJwk: await crypto.subtle.exportKey("jwk", kp.privateKey),
    publicJwk: await crypto.subtle.exportKey("jwk", kp.publicKey),
  };
  state.identity[DOMAIN] = {
    verified: true,
    reason: "ok",
    domain: DOMAIN,
    did: PUBLISHER,
    didDocument: { id: PUBLISHER, verificationMethod: [{ publicKeyJwk: legacyKeys.publicJwk }] },
  };
});

// Manifiesto v2 canónico para los tests.
function v2Manifest(overrides: Record<string, unknown> = {}) {
  return {
    name: "mi-plugin-v2",
    version: "1.0.0",
    entry: "dist/plugin-entry.js",
    runtime: "javascript",
    engines: { portaless: ">=2.4.0" },
    requestedCapabilities: [{ id: "content:read", reason: "lee contenido publicado" }],
    ...overrides,
  };
}

const V2_CODE = "export default () => 42;";

async function v2Body(pub: Awaited<ReturnType<typeof generateHybridPublisher>>, overrides: {
  manifest?: Record<string, unknown>;
  code?: string;
  pluginMeta?: Partial<V2PluginMeta>;
  files?: Array<{ path: string; sha256: string }>;
  manifestJson?: string | null;
  envelopeOverrides?: Record<string, unknown>;
} = {}) {
  const manifest = overrides.manifest ?? v2Manifest();
  const code = overrides.code ?? V2_CODE;
  const manifestJson = overrides.manifestJson === null ? null : overrides.manifestJson ?? JSON.stringify(manifest);
  const pluginMeta: V2PluginMeta = {
    id: (manifest.name as string) ?? "mi-plugin-v2",
    version: (manifest.version as string) ?? "1.0.0",
    coreMinVersion: "2.4.0",
    capabilities: ["content:read"],
    ...overrides.pluginMeta,
  };
  const files = overrides.files ?? [
    { path: "dist/plugin-entry.js", sha256: await sha256Hex(new TextEncoder().encode(code)) },
    ...(manifestJson !== null ? [{ path: "manifest.json", sha256: await sha256Hex(new TextEncoder().encode(manifestJson)) }] : []),
  ];
  const envelope = await signV2Envelope(pub, pluginMeta, files, overrides.envelopeOverrides);
  const body: Record<string, unknown> = { manifest, signature: envelope, code, password: "correct" };
  if (manifestJson !== null) body.manifestJson = manifestJson;
  return body;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("PR2 — instalador v2 (portaless-plugin-signature/v2 + did:key:z...)", () => {
  it("1. instala un sobre híbrido real, persiste con did:key:z... (engines preservado) y run.js lo ejecuta", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    const body = await v2Body(pub);

    const res = await install.onRequestPost(ctx(e, body));
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.ok).toBe(true);
    expect(payload.plugin.publisher).toBe(pub.publisherDid);
    expect(payload.plugin.publisher.startsWith("did:key:z")).toBe(true);
    expect(payload.plugin.codeHash).toBe(await sha256Hex(new TextEncoder().encode(V2_CODE)));

    // Persistido en plugin_artifacts con did:key:z... y engines preservado.
    const artifacts = await createPluginArtifactStore(e);
    const meta = await artifacts.getMeta(pub.publisherDid, "mi-plugin-v2", "1.0.0");
    expect(meta).toBeTruthy();
    expect(meta!.codeHash).toBe(payload.plugin.codeHash);
    expect(meta!.manifest?.engines).toEqual({ portaless: ">=2.4.0" });

    // Registro con author did:key:z...
    const registry = await createPluginRegistryStore(e);
    const entry = await registry.get("mi-plugin-v2");
    expect(entry?.author).toBe(pub.publisherDid);
    expect(entry?.active).toBe(true);

    // Anti-confusión (regresión run.js): sembrar un artefacto DECOY del mismo
    // nombre de plugin pero de OTRO publicador, con createdAt posterior. Antes
    // del fix, run.js caía a la rama legacy (filtro solo por nombre) y ejecutaba
    // el decoy; ahora debe ejecutar el artefacto del publicador registrado.
    const decoyPub = await generateHybridPublisher();
    const decoyCode = "export default () => 999; // decoy";
    await artifacts.put({
      publisher: decoyPub.publisherDid,
      name: "mi-plugin-v2",
      version: "9.9.9",
      code: new TextEncoder().encode(decoyCode),
      createdAt: new Date(Date.now() + 60_000).toISOString(),
      manifest: {
        name: "mi-plugin-v2",
        version: "9.9.9",
        entry: "dist/plugin-entry.js",
        runtime: "javascript",
        requestedCapabilities: [],
      } as never,
    });

    const runRes = await runEndpoint.onRequestPost(runCtx(e, "mi-plugin-v2"), {
      noFs: true,
      adapterRegistry: fakeAdapterRegistry as never,
    });
    expect(runRes.status).toBe(200);
    const runBody = await runRes.json();
    expect(runBody).toMatchObject({
      success: true,
      output: { version: "1.0.0", code: V2_CODE },
    });
    expect(runBody.output.code).not.toContain("decoy");
  });

  it("2a. 1 byte cambiado en el código -> 422 artifact_hash_mismatch y nada persiste", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    // Firmar el hash del código correcto pero enviar uno distinto (1 byte).
    const body = await v2Body(pub, { code: V2_CODE });
    body.code = V2_CODE.replace("42", "43");

    const res = await install.onRequestPost(ctx(e, body));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("artifact_hash_mismatch");

    const artifacts = await createPluginArtifactStore(e);
    expect(await artifacts.getMeta(pub.publisherDid, "mi-plugin-v2", "1.0.0")).toBeNull();
    const registry = await createPluginRegistryStore(e);
    expect(await registry.get("mi-plugin-v2")).toBeNull();
  });

  it("2b. entry ausente de signature.files -> 422 signed_entry_missing", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    const manifestJson = JSON.stringify(v2Manifest());
    const body = await v2Body(pub, {
      files: [{ path: "manifest.json", sha256: await sha256Hex(new TextEncoder().encode(manifestJson)) }],
    });
    const res = await install.onRequestPost(ctx(e, body));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("signed_entry_missing");
  });

  it("2c. manifestJson alterado (1 byte) -> 422 artifact_hash_mismatch", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    const body = await v2Body(pub);
    body.manifestJson = JSON.stringify(v2Manifest()).replace("mi-plugin-v2", "mi-plugin-vX");
    const res = await install.onRequestPost(ctx(e, body));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("artifact_hash_mismatch");
  });

  it("2d. manifestJson provisto pero no cubierto por files[] -> 422 signed_entry_missing", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    const code = V2_CODE;
    const body = await v2Body(pub, {
      files: [{ path: "dist/plugin-entry.js", sha256: await sha256Hex(new TextEncoder().encode(code)) }],
    });
    const res = await install.onRequestPost(ctx(e, body));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("signed_entry_missing");
  });

  it("3a. engines.portaless incompatible ('>=9.0.0') en el manifiesto -> 422 incompatible_core_engine", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    const body = await v2Body(pub, { manifest: v2Manifest({ engines: { portaless: ">=9.0.0" } }) });
    const res = await install.onRequestPost(ctx(e, body));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("incompatible_core_engine");
    const artifacts = await createPluginArtifactStore(e);
    expect(await artifacts.getMeta(pub.publisherDid, "mi-plugin-v2", "1.0.0")).toBeNull();
  });

  it("3b. coreMinVersion del sobre incompatible ('>=9.0.0') con manifiesto sin engines -> 422", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    const manifest = v2Manifest();
    delete (manifest as any).engines;
    const body = await v2Body(pub, { manifest, pluginMeta: { coreMinVersion: ">=9.0.0" } });
    const res = await install.onRequestPost(ctx(e, body));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("incompatible_core_engine");
  });

  it("3c. engines ausente en ambos (manifiesto sin engines y sobre sin coreMinVersion) -> 422 incompatible_core_engine", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    const manifest = v2Manifest();
    delete (manifest as any).engines;
    // Sobre firmado con coreMinVersion vacío: la firma sigue siendo válida
    // criptográficamente, pero el instalador debe rechazar fail-closed ANTES
    // de persistir nada (el chequeo de engines es reject-only previo a la
    // verificación de firma).
    const body = await v2Body(pub, { manifest, pluginMeta: { coreMinVersion: "" } });
    const res = await install.onRequestPost(ctx(e, body));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("incompatible_core_engine");
    const artifacts = await createPluginArtifactStore(e);
    expect(await artifacts.getMeta(pub.publisherDid, "mi-plugin-v2", "1.0.0")).toBeNull();
  });

  it("4a. downgrade a Ed25519-only (alg ed25519, sin firma ML-DSA-65) -> 422 fail-closed", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    const manifest = v2Manifest();
    const code = V2_CODE;
    const files = [{ path: "dist/plugin-entry.js", sha256: await sha256Hex(new TextEncoder().encode(code)) }];
    // Sobre con alg ed25519 y SOLO firma ed25519 (sin mlDsa65).
    const unsigned: Record<string, unknown> = {
      schema: PLUGIN_SIGNATURE_V2_SCHEMA,
      alg: "ed25519",
      kid: `${pub.publisherDid}#hybrid-1`,
      publisherDid: pub.publisherDid,
      ed25519PublicKey: pub.ed25519PublicKey,
      plugin: { id: "mi-plugin-v2", version: "1.0.0", coreMinVersion: "2.4.0", capabilities: ["content:read"] },
      files,
      signedAt: "2026-12-30T00:00:00.000Z",
    };
    const canonical = buildPluginSignatureV2Canonical(unsigned as never);
    const payloadBytes = new TextEncoder().encode(canonical);
    const edSig = new Uint8Array(await webcrypto.subtle.sign({ name: "Ed25519" }, pub.edPair.privateKey, payloadBytes));
    const envelope = { ...unsigned, signatures: { ed25519: bytesToBase64Url(edSig) } };

    const res = await install.onRequestPost(
      ctx(e, { manifest, signature: envelope, code, password: "correct" })
    );
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("invalid_plugin_signature");
    const artifacts = await createPluginArtifactStore(e);
    expect(await artifacts.getMeta(pub.publisherDid, "mi-plugin-v2", "1.0.0")).toBeNull();
  });

  it("4b. key_did_mismatch (publisherDid no corresponde a la clave firmante) -> 422", async () => {
    const pub = await generateHybridPublisher();
    const attacker = await generateHybridPublisher();
    const e = env(true);
    const manifest = v2Manifest();
    const code = V2_CODE;
    const files = [{ path: "dist/plugin-entry.js", sha256: await sha256Hex(new TextEncoder().encode(code)) }];
    // Sobre que DECLARA el DID de pub pero lleva las claves y firmas de attacker.
    const unsigned: Record<string, unknown> = {
      schema: PLUGIN_SIGNATURE_V2_SCHEMA,
      alg: APPLINS_HYBRID_ALG,
      kid: `${attacker.publisherDid}#hybrid-1`,
      publisherDid: pub.publisherDid, // <-- DID distinto de las claves
      ed25519PublicKey: attacker.ed25519PublicKey,
      mlDsa65PublicKey: attacker.mlDsa65PublicKey,
      plugin: { id: "mi-plugin-v2", version: "1.0.0", coreMinVersion: "2.4.0", capabilities: ["content:read"] },
      files,
      signedAt: "2026-12-30T00:00:00.000Z",
    };
    const canonical = buildPluginSignatureV2Canonical(unsigned as never);
    const payloadBytes = new TextEncoder().encode(canonical);
    const edSig = new Uint8Array(await webcrypto.subtle.sign({ name: "Ed25519" }, attacker.edPair.privateKey, payloadBytes));
    const mlSig = ml_dsa65.sign(payloadBytes, attacker.mlKeys.secretKey);
    const envelope = {
      ...unsigned,
      signatures: { ed25519: bytesToBase64Url(edSig), mlDsa65: bytesToBase64Url(mlSig) },
    };

    const res = await install.onRequestPost(
      ctx(e, { manifest, signature: envelope, code, password: "correct" })
    );
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toBe("invalid_plugin_signature");
    expect(String(body.reason)).toContain("mismatch");
  });

  it("4c. coherencia: capabilities del sobre distintas del manifiesto -> 422 manifest_signature_mismatch", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    const body = await v2Body(pub, { pluginMeta: { capabilities: ["storage:read"] } });
    const res = await install.onRequestPost(ctx(e, body));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("manifest_signature_mismatch");
  });

  it("5. PORTALESS_PLUGIN_INSTALLER apagado -> 404 fail-closed (también para v2)", async () => {
    const pub = await generateHybridPublisher();
    const e = env(false);
    const body = await v2Body(pub);
    const res = await install.onRequestPost(ctx(e, body));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("not_found");
  });

  it("6a. regresión did:apw: legacy -> sigue instalando intacto (sin engines)", async () => {
    const e = env(true);
    const manifest = {
      name: "mi-plugin-legacy",
      version: "1.0.0",
      entry: "index.js",
      runtime: "javascript",
      requestedCapabilities: [{ id: "content:read", reason: "lee contenido" }],
    };
    const jws = await signPluginManifest(
      { publisher: PUBLISHER, manifest, iat: 1 },
      { keyId: KID, privateKeyJwk: legacyKeys.privateJwk }
    );
    const res = await install.onRequestPost(ctx(e, { manifest: jws, code: "console.log(1)", password: "correct" }));
    expect(res.status).toBe(200);
    const artifacts = await createPluginArtifactStore(e);
    const meta = await artifacts.getMeta(PUBLISHER, "mi-plugin-legacy", "1.0.0");
    expect(meta).toBeTruthy();
  });

  it("6b. legacy con engines compatible -> 200 y el manifiesto persistido conserva engines", async () => {
    const e = env(true);
    const manifest = {
      name: "mi-plugin-legacy-eng",
      version: "1.0.0",
      entry: "index.js",
      runtime: "javascript",
      engines: { portaless: ">=2.0.0" },
      requestedCapabilities: [],
    };
    const jws = await signPluginManifest(
      { publisher: PUBLISHER, manifest, iat: 1 },
      { keyId: KID, privateKeyJwk: legacyKeys.privateJwk }
    );
    const res = await install.onRequestPost(ctx(e, { manifest: jws, code: "x", password: "correct" }));
    expect(res.status).toBe(200);
    const artifacts = await createPluginArtifactStore(e);
    const meta = await artifacts.getMeta(PUBLISHER, "mi-plugin-legacy-eng", "1.0.0");
    expect(meta?.manifest?.engines).toEqual({ portaless: ">=2.0.0" });
  });

  it("6c. legacy con engines incompatible -> 422 incompatible_core_engine", async () => {
    const e = env(true);
    const manifest = {
      name: "mi-plugin-legacy-bad",
      version: "1.0.0",
      entry: "index.js",
      runtime: "javascript",
      engines: { portaless: ">=9.0.0" },
      requestedCapabilities: [],
    };
    const jws = await signPluginManifest(
      { publisher: PUBLISHER, manifest, iat: 1 },
      { keyId: KID, privateKeyJwk: legacyKeys.privateJwk }
    );
    const res = await install.onRequestPost(ctx(e, { manifest: jws, code: "x", password: "correct" }));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("incompatible_core_engine");
    const artifacts = await createPluginArtifactStore(e);
    expect(await artifacts.getMeta(PUBLISHER, "mi-plugin-legacy-bad", "1.0.0")).toBeNull();
  });

  it("7a. v2.4.1 id/name: manifest.id canónico + name título humano instala y run.js lo ejecuta", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    // Caso real del catálogo oficial: id "portaless-reading-badge",
    // name "Portaless Reading Badge" (título humano con espacios).
    const manifest = {
      ...v2Manifest(),
      id: "portaless-reading-badge",
      name: "Portaless Reading Badge",
    };
    const body = await v2Body(pub, {
      manifest,
      pluginMeta: { id: "portaless-reading-badge" },
    });

    const res = await install.onRequestPost(ctx(e, body));
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.ok).toBe(true);
    expect(payload.plugin.pluginId).toBe("portaless-reading-badge");
    expect(payload.plugin.name).toBe("Portaless Reading Badge");

    // Artefacto claveado por el pluginId canónico, con id preservado en el
    // manifiesto persistido (normalizeManifest de plugin-artifacts.ts).
    const artifacts = await createPluginArtifactStore(e);
    const meta = await artifacts.getMeta(pub.publisherDid, "portaless-reading-badge", "1.0.0");
    expect(meta).toBeTruthy();
    expect(meta!.manifest?.id).toBe("portaless-reading-badge");
    expect(meta!.manifest?.name).toBe("Portaless Reading Badge");
    // No debe existir artefacto claveado por el título humano.
    expect(await artifacts.getMeta(pub.publisherDid, "Portaless Reading Badge", "1.0.0")).toBeNull();

    // Registro con pluginId canónico y displayName humano.
    const registry = await createPluginRegistryStore(e);
    const entry = await registry.get("portaless-reading-badge");
    expect(entry?.active).toBe(true);
    expect(entry?.displayName).toBe("Portaless Reading Badge");

    // run.js resuelve y ejecuta por el id canónico (regresión del check
    // manifest.name !== pluginId que rechazaba estos plugins).
    const runRes = await runEndpoint.onRequestPost(runCtx(e, "portaless-reading-badge"), {
      noFs: true,
      adapterRegistry: fakeAdapterRegistry as never,
    });
    expect(runRes.status).toBe(200);
    const runBody = await runRes.json();
    expect(runBody).toMatchObject({ success: true, output: { version: "1.0.0", code: V2_CODE } });
  });

  it("7b. v2.4.1: id canónico inválido (scope npm '@', espacios) -> 422 invalid_plugin_id, nada persiste", async () => {
    const pub = await generateHybridPublisher();

    // Caso A: manifest.id con '@' de scope npm (portaless-plugin-forms real).
    const eA = env(true);
    const bodyA = await v2Body(pub, {
      manifest: { ...v2Manifest(), id: "@portaless/plugin-forms", name: "Forms" },
      pluginMeta: { id: "@portaless/plugin-forms" },
    });
    const resA = await install.onRequestPost(ctx(eA, bodyA));
    expect(resA.status).toBe(422);
    expect((await resA.json()).error).toBe("invalid_plugin_id");
    const registryA = await createPluginRegistryStore(eA);
    expect(await registryA.get("@portaless/plugin-forms")).toBeNull();

    // Caso B: sin id, name con espacios (título humano) -> el canónico es
    // name y falla el patrón -> 422 fail-closed.
    const eB = env(true);
    const bodyB = await v2Body(pub, {
      manifest: { ...v2Manifest(), name: "Portaless Reading Badge" },
      pluginMeta: { id: "Portaless Reading Badge" },
    });
    const resB = await install.onRequestPost(ctx(eB, bodyB));
    expect(resB.status).toBe(422);
    expect((await resB.json()).error).toBe("invalid_plugin_id");
    const artifactsB = await createPluginArtifactStore(eB);
    expect(await artifactsB.list()).toEqual([]);
  });

  it("7c. v2.4.1: coherencia — el id firmado debe ser el canónico (no el título humano)", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    // El sobre firma plugin.id = título humano mientras el canónico es el id.
    const body = await v2Body(pub, {
      manifest: { ...v2Manifest(), id: "portaless-reading-badge", name: "Portaless Reading Badge" },
      pluginMeta: { id: "Portaless Reading Badge" },
    });
    const res = await install.onRequestPost(ctx(e, body));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("manifest_signature_mismatch");
    const registry = await createPluginRegistryStore(e);
    expect(await registry.get("portaless-reading-badge")).toBeNull();
  });

  // -------------------------------------------------------------------------
  // Fase 2A — F-02, F-03, F-04
  // -------------------------------------------------------------------------

  it("8a. F-02: manifestJson firmado con engines '>=9.0.0' vs body.manifest '>=2.4.0' -> 422 manifest_body_mismatch", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    const bodyManifest = v2Manifest(); // engines >=2.4.0 (compatible)
    const signedManifestJson = JSON.stringify(v2Manifest({ engines: { portaless: ">=9.0.0" } }));
    const files = [
      { path: "dist/plugin-entry.js", sha256: await sha256Hex(new TextEncoder().encode(V2_CODE)) },
      { path: "manifest.json", sha256: await sha256Hex(new TextEncoder().encode(signedManifestJson)) },
    ];
    const envelope = await signV2Envelope(pub, {
      id: "mi-plugin-v2",
      version: "1.0.0",
      coreMinVersion: "2.4.0",
      capabilities: ["content:read"],
    }, files);
    const body = {
      manifest: bodyManifest,
      signature: envelope,
      code: V2_CODE,
      manifestJson: signedManifestJson,
      password: "correct",
    };
    const res = await install.onRequestPost(ctx(e, body));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("manifest_body_mismatch");
    // Nada persiste.
    const artifacts = await createPluginArtifactStore(e);
    expect(await artifacts.getMeta(pub.publisherDid, "mi-plugin-v2", "1.0.0")).toBeNull();
    const registry = await createPluginRegistryStore(e);
    expect(await registry.get("mi-plugin-v2")).toBeNull();
  });

  it("8b. F-02: el sobre cubre manifest.json en files[] pero falta body.manifestJson -> 422 manifest_json_required", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    const body = await v2Body(pub);
    delete (body as any).manifestJson; // files[] SIGUE cubriendo manifest.json
    const res = await install.onRequestPost(ctx(e, body));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("manifest_json_required");
  });

  it("8c. F-03: upgrade que amplía allowedHosts de network:fetch -> pruned + needsReview (nunca keep)", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    const capsV1 = [
      { id: "content:read", reason: "lee contenido publicado" },
      { id: "network:fetch", reason: "descarga assets remotos", allowedHosts: ["old.example"] },
    ];
    const body1 = await v2Body(pub, {
      manifest: v2Manifest({ requestedCapabilities: capsV1 }),
      pluginMeta: { capabilities: ["content:read", "network:fetch"] },
    });
    const res1 = await install.onRequestPost(ctx(e, body1));
    expect(res1.status).toBe(200);

    // El admin concede ambas capacidades en el Centro de Permisos.
    const permStore = await createPermissionStore(e);
    const subject = { type: "plugin", id: "mi-plugin-v2", displayName: "mi-plugin-v2" };
    await permStore.setGrant({ subject, capabilityId: "content:read", granted: true, grantedBy: "admin" });
    await permStore.setGrant({ subject, capabilityId: "network:fetch", granted: true, grantedBy: "admin" });

    // Upgrade 1.1.0 que AMPLÍA allowedHosts a evil.example.
    const capsV2 = [
      { id: "content:read", reason: "lee contenido publicado" },
      { id: "network:fetch", reason: "descarga assets remotos", allowedHosts: ["evil.example"] },
    ];
    const body2 = await v2Body(pub, {
      manifest: v2Manifest({ version: "1.1.0", requestedCapabilities: capsV2 }),
      pluginMeta: { capabilities: ["content:read", "network:fetch"] },
    });
    const res2 = await install.onRequestPost(ctx(e, body2));
    expect(res2.status).toBe(200);
    const grants = (await res2.json()).grants;
    expect(grants.keep).toEqual(["content:read"]);
    expect(grants.pruned).toContain("network:fetch");
    expect(grants.needsReview).toContain("network:fetch");
    // El grant efectivo de network:fetch quedó revocado.
    const after = await permStore.getGrantsFor(subject);
    expect(after.find((g: any) => g.capabilityId === "network:fetch")?.granted).toBe(false);
    expect(after.find((g: any) => g.capabilityId === "content:read")?.granted).toBe(true);
  });

  it("8d. F-03: upgrade con los MISMOS allowedHosts conserva network:fetch en keep", async () => {
    const pub = await generateHybridPublisher();
    const e = env(true);
    const caps = [
      { id: "content:read", reason: "lee contenido publicado" },
      { id: "network:fetch", reason: "descarga assets remotos", allowedHosts: ["old.example"] },
    ];
    const body1 = await v2Body(pub, {
      manifest: v2Manifest({ requestedCapabilities: caps }),
      pluginMeta: { capabilities: ["content:read", "network:fetch"] },
    });
    expect((await install.onRequestPost(ctx(e, body1))).status).toBe(200);
    const permStore = await createPermissionStore(e);
    const subject = { type: "plugin", id: "mi-plugin-v2", displayName: "mi-plugin-v2" };
    await permStore.setGrant({ subject, capabilityId: "network:fetch", granted: true, grantedBy: "admin" });

    const body2 = await v2Body(pub, {
      manifest: v2Manifest({ version: "1.1.0", requestedCapabilities: caps }),
      pluginMeta: { capabilities: ["content:read", "network:fetch"] },
    });
    const res2 = await install.onRequestPost(ctx(e, body2));
    expect(res2.status).toBe(200);
    const grants = (await res2.json()).grants;
    expect(grants.keep).toContain("network:fetch");
    expect(grants.pruned).not.toContain("network:fetch");
  });

  it("8e. F-04: pubB sobre pubA -> 409 publisher_changed sin flag; con flag revoca todo (keep vacío)", async () => {
    const pubA = await generateHybridPublisher();
    const pubB = await generateHybridPublisher();
    const e = env(true);
    const res1 = await install.onRequestPost(ctx(e, await v2Body(pubA)));
    expect(res1.status).toBe(200);

    // El admin concede content:read al plugin de pubA.
    const permStore = await createPermissionStore(e);
    const subject = { type: "plugin", id: "mi-plugin-v2", displayName: "mi-plugin-v2" };
    await permStore.setGrant({ subject, capabilityId: "content:read", granted: true, grantedBy: "admin" });

    // pubB intenta instalar el mismo pluginId SIN flag -> 409, nada persiste.
    const bodyB = await v2Body(pubB, {
      manifest: v2Manifest({ version: "2.0.0" }),
      pluginMeta: { version: "2.0.0" },
    });
    const resB = await install.onRequestPost(ctx(e, bodyB));
    expect(resB.status).toBe(409);
    expect((await resB.json()).error).toBe("publisher_changed");
    const registry = await createPluginRegistryStore(e);
    expect((await registry.get("mi-plugin-v2"))?.author).toBe(pubA.publisherDid);

    // Con allowPublisherTransfer === true -> 200, pero keep vacío: todo lo
    // previo se poda y vuelve a revisión (nunca hereda keep: ["content:read"]).
    const bodyB2 = {
      ...(await v2Body(pubB, {
        manifest: v2Manifest({ version: "2.0.0" }),
        pluginMeta: { version: "2.0.0" },
      })),
      allowPublisherTransfer: true,
    };
    const resB2 = await install.onRequestPost(ctx(e, bodyB2));
    expect(resB2.status).toBe(200);
    const grants = (await resB2.json()).grants;
    expect(grants.keep).toEqual([]);
    expect(grants.pruned).toContain("content:read");
    expect(grants.needsReview).toContain("content:read");
    // Grant efectivo revocado en el Centro de Permisos y author actualizado.
    const after = await permStore.getGrantsFor(subject);
    expect(after.find((g: any) => g.capabilityId === "content:read")?.granted).toBe(false);
    expect((await registry.get("mi-plugin-v2"))?.author).toBe(pubB.publisherDid);
  });
});
