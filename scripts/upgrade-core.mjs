#!/usr/bin/env node
// Portaless Core Upgrade CLI (atomic, fail-closed, preserves userOwnedPaths).
// Usage:
//   node scripts/upgrade-core.mjs --source <dir> [--target <dir>] [--dry-run] [--json]
//   node scripts/upgrade-core.mjs --version <tag|latest> [--target <dir>] [--dry-run] [--json]
//                                          [--trusted-did <did:key:...>]... [--allow-unsigned]
//
// U1 (supply-chain): remote upgrades verify a signed release-manifest.json
// (Ed25519/did:key, official plugin signing DIDs by default) plus SHA-256 and
// exact size of the tarball BEFORE decompressing or writing any file.
// U2 (anti-DoS): tarball downloads are hard-capped at 50 MB (Content-Length
// pre-check + streaming byte counter; never an unbounded arrayBuffer()).

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_RELEASE_MANIFEST_BYTES,
  MAX_TARBALL_BYTES,
  OFFICIAL_PLUGIN_SIGNING_DIDS,
  isSafeRelativePath,
  isUserOwnedPath,
  isValidReleaseTag,
  planCoreUpgrade,
  readResponseWithByteLimit,
  resolveAppliedVersion,
  resolveReleaseMlDsa65Pin,
  validateReleaseManifestShape,
  verifyReleaseManifestSignature,
  verifyTarballIntegrity,
} from "../src/lib/core-upgrade-core.mjs";
import { sha256Hex } from "../src/lib/ed25519-signing-core.mjs";

const UPSTREAM_REPO = "geroiloyola/portaless";

/**
 * v0.9.0 PQC: verificador ML-DSA-65 perezoso para manifests híbridos. El
 * updater es zero-deps (arranca en checkouts sin node_modules): el adaptador
 * scripts/pqc-ml-dsa-impl.mjs solo se carga si existe junto al script o si
 * PORTALESS_PQC_ML_DSA_IMPL apunta a uno. Sin adaptador => null => el core
 * rechaza un manifest híbrido de forma cerrada ("pqc_unavailable").
 */
export async function makeMlDsa65VerifierLazy() {
  const href = process.env.PORTALESS_PQC_ML_DSA_IMPL
    ? process.env.PORTALESS_PQC_ML_DSA_IMPL
    : new URL("./pqc-ml-dsa-impl.mjs", import.meta.url).href;
  let impl;
  try {
    impl = await import(href);
  } catch {
    return null;
  }
  if (typeof impl.verifyMlDsa65B64u !== "function") return null;
  return async (payloadBytes, mlDsa65B64u, mlDsa65PublicKeyB64u) =>
    impl.verifyMlDsa65B64u(payloadBytes, mlDsa65B64u, mlDsa65PublicKeyB64u);
}

function parseArgs(argv) {
  const opts = {
    source: "",
    version: "",
    target: process.cwd(),
    dryRun: false,
    json: false,
    allowUnsigned: false,
    trustedDids: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--allow-unsigned") opts.allowUnsigned = true;
    else if (arg === "--source") opts.source = argv[++i] ?? "";
    else if (arg === "--version") opts.version = argv[++i] ?? "";
    else if (arg === "--target") opts.target = argv[++i] ?? "";
    else if (arg === "--trusted-did") {
      const did = argv[++i] ?? "";
      if (!did.startsWith("did:key:z")) throw new Error(`Invalid --trusted-did (expected did:key:z...): ${did}`);
      opts.trustedDids.push(did);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/upgrade-core.mjs [--source <dir> | --version <tag|latest>] [--target <dir>] [--dry-run] [--json] [--trusted-did <did:key:...>]... [--allow-unsigned]"
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function assertInsideRoot(rootReal, targetPath) {
  const resolved = path.resolve(targetPath);
  if (resolved !== rootReal && !resolved.startsWith(rootReal + path.sep)) {
    throw new Error(`Path escapes root boundary: ${targetPath}`);
  }
}

function collectFilesSafe(rootDir) {
  const rootReal = fs.realpathSync(rootDir);
  const files = {};

  function walk(currentDir, prefix) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "dist") continue;
      const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (!isSafeRelativePath(relPath)) {
        throw new Error(`Unsafe relative path encountered: ${relPath}`);
      }
      const fullPath = path.join(currentDir, entry.name);
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        const real = fs.realpathSync(fullPath);
        assertInsideRoot(rootReal, real);
        // Never copy or follow symlinks across core upgrade boundaries.
        continue;
      }
      assertInsideRoot(rootReal, fs.realpathSync(fullPath));
      if (stat.isDirectory()) {
        walk(fullPath, relPath);
      } else if (stat.isFile()) {
        files[relPath] = fs.readFileSync(fullPath);
      }
    }
  }

  walk(rootReal, "");
  return files;
}

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

