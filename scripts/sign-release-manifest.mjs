#!/usr/bin/env node
// Signs a GitHub Release `release-manifest.json` with Ed25519 (did:key),
// reusing the exact same primitives as the official plugin signatures
// (src/lib/ed25519-signing-core.mjs) — no duplicated cryptography.
//
// Usage:
//   node scripts/sign-release-manifest.mjs --tag <vX.Y.Z> --tarball <path-or-url> [--out release-manifest.json]
//   node scripts/sign-release-manifest.mjs --verify --tag <vX.Y.Z> --tarball <path-or-url> [--manifest release-manifest.json]
//
// The private key is read from PORTALESS_RELEASE_SIGNING_KEY and may be:
//   - a PKCS8 PEM ("-----BEGIN PRIVATE KEY-----..."; quotes, literal \n
//     escapes, single-line collapse and base64-wrapped PEM are normalized),
//   - a JSON JWK ({ kty: "OKP", crv: "Ed25519", d, x }),
//   - a raw 32-byte Ed25519 seed in base64/base64url/hex.

import { createPrivateKey, sign as cryptoSign } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_TARBALL_BYTES,
  RELEASE_MANIFEST_SCHEMA_VERSION,
  RELEASE_MANIFEST_SCHEMA_V2,
  RELEASE_MANIFEST_SCHEMA_VERSION_V2,
  RELEASE_MANIFEST_HYBRID_ALG,
  canonicalReleaseManifestPayload,
  readResponseWithByteLimit,
  validateReleaseManifestShape,
  verifyReleaseManifestSignature,
  verifyTarballIntegrity,
} from "../src/lib/core-upgrade-core.mjs";
import {
  OFFICIAL_PLUGIN_SIGNING_DIDS,
  decodeBase64Url,
  encodeBase64Url,
  rawEd25519ToDidKey,
  sha256Hex,
} from "../src/lib/ed25519-signing-core.mjs";

export const DEFAULT_UPSTREAM_REPO = "geroiloyola/portaless";

// PKCS8 DER prefix for an Ed25519 private key (RFC 8410): the fixed
// 16-byte header followed by the 32-byte seed inside an OCTET STRING.
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

const KEY_FORMAT_HINT =
  "Expected an unencrypted PKCS#8 Ed25519 PEM (-----BEGIN PRIVATE KEY-----), " +
  "an OKP/Ed25519 JSON JWK, or a raw 32-byte seed in base64/base64url/hex. " +
  "Key material is never printed.";

/**
 * Normalizes PORTALESS_RELEASE_SIGNING_KEY before handing it to OpenSSL.
 * GitHub secrets and copy-paste often mangle PEM blocks, so we repair:
 *   - surrounding quotes ("..." / '...'),
 *   - literal \n / \r\n escape sequences instead of real newlines,
 *   - a PEM collapsed into a single line (spaces instead of newlines),
 *   - a whole PEM block base64-encoded (decodes to text containing BEGIN).
 * Returns the normalized string; never logs the input.
 */
export function normalizeSigningKeyMaterial(rawKey) {
  let raw = String(rawKey ?? "").trim();
  if (!raw) {
    throw new Error("PORTALESS_RELEASE_SIGNING_KEY is not set");
  }
  if (
    raw.length >= 2 &&
    ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")))
  ) {
    raw = raw.slice(1, -1).trim();
  }
  raw = raw.replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").replace(/\\r/g, "\n");
  if (!raw.includes("-----BEGIN") && !raw.startsWith("{")) {
    const compact = raw.replace(/\s+/g, "");
    if (compact.length >= 40 && /^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
      try {
        const decoded = Buffer.from(compact, "base64").toString("utf8");
        if (decoded.includes("-----BEGIN")) raw = decoded;
      } catch {
        // not base64-wrapped PEM; fall through to the other formats
      }
    }
  }
  if (raw.includes("-----BEGIN") && !raw.includes("\n")) {
    raw = raw
      .replace(/(-----BEGIN [A-Z0-9 ]+-----)\s+/, "$1\n")
      .replace(/\s+(-----END [A-Z0-9 ]+-----)/, "\n$1\n");
    raw = raw
      .split("\n")
      .map((line) => (line.startsWith("-----") ? line : line.replace(/\s+/g, "")))
      .join("\n");
  }
  return raw;
}

