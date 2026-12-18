// Pure, isomorphic Portaless Core Upgrade contract & planner (ESM).
// Re-exported with TypeScript types from src/lib/core-upgrade.ts and consumed
// directly by scripts/upgrade-core.mjs without requiring a TS loader.
//
// U1 (supply-chain): signed release-manifest.json (Ed25519, did:key) +
// SHA-256/size verification. U2 (anti-DoS): hard byte caps on downloads.
// Crypto primitives are shared with the plugin signature verifier via
// ./ed25519-signing-core.mjs (single implementation, no duplicated crypto).
import {
  OFFICIAL_PLUGIN_SIGNING_DIDS,
  canonicalJson,
  sha256Hex,
  timingSafeEqualHex,
  verifyEd25519Signature,
} from "./ed25519-signing-core.mjs";
import { resolveReleaseMlDsa65Pin } from "./pqc-key-pins.mjs";

export { resolveReleaseMlDsa65Pin };

export { OFFICIAL_PLUGIN_SIGNING_DIDS };

/** U2: hard cap for release tarballs (50 MB). */
export const MAX_TARBALL_BYTES = 50 * 1024 * 1024;
/** U1: hard cap for release-manifest.json downloads (64 KB). */
export const MAX_RELEASE_MANIFEST_BYTES = 64 * 1024;
/** U1: release-manifest.json format identifier (v1 historic + v2 dual-verify bridge). */
export const RELEASE_MANIFEST_SCHEMA = "portaless-release-manifest/v1";
export const RELEASE_MANIFEST_SCHEMA_VERSION = 1;
export const RELEASE_MANIFEST_SCHEMA_V2 = "portaless-release-manifest/v2";
export const RELEASE_MANIFEST_SCHEMA_VERSION_V2 = 2;
export const RELEASE_MANIFEST_HYBRID_ALG = "ed25519+ml-dsa-65";

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const RELEASE_TAG_RE = /^v?\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/;

export function isValidReleaseTag(tag) {
  return typeof tag === "string" && tag.length > 0 && tag.length <= 64 && RELEASE_TAG_RE.test(tag);
}

/**
 * Rejects absolute paths, Windows drive letters, backslashes, control chars,
 * and '.' or '..' traversal segments.
 */
export function isSafeRelativePath(relPath) {
  if (typeof relPath !== "string") return false;
  if (!relPath || relPath.length > 512) return false;
  if (CONTROL_CHAR_RE.test(relPath)) return false;
  if (relPath.includes("\\") || relPath.startsWith("/") || /^[A-Za-z]:/.test(relPath)) return false;
  const parts = relPath.split("/");
  return parts.every((part) => part !== "" && part !== "." && part !== "..");
}

function normalizePattern(pattern) {
  return String(pattern || "").replace(/^\.\//, "");
}

function matchPattern(relPath, rawPattern) {
  const pattern = normalizePattern(rawPattern);
  if (!pattern) return false;
  if (pattern.endsWith("/")) {
    return relPath.startsWith(pattern);
  }
  if (pattern.includes("*")) {
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
    return new RegExp(`^${escaped}$`).test(relPath);
  }
  return relPath === pattern;
}

/**
 * User-owned paths ALWAYS win over corePaths.
 * Also protects .git/ unconditionally.
 */
export function isUserOwnedPath(relPath, manifest) {
  if (!isSafeRelativePath(relPath)) return false;
  if (relPath === ".git" || relPath.startsWith(".git/")) return true;
  const userPaths = Array.isArray(manifest?.userOwnedPaths) ? manifest.userOwnedPaths : [];
  return userPaths.some((pattern) => matchPattern(relPath, pattern));
}

export function isCoreManagedPath(relPath, manifest) {
  if (!isSafeRelativePath(relPath)) return false;
  if (isUserOwnedPath(relPath, manifest)) return false;
  const corePaths = Array.isArray(manifest?.corePaths) ? manifest.corePaths : [];
  return corePaths.some((pattern) => matchPattern(relPath, pattern));
}

function parseSemver(raw) {
  if (!isValidReleaseTag(raw)) return null;
  const clean = raw.startsWith("v") ? raw.slice(1) : raw;
  const dashIdx = clean.indexOf("-");
  const corePart = dashIdx === -1 ? clean : clean.slice(0, dashIdx);
  const prePart = dashIdx === -1 ? "" : clean.slice(dashIdx + 1);
  const nums = corePart.split(".").map((n) => Number(n));
  if (nums.length !== 3 || nums.some((n) => !Number.isInteger(n) || n < 0)) return null;
  return {
    major: nums[0],
    minor: nums[1],
    patch: nums[2],
    pre: prePart ? prePart.split(".") : [],
  };
}

export function compareSemver(current, latest) {
  const a = parseSemver(current);
  const b = parseSemver(latest);
  if (!a || !b) {
    return current === latest ? 0 : current < latest ? -1 : 1;
  }
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] < b[key]) return -1;
    if (a[key] > b[key]) return 1;
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;

  const len = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < len; i++) {
    const ap = a.pre[i];
    const bp = b.pre[i];
    if (ap === undefined) return -1;
    if (bp === undefined) return 1;
    const aNum = /^\d+$/.test(ap);
    const bNum = /^\d+$/.test(bp);
    if (aNum && bNum) {
      const diff = Number(ap) - Number(bp);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (ap !== bp) {
      return ap < bp ? -1 : 1;
    }
  }
  return 0;
}

