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
//   - a PKCS8 PEM ("-----BEGIN PRIVATE KEY-----..."),
//   - a JSON JWK ({ kty: "OKP", crv: "Ed25519", d, x }),
//   - a raw 32-byte Ed25519 seed in base64url/base64.

import { createPrivateKey, sign as cryptoSign } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_TARBALL_BYTES,
  RELEASE_MANIFEST_SCHEMA_VERSION,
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

/**
 * Loads an Ed25519 private key from PEM (PKCS8), JSON JWK, or raw 32-byte
 * base64url seed — the same formats accepted by the plugin signer.
 * Returns { did, signBytes } where did is the did:key of the public key.
 */
export function loadSigningKeyFromEnv(rawKey) {
  const raw = String(rawKey ?? "").trim();
  if (!raw) {
    throw new Error("PORTALESS_RELEASE_SIGNING_KEY is not set");
  }
  let keyObject;
  if (raw.includes("-----BEGIN")) {
    keyObject = createPrivateKey({ key: raw, format: "pem" });
  } else if (raw.startsWith("{")) {
    keyObject = createPrivateKey({ key: JSON.parse(raw), format: "jwk" });
  } else {
    const seed = Buffer.from(decodeBase64Url(raw));
    if (seed.length !== 32) {
      throw new Error("Raw Ed25519 signing key must be a 32-byte seed (base64url/base64)");
    }
    keyObject = createPrivateKey({
      key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
      format: "der",
      type: "pkcs8",
    });
  }
  const jwk = keyObject.export({ format: "jwk" });
  if (jwk?.kty !== "OKP" || jwk?.crv !== "Ed25519" || typeof jwk?.x !== "string") {
    throw new Error("PORTALESS_RELEASE_SIGNING_KEY is not an Ed25519 key");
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
  const payload = new TextEncoder().encode(canonicalReleaseManifestPayload(manifest));
  manifest.signature = encodeBase64Url(signingKey.signBytes(payload));

  const selfCheck = await verifyReleaseManifestSignature(manifest, [signingKey.did]);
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
  const sig = await verifyReleaseManifestSignature(manifest, trustedDids);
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