/**
 * Loads an Ed25519 private key from PEM (PKCS8), JSON JWK, or raw 32-byte
 * seed (base64/base64url/hex) — the same formats accepted by the plugin
 * signer. The input is normalized first (see normalizeSigningKeyMaterial).
 * Returns { did, signBytes } where did is the did:key of the public key.
 * On failure throws a clear format hint; the key material is never printed.
 */
export function loadSigningKeyFromEnv(rawKey) {
  const raw = normalizeSigningKeyMaterial(rawKey);
  let keyObject;
  try {
    if (raw.includes("-----BEGIN")) {
      keyObject = createPrivateKey({ key: raw, format: "pem" });
    } else if (raw.trim().startsWith("{")) {
      keyObject = createPrivateKey({ key: JSON.parse(raw), format: "jwk" });
    } else {
      const compact = raw.replace(/\s+/g, "");
      let seed = null;
      try {
        seed = Buffer.from(decodeBase64Url(compact));
      } catch {
        seed = null;
      }
      if ((!seed || seed.length !== 32) && /^[0-9a-fA-F]{64}$/.test(compact)) {
        seed = Buffer.from(compact, "hex");
      }
      if (!seed || seed.length !== 32) {
        throw new Error("Raw Ed25519 signing key must be a 32-byte seed (base64/base64url/hex)");
      }
      keyObject = createPrivateKey({
        key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
        format: "der",
        type: "pkcs8",
      });
    }
  } catch (err) {
    if (err instanceof SyntaxError || /JSON/.test(String(err?.message))) {
      throw new Error(`PORTALESS_RELEASE_SIGNING_KEY is not valid JSON JWK. ${KEY_FORMAT_HINT}`);
    }
    throw new Error(`PORTALESS_RELEASE_SIGNING_KEY could not be decoded. ${KEY_FORMAT_HINT} (${err?.code || err?.message || "unknown error"})`);
  }
  const jwk = keyObject.export({ format: "jwk" });
  if (jwk?.kty !== "OKP" || jwk?.crv !== "Ed25519" || typeof jwk?.x !== "string") {
    throw new Error(`PORTALESS_RELEASE_SIGNING_KEY is not an Ed25519 key. ${KEY_FORMAT_HINT}`);
  }
  const rawPub = new Uint8Array(Buffer.from(jwk.x, "base64url"));
  return {
    did: rawEd25519ToDidKey(rawPub),
    signBytes(payloadBytes) {
      return new Uint8Array(cryptoSign(null, Buffer.from(payloadBytes), keyObject));
    },
  };
}

/** Loads the release tarball from a local path or https URL (with the 50 MB cap). */
export async function loadTarballBytes(tarballRef, { fetchImpl = fetch, maxBytes = MAX_TARBALL_BYTES } = {}) {
  if (typeof tarballRef !== "string" || !tarballRef.trim()) {
    throw new Error("--tarball <path-or-url> is required");
  }
  const ref = tarballRef.trim();
  if (/^https:\/\//.test(ref)) {
    const res = await fetchImpl(ref, {
      headers: { "user-agent": "portaless-release-signer" },
      signal: AbortSignal.timeout(120000),
    });
    if (!res.ok) {
      throw new Error(`Failed to download tarball ${ref} (HTTP ${res.status})`);
    }
    return Buffer.from(await readResponseWithByteLimit(res, maxBytes, { label: "Tarball" }));
  }
  const buf = fs.readFileSync(ref);
  if (buf.byteLength > maxBytes) {
    throw new Error(`Tarball exceeds maximum allowed size of ${maxBytes} bytes (file: ${buf.byteLength})`);
  }
  return buf;
}