function contentEquals(a, b) {
  if (a === undefined) return false;
  const bytesA = typeof a === "string" ? new TextEncoder().encode(a) : a;
  const bytesB = typeof b === "string" ? new TextEncoder().encode(b) : b;
  if (bytesA.byteLength !== bytesB.byteLength) return false;
  for (let i = 0; i < bytesA.byteLength; i++) {
    if (bytesA[i] !== bytesB[i]) return false;
  }
  return true;
}

export function planCoreUpgrade(input) {
  const { sourceFiles, targetFiles, manifest } = input;
  const toCreate = [];
  const toUpdate = [];
  const skippedUserOwned = [];
  const unchanged = [];

  const keys = Object.keys(sourceFiles).sort();
  for (const relPath of keys) {
    if (!isSafeRelativePath(relPath)) {
      throw new Error(`Unsafe relative path rejected: ${relPath}`);
    }
    if (isUserOwnedPath(relPath, manifest)) {
      skippedUserOwned.push(relPath);
      continue;
    }
    if (!isCoreManagedPath(relPath, manifest)) {
      continue;
    }
    const existing = targetFiles[relPath];
    if (existing === undefined) {
      toCreate.push(relPath);
    } else if (contentEquals(existing, sourceFiles[relPath])) {
      unchanged.push(relPath);
    } else {
      toUpdate.push(relPath);
    }
  }

  return { toCreate, toUpdate, skippedUserOwned, unchanged };
}

/** Prioritizes the resolved release tag (without leading 'v') over tarball package.json.version. */
export function resolveAppliedVersion(input) {
  const tag = typeof input?.resolvedTag === "string" ? input.resolvedTag.trim() : "";
  if (tag) return tag.replace(/^v/, "");
  const pkg = typeof input?.sourcePkgVersion === "string" ? input.sourcePkgVersion.trim() : "";
  if (pkg) return pkg;
  const man = typeof input?.manifestVersion === "string" ? input.manifestVersion.trim() : "";
  return man || "0.0.0";
}

// ---------------------------------------------------------------------------
// U1 — signed release-manifest.json (Ed25519 / did:key, same primitives as
// the official plugin signatures in ed25519-signing-core.mjs).
// ---------------------------------------------------------------------------

/**
 * Canonical payload that gets signed: the whole manifest object with the
 * `signature` field removed, keys sorted deterministically (canonicalJson).
 */
export function canonicalReleaseManifestPayload(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("release manifest must be a JSON object");
  }
  const { signature, ...rest } = manifest;
  // v0.9.0 PQC: la firma ML-DSA-65 no puede cubrirse a si misma. El canon
  // que firman AMBAS mitades excluye `signature` y el valor `pqc.mlDsa65`
  // (conserva pqc.alg y pqc.mlDsa65PublicKey, que la mitad Ed25519 autentica).
  if (rest.pqc && typeof rest.pqc === "object" && !Array.isArray(rest.pqc)) {
    const { mlDsa65, ...pqcWithoutSig } = rest.pqc;
    rest.pqc = pqcWithoutSig;
  }
  return canonicalJson(rest);
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/**
 * Resolves the release manifest version strictly (fail-closed, no fallback):
 *   - v2: schema === "portaless-release-manifest/v2" and (schemaVersion === 2 or omitted)
 *   - v1: (schema omitted or "portaless-release-manifest/v1") and schemaVersion === 1
 *   - anything else (unknown schema, mismatched schema/schemaVersion, unknown version) => null.
 */