export async function fetchReleaseTag(
  versionArg,
  { fetchImpl = fetch, env = process.env, repo = UPSTREAM_REPO } = {}
) {
  if (versionArg && versionArg !== "latest") {
    if (!isValidReleaseTag(versionArg)) {
      throw new Error(`Invalid release tag: ${versionArg}`);
    }
    return versionArg;
  }
  const token = (env?.GITHUB_TOKEN || env?.GH_TOKEN || "").trim();
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": "portaless-core-updater",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers,
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 403 || res.status === 429) {
    const webRes = await fetchImpl(`https://github.com/${repo}/releases/latest`, {
      headers: { "user-agent": "portaless-core-updater" },
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    const targetUrl = webRes.headers?.get?.("location") || webRes.url || "";
    const match = /\/releases\/tag\/([^/?#]+)/.exec(targetUrl);
    const fallbackTag = match ? decodeURIComponent(match[1]).trim() : "";
    if (isValidReleaseTag(fallbackTag)) {
      return fallbackTag;
    }
    throw new Error(`Failed to fetch latest release metadata (HTTP ${res.status})`);
  }
  if (!res.ok) {
    throw new Error(`Failed to fetch latest release metadata (HTTP ${res.status})`);
  }
  const data = await res.json();
  const tag = typeof data?.tag_name === "string" ? data.tag_name.trim() : "";
  if (!isValidReleaseTag(tag)) {
    throw new Error(`Upstream returned invalid release tag: ${tag}`);
  }
  return tag;
}

/**
 * U1: downloads release-manifest.json for a tag (hard-capped at 64 KB).
 * Returns null on 404 (unsigned release), throws on other errors.
 */
export async function fetchReleaseManifest({
  tag,
  repo = UPSTREAM_REPO,
  fetchImpl = fetch,
  token = "",
  maxBytes = MAX_RELEASE_MANIFEST_BYTES,
}) {
  const url = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/release-manifest.json`;
  const headers = {
    accept: "application/json",
    "user-agent": "portaless-core-updater",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(10000) });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Failed to download release-manifest.json for ${tag} (HTTP ${res.status})`);
  }
  const bytes = await readResponseWithByteLimit(res, maxBytes, { label: "release-manifest.json" });
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error(`release-manifest.json for ${tag} is not valid JSON`);
  }
}

/**
 * U1+U2: downloads and verifies a remote release artifact, fail-closed.
 * Order of operations (nothing is written to the target site here):
 *   1. release-manifest.json (<= 64 KB) — required unless --allow-unsigned.
 *   2. Shape check (repo/tag), signer DID trust check, Ed25519 signature.
 *   3. Tarball download hard-capped at MAX_TARBALL_BYTES (U2: Content-Length
 *      pre-check + streaming counter).
 *   4. SHA-256 + exact size of the tarball vs the signed manifest — BEFORE
 *      any decompression or file write.
 * Returns { tarballBytes, manifest, verified, signerDid, tarballSha256, warnings }.
 */