/** Decodifica una semilla FIPS 204 de 32 bytes (base64/base64url/hex). */
function decodeSeed(rawSeed) {
  const raw = String(rawSeed ?? "").trim();
  if (!raw) throw new Error("PORTALESS_PQC_ML_DSA_SEED is empty");
  let seed = null;
  try {
    const b64 = raw.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (raw.length % 4)) % 4);
    seed = Buffer.from(b64, "base64");
  } catch {
    seed = null;
  }
  if ((!seed || seed.length !== 32) && /^[0-9a-fA-F]{64}$/.test(raw)) {
    seed = Buffer.from(raw, "hex");
  }
  if (!seed || seed.length !== 32) {
    throw new Error("PORTALESS_PQC_ML_DSA_SEED must be a 32-byte seed (base64/base64url/hex)");
  }
  return new Uint8Array(seed);
}

/** Lazy @noble ML-DSA-65 (solo cuando se pide firma hibrida). */
/**
 * Carga perezosa del adaptador ML-DSA-65 (scripts/pqc-ml-dsa-impl.mjs).
 * Este script es zero-deps (arranca en checkouts sin node_modules): el
 * adaptador solo se importa cuando se pide firma/verificación híbrida.
 * PORTALESS_PQC_ML_DSA_IMPL permite apuntar a un adaptador alternativo.
 */
async function loadPqcImpl() {
  const href = process.env.PORTALESS_PQC_ML_DSA_IMPL
    ? process.env.PORTALESS_PQC_ML_DSA_IMPL
    : new URL("./pqc-ml-dsa-impl.mjs", import.meta.url).href;
  try {
    return await import(href);
  } catch {
    throw new Error(
      "Hybrid signing requires scripts/pqc-ml-dsa-impl.mjs and @noble/post-quantum (npm ci). The release workflow without dependencies signs Ed25519-only; leave PORTALESS_PQC_ML_DSA_SEED unset there."
    );
  }
}

/**
 * Construye el verificador ML-DSA-65 inyectado en el core zero-deps
 * (verifyReleaseManifestSignature) cuando un manifest declara sobre híbrido.
 */
export async function buildMlDsa65Verifier() {
  const impl = await loadPqcImpl();
  return async (payloadBytes, mlDsa65B64u, mlDsa65PublicKeyB64u) =>
    impl.verifyMlDsa65B64u(payloadBytes, mlDsa65B64u, mlDsa65PublicKeyB64u);
}

/**
 * Builds and signs a release-manifest.json for a tag + tarball.
 * Self-verifies the signature and the tarball integrity before returning.
 */