export function resolveReleaseManifestVersion(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return null;
  const schema = manifest.schema;
  const ver = manifest.schemaVersion;
  if (
    schema === RELEASE_MANIFEST_SCHEMA_V2 &&
    (ver === undefined || ver === RELEASE_MANIFEST_SCHEMA_VERSION_V2)
  ) {
    return 2;
  }
  if (
    (schema === undefined || schema === RELEASE_MANIFEST_SCHEMA) &&
    ver === RELEASE_MANIFEST_SCHEMA_VERSION
  ) {
    return 1;
  }
  return null;
}

/**
 * Structural validation of release-manifest.json against the expected
 * upstream repo and tag. Returns { valid, reasons[] }.
 */
export function validateReleaseManifestShape(manifest, { repo, tag } = {}) {
  const reasons = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return { valid: false, reasons: ["manifest_not_an_object"] };
  }
  const manifestVersion = resolveReleaseManifestVersion(manifest);
  if (manifestVersion === null) {
    reasons.push("unsupported_schema_version");
  }
  if (repo && manifest.repo !== repo) reasons.push("repo_mismatch");
  if (tag && manifest.tag !== tag) reasons.push("tag_mismatch");
  if (typeof manifest.version !== "string" || !manifest.version.trim()) {
    reasons.push("missing_version");
  }
  if (typeof manifest.tarballUrl !== "string" || !/^https:\/\/github\.com\//.test(manifest.tarballUrl)) {
    reasons.push("invalid_tarball_url");
  }
  if (typeof manifest.tarballSha256 !== "string" || !SHA256_HEX_RE.test(manifest.tarballSha256.toLowerCase())) {
    reasons.push("invalid_tarball_sha256");
  }
  if (!Number.isInteger(manifest.sizeBytes) || manifest.sizeBytes <= 0) {
    reasons.push("invalid_size_bytes");
  }
  if (typeof manifest.publishedAt !== "string" || !manifest.publishedAt.trim()) {
    reasons.push("missing_published_at");
  }
  if (typeof manifest.signerDid !== "string" || !manifest.signerDid.startsWith("did:key:z")) {
    reasons.push("invalid_signer_did");
  }
  if (typeof manifest.signature !== "string" || !manifest.signature.trim()) {
    reasons.push("missing_signature");
  }
  if (manifestVersion === 2) {
    // v1.9.0 (Phase 2 bridge): v2 requires explicit alg, non-empty kid, and
    // a complete hybrid Ed25519 + ML-DSA-65 envelope (no silent fallback to v1).
    if (manifest.alg !== RELEASE_MANIFEST_HYBRID_ALG) {
      reasons.push("invalid_alg");
    }
    if (typeof manifest.kid !== "string" || !manifest.kid.trim()) {
      reasons.push("missing_kid");
    }
    const pqc = manifest.pqc;
    if (
      !pqc ||
      typeof pqc !== "object" ||
      Array.isArray(pqc) ||
      pqc.alg !== RELEASE_MANIFEST_HYBRID_ALG ||
      typeof pqc.mlDsa65 !== "string" ||
      !pqc.mlDsa65.trim() ||
      typeof pqc.mlDsa65PublicKey !== "string" ||
      !pqc.mlDsa65PublicKey.trim()
    ) {
      reasons.push("invalid_pqc_envelope");
    }
  } else if (manifest.pqc !== undefined && manifest.pqc !== null) {
    // v0.9.0 PQC (v1): sobre hibrido opcional. Si existe, su forma debe ser exacta:
    // alg "ed25519+ml-dsa-65" + firma ML-DSA-65 + clave publica. Un sobre
    // hibrido malformado invalida el manifest (fail-closed, nunca downgrade).
    const pqc = manifest.pqc;
    if (
      !pqc ||
      typeof pqc !== "object" ||
      Array.isArray(pqc) ||
      pqc.alg !== RELEASE_MANIFEST_HYBRID_ALG ||
      typeof pqc.mlDsa65 !== "string" ||
      !pqc.mlDsa65.trim() ||
      typeof pqc.mlDsa65PublicKey !== "string" ||
      !pqc.mlDsa65PublicKey.trim()
    ) {
      reasons.push("invalid_pqc_envelope");
    }
  }
  return { valid: reasons.length === 0, reasons };
}