export async function downloadVerifiedReleaseArtifact({
  tag,
  repo = UPSTREAM_REPO,
  fetchImpl = fetch,
  env = process.env,
  trustedDids = [],
  allowUnsigned = false,
  maxTarballBytes = MAX_TARBALL_BYTES,
}) {
  if (!isValidReleaseTag(tag)) {
    throw new Error(`Invalid release tag: ${tag}`);
  }
  const token = (env?.GITHUB_TOKEN || env?.GH_TOKEN || "").trim();
  const warnings = [];

  let manifest = null;
  try {
    manifest = await fetchReleaseManifest({ tag, repo, fetchImpl, token });
  } catch (err) {
    if (!allowUnsigned) throw err;
    warnings.push(`release-manifest.json unavailable (${err?.message || err})`);
  }

  let verified = false;
  let signerDid = null;
  if (manifest) {
    const shape = validateReleaseManifestShape(manifest, { repo, tag });
    if (!shape.valid) {
      if (!allowUnsigned) {
        throw new Error(`release-manifest.json for ${tag} failed validation: ${shape.reasons.join(", ")}`);
      }
      warnings.push(`release-manifest.json invalid shape: ${shape.reasons.join(", ")}`);
    } else {
      const trusted = trustedDids.length > 0 ? trustedDids : OFFICIAL_PLUGIN_SIGNING_DIDS;
      // v0.13.0: si este nodo tiene un trust anchor con clave ML-DSA-65 para el
      // firmante (PORTALESS_PQC_KEY_PINS / PORTALESS_RELEASE_MLDSA65_PIN), el
      // manifest debe declarar esa clave y verificarse contra ella.
      const pinnedMlDsa65 = resolveReleaseMlDsa65Pin(env ?? {}, manifest.signerDid);
      const sig = await verifyReleaseManifestSignature(manifest, trusted, {
        verifyMlDsa65: manifest.pqc ? await makeMlDsa65VerifierLazy() : undefined,
        expectedMlDsa65PublicKeyB64u: pinnedMlDsa65,
      });
      if (!sig.valid) {
        if (!allowUnsigned) {
          throw new Error(
            `release-manifest.json signature verification failed: ${sig.reason} (signerDid=${sig.signerDid ?? "none"})`
          );
        }
        warnings.push(`release-manifest.json signature invalid: ${sig.reason} (signerDid=${sig.signerDid ?? "none"})`);
      } else {
        verified = true;
        signerDid = sig.signerDid;
      }
    }
  } else if (!allowUnsigned) {
    throw new Error(
      `release-manifest.json not found for ${tag} in ${repo} releases (fail-closed; use --allow-unsigned to override)`
    );
  } else {
    warnings.push(`release-manifest.json not found for ${tag}; continuing UNSIGNED`);
  }

  const tarballUrl = `https://github.com/${repo}/archive/refs/tags/${encodeURIComponent(tag)}.tar.gz`;
  const res = await fetchImpl(tarballUrl, {
    headers: { "user-agent": "portaless-core-updater" },
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) {
    throw new Error(`Failed to download release archive ${tag} (HTTP ${res.status})`);
  }
  const bytes = await readResponseWithByteLimit(res, maxTarballBytes, { label: "Tarball" });
  const tarballSha256 = await sha256Hex(bytes);

  if (verified && manifest) {
    const integrity = await verifyTarballIntegrity(bytes, manifest);
    if (!integrity.valid) {
      throw new Error(
        `Tarball integrity check failed for ${tag}: ${integrity.reason} (fail-closed; nothing was written)`
      );
    }
  }

  return {
    tarballBytes: Buffer.from(bytes),
    manifest,
    verified,
    signerDid,
    tarballSha256,
    warnings,
  };
}

const FORBIDDEN_ROOT_PATHS = Object.freeze(["package.json", "package-lock.json"]);

/**
 * Hard supply-chain / pre-PR RCE invariant (M-14):
 * An automated core upgrade MUST NEVER write to `.github/**`, `package.json`,
 * or `package-lock.json` from a remote sourceManifest or tarball.
 */
export function isForbiddenUpgradePath(relPath) {
  if (typeof relPath !== "string") return true;
  const norm = relPath.trim().replace(/^\.\//, "");
  if (!norm) return true;
  if (norm === ".github" || norm.startsWith(".github/")) return true;
  if (FORBIDDEN_ROOT_PATHS.includes(norm)) return true;
  return false;
}

/**
 * Checks whether a `corePaths` pattern from a remote manifest could match or
 * target `.github/**`, `package.json`, or `package-lock.json` (fail-closed).
 */
export function isForbiddenCorePathPattern(rawPattern) {
  if (typeof rawPattern !== "string") return true;
  const norm = rawPattern.trim().replace(/^\.\//, "");
  if (!norm) return true;
  if (isForbiddenUpgradePath(norm)) return true;
  if (norm.startsWith(".github")) return true;
  if (norm.includes("*")) {
    const escaped = norm.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
    const re = new RegExp(`^${escaped}$`);
    const probePaths = [
      ".github/workflows/pwn.yml",
      ".github/dependabot.yml",
      "package.json",
      "package-lock.json",
    ];
    if (probePaths.some((probe) => re.test(probe))) return true;
  }
  return false;
}

/**
 * Compares root `package.json` dependency/override sections between target and
 * upstream source so operators get an informative advisory for manual review
 * without ever auto-mutating `package.json` or `package-lock.json`.
 */
export function detectPackageDependencyDiffs(targetPkg, sourcePkg) {
  if (!targetPkg || typeof targetPkg !== "object" || !sourcePkg || typeof sourcePkg !== "object") {
    return [];
  }
  const sections = ["dependencies", "devDependencies", "optionalDependencies", "overrides"];
  const advisories = [];
  for (const section of sections) {
    const cur =
      targetPkg[section] && typeof targetPkg[section] === "object" && !Array.isArray(targetPkg[section])
        ? targetPkg[section]
        : {};
    const up =
      sourcePkg[section] && typeof sourcePkg[section] === "object" && !Array.isArray(sourcePkg[section])
        ? sourcePkg[section]
        : {};
    const names = Array.from(new Set([...Object.keys(cur), ...Object.keys(up)])).sort();
    for (const name of names) {
      const curVal = cur[name];
      const upVal = up[name];
      const curSer = curVal === undefined ? null : typeof curVal === "string" ? curVal : JSON.stringify(curVal);
      const upSer = upVal === undefined ? null : typeof upVal === "string" ? upVal : JSON.stringify(upVal);
      if (curSer === upSer) continue;
      advisories.push({
        section,
        name,
        change: curSer === null ? "added" : upSer === null ? "removed" : "updated",
        current: curSer,
        upstream: upSer,
      });
    }
  }
  return advisories;
}

export function mergeManifests(targetManifest, sourceManifest) {
  if (sourceManifest && Array.isArray(sourceManifest.corePaths)) {
    for (const pattern of sourceManifest.corePaths) {
      if (isForbiddenCorePathPattern(pattern)) {
        throw new Error(
          `Forbidden corePath rejected in sourceManifest (pre-PR RCE guard): "${pattern}" cannot target .github/**, package.json, or package-lock.json.`
        );
      }
    }
  }
  const base = sourceManifest || targetManifest;
  if (!base || base.schema !== "portaless-core-manifest/v1") {
    throw new Error("Missing or invalid core-manifest.json (expected portaless-core-manifest/v1).");
  }
  const corePaths = Array.isArray(base.corePaths) ? base.corePaths : [];
  for (const pattern of corePaths) {
    if (isForbiddenCorePathPattern(pattern)) {
      throw new Error(
        `Forbidden corePath rejected in merged manifest (pre-PR RCE guard): "${pattern}" cannot target .github/**, package.json, or package-lock.json.`
      );
    }
  }
  const mergedUser = Array.from(
    new Set([...(base.userOwnedPaths || []), ...(targetManifest?.userOwnedPaths || [])])
  );
  return {
    schema: "portaless-core-manifest/v1",
    upstreamRepo: base.upstreamRepo || UPSTREAM_REPO,
    appliedVersion: base.appliedVersion || targetManifest?.appliedVersion || "0.0.0",
    corePaths,
    userOwnedPaths: mergedUser,
  };
}

function writeFileSafely(targetRootReal, relPath, bytes) {
  if (!isSafeRelativePath(relPath)) {
    throw new Error(`Refusing unsafe path: ${relPath}`);
  }
  if (isForbiddenUpgradePath(relPath)) {
    throw new Error(`Invariant violation: refusing to write forbidden supply-chain path ${relPath}`);
  }
  const destPath = path.resolve(targetRootReal, relPath);
  assertInsideRoot(targetRootReal, destPath);
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  if (fs.existsSync(destPath) && fs.lstatSync(destPath).isSymbolicLink()) {
    throw new Error(`Refusing to overwrite symlink at target: ${relPath}`);
  }
  // Verify parent directory realpath has not escaped root via symlink.
  assertInsideRoot(targetRootReal, fs.realpathSync(path.dirname(destPath)));
  fs.writeFileSync(destPath, bytes);
}

/**
 * Injectable CLI core: deps = { stdout, stderr, fetchImpl, env }.
 * Returns { exitCode, summary? , error? } instead of calling process.exit,
 * so tests can assert fail-closed exit codes without touching a real site.
 */
export async function runUpgradeCli(argv, deps = {}) {
  const stdout = deps.stdout ?? ((line) => console.log(line));
  const stderr = deps.stderr ?? ((line) => console.error(line));
  const fetchImpl = deps.fetchImpl ?? fetch;
  const env = deps.env ?? process.env;

  let tempDir = null;
  try {
    const opts = parseArgs(argv);
    const targetDir = path.resolve(opts.target);
    if (!fs.existsSync(targetDir)) {
      throw new Error(`Target directory does not exist: ${targetDir}`);
    }
    const targetRootReal = fs.realpathSync(targetDir);

    let sourceDir = opts.source ? path.resolve(opts.source) : "";
    let resolvedTag = "";
    let verification = null;

    if (!sourceDir) {
      const versionArg = opts.version || "latest";
      resolvedTag = await fetchReleaseTag(versionArg, { fetchImpl, env, repo: UPSTREAM_REPO });
      const artifact = await downloadVerifiedReleaseArtifact({
        tag: resolvedTag,
        repo: UPSTREAM_REPO,
        fetchImpl,
        env,
        trustedDids: opts.trustedDids,
        allowUnsigned: opts.allowUnsigned,
      });
      for (const warning of artifact.warnings) {
        stderr(`[portaless:upgrade] WARNING: ${warning}`);
      }
      if (opts.allowUnsigned && !artifact.verified) {
        stderr(
          "[portaless:upgrade] WARNING: --allow-unsigned is active; the release artifact was NOT verified (verified=false)."
        );
      }
      // Only now (after signature + integrity checks) write to the temp dir
      // and decompress. The target site is still untouched.
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "portaless-upgrade-"));
      const tgzPath = path.join(tempDir, "upstream.tar.gz");
      fs.writeFileSync(tgzPath, artifact.tarballBytes);
      const extractDir = path.join(tempDir, "upstream");
      fs.mkdirSync(extractDir, { recursive: true });
      execFileSync("tar", ["-xzf", tgzPath, "-C", extractDir, "--strip-components=1"], {
        stdio: "pipe",
      });
      sourceDir = extractDir;
      verification = {
        verified: artifact.verified,
        signerDid: artifact.signerDid,
        tarballSha256: artifact.tarballSha256,
      };
    }

    if (!fs.existsSync(sourceDir)) {
      throw new Error(`Source directory does not exist: ${sourceDir}`);
    }

    const sourceManifest = readJsonIfExists(path.join(sourceDir, "core-manifest.json"));
    const targetManifest = readJsonIfExists(path.join(targetRootReal, "core-manifest.json"));
    const manifest = mergeManifests(targetManifest, sourceManifest);

    const sourcePkg = readJsonIfExists(path.join(sourceDir, "package.json"));
    const targetPkg = readJsonIfExists(path.join(targetRootReal, "package.json"));
    const dependencyAdvisories = detectPackageDependencyDiffs(targetPkg, sourcePkg);
    const appliedVersion = resolveAppliedVersion({
      resolvedTag,
      sourcePkgVersion: sourcePkg?.version,
      manifestVersion: manifest.appliedVersion,
    });

    const sourceFiles = collectFilesSafe(sourceDir);
    const targetFiles = collectFilesSafe(targetRootReal);

    const plan = planCoreUpgrade({ sourceFiles, targetFiles, manifest });
    const filesToWrite = [...plan.toCreate, ...plan.toUpdate];

    // Hard fail-closed pre-write check across the entire planned write set.
    for (const relPath of filesToWrite) {
      if (isForbiddenUpgradePath(relPath)) {
        throw new Error(`Invariant violation: refusing to write forbidden supply-chain path ${relPath}`);
      }
      if (isUserOwnedPath(relPath, manifest)) {
        throw new Error(`Invariant violation: attempted write to user-owned path ${relPath}`);
      }
    }

    if (!opts.dryRun) {
      for (const relPath of filesToWrite) {
        if (relPath === "core-manifest.json") continue;
        writeFileSafely(targetRootReal, relPath, sourceFiles[relPath]);
      }
      const nextManifest = {
        ...manifest,
        appliedVersion,
      };
      writeFileSafely(
        targetRootReal,
        "core-manifest.json",
        Buffer.from(JSON.stringify(nextManifest, null, 2) + "\n", "utf8")
      );
    }

    const summary = {
      ok: true,
      dryRun: opts.dryRun,
      appliedVersion,
      verified: verification ? verification.verified : null,
      signerDid: verification ? verification.signerDid : null,
      tarballSha256: verification ? verification.tarballSha256 : null,
      toCreate: plan.toCreate,
      toUpdate: plan.toUpdate,
      skippedUserOwned: plan.skippedUserOwned,
      unchangedCount: plan.unchanged.length,
      dependencyAdvisories,
    };

    if (opts.json) {
      stdout(JSON.stringify(summary, null, 2));
    } else {
      const modeLabel = opts.dryRun ? "[DRY RUN]" : "[APPLIED]";
      const verifiedLabel =
        verification == null
          ? ""
          : verification.verified
            ? ` verified(signer=${verification.signerDid})`
            : " UNVERIFIED";
      stdout(
        `${modeLabel} Portaless Core v${appliedVersion}${verifiedLabel}: ${plan.toCreate.length} created, ${plan.toUpdate.length} updated, ${plan.skippedUserOwned.length} user-owned preserved, ${plan.unchanged.length} unchanged.`
      );
      if (dependencyAdvisories.length > 0) {
        stdout(
          `[ADVISORY] package.json / package-lock.json are NEVER auto-written (supply-chain guard). Review ${dependencyAdvisories.length} upstream dependency/override difference(s) manually:`
        );
        for (const adv of dependencyAdvisories) {
          stdout(
            `  - [${adv.section}] ${adv.name}: ${adv.change} (${adv.current ?? "(none)"} -> ${adv.upstream ?? "(none)"})`
          );
        }
      }
    }
    return { exitCode: 0, summary };
  } catch (err) {
    stderr(`[portaless:upgrade] ERROR: ${err?.message || err}`);
    return { exitCode: 1, error: err?.message || String(err) };
  } finally {
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  runUpgradeCli(process.argv.slice(2)).then((result) => {
    if (result.exitCode !== 0) process.exit(result.exitCode);
  });
}
