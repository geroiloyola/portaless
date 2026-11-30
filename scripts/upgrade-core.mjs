#!/usr/bin/env node
// Portaless Core Upgrade CLI (atomic, fail-closed, preserves userOwnedPaths).
// Usage:
//   node scripts/upgrade-core.mjs --source <dir> [--target <dir>] [--dry-run] [--json]
//   node scripts/upgrade-core.mjs --version <tag|latest> [--target <dir>] [--dry-run] [--json]

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  isSafeRelativePath,
  isUserOwnedPath,
  isValidReleaseTag,
  planCoreUpgrade,
  resolveAppliedVersion,
} from "../src/lib/core-upgrade-core.mjs";

const UPSTREAM_REPO = "geroiloyola/portaless";

function parseArgs(argv) {
  const opts = {
    source: "",
    version: "",
    target: process.cwd(),
    dryRun: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--source") opts.source = argv[++i] ?? "";
    else if (arg === "--version") opts.version = argv[++i] ?? "";
    else if (arg === "--target") opts.target = argv[++i] ?? "";
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/upgrade-core.mjs [--source <dir> | --version <tag|latest>] [--target <dir>] [--dry-run] [--json]"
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

async function downloadTarball(tag, destDir) {
  if (!isValidReleaseTag(tag)) {
    throw new Error(`Invalid release tag: ${tag}`);
  }
  const url = `https://github.com/${UPSTREAM_REPO}/archive/refs/tags/${encodeURIComponent(tag)}.tar.gz`;
  const res = await fetch(url, {
    headers: { "user-agent": "portaless-core-updater" },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    throw new Error(`Failed to download release archive ${tag} (HTTP ${res.status})`);
  }
  const tgzPath = path.join(destDir, "upstream.tar.gz");
  const extractDir = path.join(destDir, "upstream");
  fs.mkdirSync(extractDir, { recursive: true });
  fs.writeFileSync(tgzPath, Buffer.from(await res.arrayBuffer()));
  execFileSync("tar", ["-xzf", tgzPath, "-C", extractDir, "--strip-components=1"], {
    stdio: "pipe",
  });
  return extractDir;
}

function mergeManifests(targetManifest, sourceManifest) {
  const base = sourceManifest || targetManifest;
  if (!base || base.schema !== "portaless-core-manifest/v1") {
    throw new Error("Missing or invalid core-manifest.json (expected portaless-core-manifest/v1).");
  }
  const mergedUser = Array.from(
    new Set([...(base.userOwnedPaths || []), ...(targetManifest?.userOwnedPaths || [])])
  );
  return {
    schema: "portaless-core-manifest/v1",
    upstreamRepo: base.upstreamRepo || UPSTREAM_REPO,
    appliedVersion: base.appliedVersion || targetManifest?.appliedVersion || "0.0.0",
    corePaths: Array.isArray(base.corePaths) ? base.corePaths : [],
    userOwnedPaths: mergedUser,
  };
}

function writeFileSafely(targetRootReal, relPath, bytes) {
  if (!isSafeRelativePath(relPath)) {
    throw new Error(`Refusing unsafe path: ${relPath}`);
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

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targetDir = path.resolve(opts.target);
  if (!fs.existsSync(targetDir)) {
    throw new Error(`Target directory does not exist: ${targetDir}`);
  }
  const targetRootReal = fs.realpathSync(targetDir);

  let tempDir = null;
  let sourceDir = opts.source ? path.resolve(opts.source) : "";
  let resolvedTag = "";

  try {
    if (!sourceDir) {
      const versionArg = opts.version || "latest";
      resolvedTag = await fetchReleaseTag(versionArg);
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "portaless-upgrade-"));
      sourceDir = await downloadTarball(resolvedTag, tempDir);
    }

    if (!fs.existsSync(sourceDir)) {
      throw new Error(`Source directory does not exist: ${sourceDir}`);
    }

    const sourceManifest = readJsonIfExists(path.join(sourceDir, "core-manifest.json"));
    const targetManifest = readJsonIfExists(path.join(targetRootReal, "core-manifest.json"));
    const manifest = mergeManifests(targetManifest, sourceManifest);

    const sourcePkg = readJsonIfExists(path.join(sourceDir, "package.json"));
    const appliedVersion = resolveAppliedVersion({
      resolvedTag,
      sourcePkgVersion: sourcePkg?.version,
      manifestVersion: manifest.appliedVersion,
    });

    const sourceFiles = collectFilesSafe(sourceDir);
    const targetFiles = collectFilesSafe(targetRootReal);

    const plan = planCoreUpgrade({ sourceFiles, targetFiles, manifest });
    const filesToWrite = [...plan.toCreate, ...plan.toUpdate];

    if (!opts.dryRun) {
      for (const relPath of filesToWrite) {
        if (isUserOwnedPath(relPath, manifest)) {
          throw new Error(`Invariant violation: attempted write to user-owned path ${relPath}`);
        }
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
      toCreate: plan.toCreate,
      toUpdate: plan.toUpdate,
      skippedUserOwned: plan.skippedUserOwned,
      unchangedCount: plan.unchanged.length,
    };

    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      const modeLabel = opts.dryRun ? "[DRY RUN]" : "[APPLIED]";
      console.log(
        `${modeLabel} Portaless Core v${appliedVersion}: ${plan.toCreate.length} created, ${plan.toUpdate.length} updated, ${plan.skippedUserOwned.length} user-owned preserved, ${plan.unchanged.length} unchanged.`
      );
    }
  } finally {
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((err) => {
    console.error(`[portaless:upgrade] ERROR: ${err?.message || err}`);
    process.exit(1);
  });
}