/**
 * Verifies the Ed25519 signature of a release manifest against a list of
 * trusted signer DIDs (official plugin signing DIDs by default, extensible
 * for forks). Returns { valid, reason, signerDid }.
 *
 * v0.9.0 PQC: this module is zero-deps (it ships to satellite sites inside
 * corePaths), so it NEVER imports @noble/post-quantum. When a manifest
 * declares a hybrid envelope (`pqc`), the ML-DSA-65 half is verified through
 * the injected `options.verifyMlDsa65(payloadBytes, mlDsa65B64u,
 * mlDsa65PublicKeyB64u) => boolean | null` callback (node-side callers in
 * scripts/ build it from @noble/post-quantum). No verifier injected, or a
 * null result => fail-closed "pqc_unavailable"; false => invalid signature.
 *
 * v0.13.0 pinning: with `options.expectedMlDsa65PublicKeyB64u` (the trust
 * anchor's pinned ML-DSA-65 key, see resolveReleaseMlDsa65Pin) the manifest
 * MUST declare that exact key and the signature is verified against it. A
 * manifest without `pqc`, or with a substituted key, is rejected: otherwise a
 * CRQC that breaks Ed25519 could re-sign with its own ML-DSA-65 key.
 *
 * v1.9.0 dual v1 | v2: dispatches strictly by schema/schemaVersion without
 * silent fallback. v2 ("portaless-release-manifest/v2") requires non-empty
 * `kid`, explicit `alg` ("ed25519+ml-dsa-65"), and BOTH valid Ed25519 and
 * ML-DSA-65 signatures over the canonical payload (which binds schema, alg,
 * kid, signerDid, pqc.alg, pqc.mlDsa65PublicKey, and release metadata).
 */
export async function verifyReleaseManifestSignature(
  manifest,
  trustedDids = OFFICIAL_PLUGIN_SIGNING_DIDS,
  options = {}
) {
  const signerDid =
    manifest && typeof manifest.signerDid === "string" ? manifest.signerDid.trim() : "";
  if (!signerDid) {
    return { valid: false, reason: "missing_signer_did", signerDid: null };
  }
  const manifestVersion = resolveReleaseManifestVersion(manifest);
  if (manifestVersion === null) {
    return { valid: false, reason: "unsupported_schema_version", signerDid };
  }
  if (manifestVersion === 2) {
    if (manifest.alg !== RELEASE_MANIFEST_HYBRID_ALG) {
      return { valid: false, reason: "invalid_alg", signerDid };
    }
    if (typeof manifest.kid !== "string" || !manifest.kid.trim()) {
      return { valid: false, reason: "missing_kid", signerDid };
    }
    if (!manifest.pqc || typeof manifest.pqc !== "object" || Array.isArray(manifest.pqc)) {
      return { valid: false, reason: "pqc_envelope_incomplete", signerDid };
    }
  }
  const trusted = new Set(trustedDids ?? OFFICIAL_PLUGIN_SIGNING_DIDS);
  if (!trusted.has(signerDid)) {
    return { valid: false, reason: "untrusted_signer_did", signerDid };
  }
  if (typeof manifest.signature !== "string" || !manifest.signature.trim()) {
    return { valid: false, reason: "missing_signature", signerDid };
  }
  let ok = false;
  let payloadBytes = null;
  try {
    payloadBytes = new TextEncoder().encode(canonicalReleaseManifestPayload(manifest));
    ok = await verifyEd25519Signature(signerDid, payloadBytes, manifest.signature);
  } catch {
    ok = false;
  }
  if (!ok) {
    return { valid: false, reason: "invalid_ed25519_signature", signerDid };
  }
  // v0.9.0 PQC: si el manifest declara sobre hibrido (o es v2, donde es
  // obligatorio), la mitad ML-DSA-65 tambien debe verificar sobre el MISMO
  // payload canonico (que incluye schema, alg, kid y pqc.mlDsa65PublicKey).
  // Fail-closed: verificador PQC no disponible o firma invalida => rechaza.
  const pinnedMlDsa65 =
    typeof options.expectedMlDsa65PublicKeyB64u === "string" &&
    options.expectedMlDsa65PublicKeyB64u.trim()
      ? options.expectedMlDsa65PublicKeyB64u.trim()
      : null;
  // v0.13.0 pinning: un trust anchor con clave PQC configurada exige sobre
  // hibrido. Sin el, el manifest solo-Ed25519 seria aceptable para un CRQC.
  if (pinnedMlDsa65 && (manifest.pqc === undefined || manifest.pqc === null)) {
    return { valid: false, reason: "pqc_pin_missing_envelope", signerDid };
  }

  if (manifestVersion === 2 || (manifest.pqc !== undefined && manifest.pqc !== null)) {
    const pqc = manifest.pqc;
    if (
      !pqc ||
      typeof pqc !== "object" ||
      Array.isArray(pqc) ||
      pqc.alg !== RELEASE_MANIFEST_HYBRID_ALG ||
      typeof pqc.mlDsa65 !== "string" ||
      !pqc.mlDsa65.trim() ||
      typeof pqc.mlDsa65PublicKey !== "string" ||
      !pqc.mlDsa65PublicKey.trim()
    ) {
      return { valid: false, reason: "pqc_envelope_incomplete", signerDid };
    }
    if (pinnedMlDsa65 && pqc.mlDsa65PublicKey.trim() !== pinnedMlDsa65) {
      return { valid: false, reason: "pqc_pinned_key_mismatch", signerDid };
    }
    const verifier = options.verifyMlDsa65;
    if (typeof verifier !== "function") {
      return { valid: false, reason: "pqc_unavailable", signerDid };
    }
    let pqcOk;
    try {
      pqcOk = await verifier(payloadBytes, pqc.mlDsa65, pinnedMlDsa65 ?? pqc.mlDsa65PublicKey);
    } catch {
      pqcOk = false;
    }
    if (pqcOk === null || pqcOk === undefined) {
      return { valid: false, reason: "pqc_unavailable", signerDid };
    }
    if (pqcOk !== true) {
      return { valid: false, reason: "pqc_ml_dsa65_invalid", signerDid };
    }
  }
  return { valid: true, reason: "ok", signerDid };
}