export async function signReleaseManifest({
  tag,
  tarball,
  repo = DEFAULT_UPSTREAM_REPO,
  version,
  publishedAt,
  signingKey,
  fetchImpl = fetch,
  /** v0.9.0: semilla ML-DSA-65 (32 bytes, b64/b64u/hex) para firma hibrida opcional. */
  pqcSeed = null,
}) {
  if (!tag || !/^[vV]?\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/.test(tag)) {
    throw new Error(`Invalid release tag: ${tag}`);
  }
  if (!signingKey) {
    throw new Error("signingKey is required (loadSigningKeyFromEnv)");
  }
  const bytes = await loadTarballBytes(tarball, { fetchImpl });
  const manifest = {
    schemaVersion: RELEASE_MANIFEST_SCHEMA_VERSION,
    repo,
    tag,
    version: version || tag.replace(/^[vV]/, ""),
    tarballUrl: `https://github.com/${repo}/archive/refs/tags/${encodeURIComponent(tag)}.tar.gz`,
    tarballSha256: await sha256Hex(bytes),
    sizeBytes: bytes.byteLength,
    publishedAt: publishedAt || new Date().toISOString(),
    signerDid: signingKey.did,
  };
  // Fase 3 / Lote 3.1: con semilla PQC configurada (PORTALESS_PQC_ML_DSA_SEED)
  // el manifest se emite como portaless-release-manifest/v2 (schemaVersion 2,
  // alg + kid dentro del canonico firmado por AMBAS mitades). Sin semilla
  // sigue la emisión v1 Ed25519-only (retrocompatible con nodos v1.x).
  const pqcSeedRaw = pqcSeed;
  if (pqcSeedRaw) {
    const impl = await loadPqcImpl();
    const seed = decodeSeed(pqcSeedRaw);
    const { publicKey, secretKey } = impl.keygenMlDsa65(seed);
    manifest.schema = RELEASE_MANIFEST_SCHEMA_V2;
    manifest.schemaVersion = RELEASE_MANIFEST_SCHEMA_VERSION_V2;
    manifest.alg = RELEASE_MANIFEST_HYBRID_ALG;
    // kid determinista derivado de la clave pública ML-DSA-65 (nunca vacío).
    // v2.3.8: se hashea los BYTES crudos de la clave pública. Antes se pasaba
    // el string base64url a sha256Hex, donde new Uint8Array(str) produce 0
    // bytes y el kid salía siempre "k-e3b0c44298fc1c14" (SHA-256 de vacío).
    manifest.kid = `k-${(await sha256Hex(publicKey)).slice(0, 16)}`;
    manifest.pqc = {
      alg: RELEASE_MANIFEST_HYBRID_ALG,
      mlDsa65PublicKey: encodeBase64Url(publicKey),
    };
  }

  const payload = new TextEncoder().encode(canonicalReleaseManifestPayload(manifest));
  manifest.signature = encodeBase64Url(signingKey.signBytes(payload));

  // v0.9.0 PQC: la mitad ML-DSA firma el MISMO canonico (que excluye el
  // propio valor mlDsa65 pero incluye schema, alg, kid y pqc.mlDsa65PublicKey).
  if (pqcSeedRaw) {
    const impl = await loadPqcImpl();
    const seed = decodeSeed(pqcSeedRaw);
    const { secretKey } = impl.keygenMlDsa65(seed);
    const pqcPayload = new TextEncoder().encode(canonicalReleaseManifestPayload(manifest));
    manifest.pqc.mlDsa65 = encodeBase64Url(impl.signMlDsa65(pqcPayload, secretKey));
    // La mitad Ed25519 se re-firma sobre el canonico final.
    manifest.signature = encodeBase64Url(signingKey.signBytes(pqcPayload));
  }

  const selfCheck = await verifyReleaseManifestSignature(manifest, [signingKey.did], {
    verifyMlDsa65: manifest.pqc ? await buildMlDsa65Verifier() : undefined,
    // v0.13.0: el pin sale de la clave que acabamos de generar con la semilla,
    // no del campo que el manifest declara (asi el self-check ejercita el
    // camino de pinning real que usara el updater).
    expectedMlDsa65PublicKeyB64u: manifest.pqc ? manifest.pqc.mlDsa65PublicKey : null,
  });
  if (!selfCheck.valid) {
    throw new Error(`Self-verification of the generated signature failed: ${selfCheck.reason}`);
  }
  const integrity = await verifyTarballIntegrity(bytes, manifest);
  if (!integrity.valid) {
    throw new Error(`Tarball integrity self-check failed: ${integrity.reason}`);
  }
  return manifest;
}

/** Verifies an existing release-manifest.json against a tarball (fail-closed). */
export async function verifyReleaseManifestFile({
  manifestPath,
  tarball,
  repo = DEFAULT_UPSTREAM_REPO,
  tag,
  trustedDids = OFFICIAL_PLUGIN_SIGNING_DIDS,
  fetchImpl = fetch,
  /** v0.13.0: clave ML-DSA-65 pineada del firmante (trust anchor / CI). */
  expectedMlDsa65PublicKeyB64u = null,
}) {
  const raw = fs.readFileSync(manifestPath, "utf8");
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch {
    return { valid: false, reason: "manifest_not_json" };
  }
  const shape = validateReleaseManifestShape(manifest, { repo, tag });
  if (!shape.valid) {
    return { valid: false, reason: `shape:${shape.reasons.join(",")}` };
  }
  const sig = await verifyReleaseManifestSignature(manifest, trustedDids, {
    verifyMlDsa65: manifest.pqc ? await buildMlDsa65Verifier() : undefined,
    expectedMlDsa65PublicKeyB64u,
  });
  if (!sig.valid) {
    return { valid: false, reason: `signature:${sig.reason}`, signerDid: sig.signerDid };
  }
  const bytes = await loadTarballBytes(tarball, { fetchImpl });
  const integrity = await verifyTarballIntegrity(bytes, manifest);
  if (!integrity.valid) {
    return { valid: false, reason: `integrity:${integrity.reason}` };
  }
  return { valid: true, reason: "ok", signerDid: sig.signerDid, tarballSha256: integrity.actualSha256 };
}