/**
 * Verifies a downloaded tarball against the signed manifest: SHA-256 in
 * constant time + exact byte length. Must run BEFORE decompressing or
 * writing any file to the target site.
 */
export async function verifyTarballIntegrity(bytes, manifest) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const actualSha256 = await sha256Hex(view);
  const expected = String(manifest?.tarballSha256 ?? "").toLowerCase();
  if (!timingSafeEqualHex(actualSha256, expected)) {
    return { valid: false, reason: "sha256_mismatch", actualSha256 };
  }
  if (view.byteLength !== manifest?.sizeBytes) {
    return { valid: false, reason: "size_mismatch", actualBytes: view.byteLength, expectedBytes: manifest?.sizeBytes };
  }
  return { valid: true, reason: "ok", actualSha256 };
}

// ---------------------------------------------------------------------------
// U2 — hard byte cap on remote downloads (Content-Length pre-check plus
// streaming byte counter; never an unbounded arrayBuffer()).
// ---------------------------------------------------------------------------

/**
 * Reads a fetch Response body with a strict byte limit.
 * 1. If Content-Length is present and exceeds maxBytes, aborts without
 *    reading the body.
 * 2. Otherwise reads the stream chunk by chunk, counting bytes; if the
 *    running total exceeds maxBytes, cancels the reader and throws.
 * Returns a single Uint8Array only when within the limit.
 */
function formatByteLimit(limit) {
  if (limit % (1024 * 1024) === 0) return `${limit / (1024 * 1024)} MB`;
  if (limit % 1024 === 0) return `${limit / 1024} KB`;
  return `${limit} bytes`;
}

export async function readResponseWithByteLimit(response, maxBytes, { label = "response" } = {}) {
  if (!response || typeof response !== "object") {
    throw new Error(`${label}: invalid response`);
  }
  const limit = Number.isInteger(maxBytes) && maxBytes > 0 ? maxBytes : MAX_TARBALL_BYTES;
  const humanLimit = formatByteLimit(limit);
  const contentLengthHeader = response.headers?.get?.("content-length");
  const contentLength = contentLengthHeader === null || contentLengthHeader === undefined
    ? NaN
    : Number(contentLengthHeader);
  if (Number.isFinite(contentLength) && contentLength > limit) {
    try { await response.body?.cancel?.(); } catch { /* best effort */ }
    throw new Error(
      `${label} exceeds maximum allowed size of ${humanLimit} (Content-Length: ${contentLength})`
    );
  }
  if (!response.body || typeof response.body.getReader !== "function") {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > limit) {
      throw new Error(`${label} exceeds maximum allowed size of ${humanLimit} (body: ${buf.byteLength})`);
    }
    return buf;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > limit) {
          try { await reader.cancel(); } catch { /* best effort */ }
          throw new Error(
            `${label} exceeds maximum allowed size of ${humanLimit} (streamed ${total} bytes)`
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* best effort */ }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