function parseArgs(argv) {
  const opts = {
    tag: "",
    tarball: "",
    out: "release-manifest.json",
    manifest: "release-manifest.json",
    repo: DEFAULT_UPSTREAM_REPO,
    version: "",
    verify: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--tag") opts.tag = argv[++i] ?? "";
    else if (arg === "--tarball") opts.tarball = argv[++i] ?? "";
    else if (arg === "--out") opts.out = argv[++i] ?? "";
    else if (arg === "--manifest") opts.manifest = argv[++i] ?? "";
    else if (arg === "--repo") opts.repo = argv[++i] ?? "";
    else if (arg === "--version") opts.version = argv[++i] ?? "";
    else if (arg === "--verify") opts.verify = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/sign-release-manifest.mjs (--tag <vX.Y.Z> --tarball <path-or-url> [--out <file>] [--repo <owner/repo>] [--version <x.y.z>]) | (--verify --tag <vX.Y.Z> --tarball <path-or-url> [--manifest <file>])"
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

export async function runSignReleaseCli(argv, deps = {}) {
  const stdout = deps.stdout ?? ((line) => console.log(line));
  const stderr = deps.stderr ?? ((line) => console.error(line));
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? fetch;
  try {
    const opts = parseArgs(argv);
    if (opts.verify) {
      if (!opts.tag || !opts.tarball) throw new Error("--verify requires --tag and --tarball");
      const result = await verifyReleaseManifestFile({
        manifestPath: opts.manifest,
        tarball: opts.tarball,
        repo: opts.repo,
        tag: opts.tag,
        fetchImpl,
      });
      if (!result.valid) {
        stderr(`[portaless:sign-release] INVALID release manifest: ${result.reason}`);
        return { exitCode: 1, result };
      }
      stdout(`[portaless:sign-release] OK: ${opts.manifest} verified (signerDid=${result.signerDid}, sha256=${result.tarballSha256})`);
      return { exitCode: 0, result };
    }
    if (!opts.tag || !opts.tarball) throw new Error("--tag and --tarball are required");
    const signingKey = loadSigningKeyFromEnv(env?.PORTALESS_RELEASE_SIGNING_KEY);
    const manifest = await signReleaseManifest({
      tag: opts.tag,
      tarball: opts.tarball,
      repo: opts.repo,
      version: opts.version,
      signingKey,
      fetchImpl,
      pqcSeed: typeof env?.PORTALESS_PQC_ML_DSA_SEED === "string" && env.PORTALESS_PQC_ML_DSA_SEED.trim()
        ? env.PORTALESS_PQC_ML_DSA_SEED
        : null,
    });
    const outPath = path.resolve(opts.out);
    fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
    stdout(
      `[portaless:sign-release] Wrote ${outPath} (tag=${manifest.tag}, signerDid=${manifest.signerDid}, sha256=${manifest.tarballSha256}, sizeBytes=${manifest.sizeBytes})`
    );
    return { exitCode: 0, manifest };
  } catch (err) {
    stderr(`[portaless:sign-release] ERROR: ${err?.message || err}`);
    return { exitCode: 1, error: err?.message || String(err) };
  }
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  runSignReleaseCli(process.argv.slice(2)).then((result) => {
    if (result.exitCode !== 0) process.exit(result.exitCode);
  });
}
