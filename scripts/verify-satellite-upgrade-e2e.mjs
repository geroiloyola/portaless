#!/usr/bin/env node
// Gate (e) (M-14): Synthetic legacy satellite E2E upgrade verification.
//
// Constructs a legacy satellite checkout with:
//   - Custom user posts & pages under site-profiles/starter/
//   - Legacy core-manifest.json (no packages/pqc-crypto/, no scripts/pqc-ml-dsa-impl.mjs)
//   - Sentinel .github/workflows/deploy-pages.yml, package.json, package-lock.json
//   - NO packages/pqc-crypto/ and NO scripts/pqc-ml-dsa-impl.mjs on disk
//
// Packs current HEAD/working tree into a release tarball, signs a real
// release-manifest.json with an ephemeral Ed25519 key pair, executes
// `runUpgradeCli` against the legacy satellite, and asserts fail-closed:
//   1. packages/pqc-crypto/ and scripts/pqc-ml-dsa-impl.mjs WERE installed.
//   2. userOwnedPaths (site-profiles/starter/, package.json, package-lock.json,
//      .github/**) remained byte-for-byte intact.
//   3. `PORTALESS_SITE_PROFILE=starter npm run build` passes inside the upgraded satellite.
//   4. Every static import in `functions/**/*.js` resolves cleanly inside the upgraded satellite.

import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runUpgradeCli } from "./upgrade-core.mjs";
import {
  DEFAULT_UPSTREAM_REPO,
  loadSigningKeyFromEnv,
  signReleaseManifest,
} from "./sign-release-manifest.mjs";
import { extractSpecifiers } from "./check-architecture-boundaries.mjs";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function sha256File(filePath) {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function copyIfExists(srcRel, dstRoot) {
  const src = path.join(REPO_ROOT, srcRel);
  if (!fs.existsSync(src)) return;
  const dst = path.join(dstRoot, srcRel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true });
}

function walkJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJsFiles(full, out);
    else if (entry.isFile() && /\.(?:js|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function packWorkingTreeTarball(tarballPath, tag) {
  // Pack the repository working tree (excluding .git, node_modules, dist, .astro, tmp)
  // under a single top-level prefix directory (just like GitHub's archive tarball).
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "portaless-gate-e-pack-"));
  const prefixName = `portaless-${tag.replace(/^v/, "")}`;
  const prefixDir = path.join(stageDir, prefixName);
  fs.mkdirSync(prefixDir, { recursive: true });

  const EXCLUDED_TOP = new Set([
    ".git",
    "node_modules",
    "dist",
    ".astro",
    "coverage",
    "playwright-report",
    "test-results",
  ]);

  try {
    for (const entry of fs.readdirSync(REPO_ROOT, { withFileTypes: true })) {
      if (EXCLUDED_TOP.has(entry.name)) continue;
      if (entry.name.endsWith(".url.json")) continue;
      const src = path.join(REPO_ROOT, entry.name);
      const dst = path.join(prefixDir, entry.name);
      fs.cpSync(src, dst, {
        recursive: true,
        filter: (p) => {
          const base = path.basename(p);
          return base !== "node_modules" && base !== ".git" && base !== "dist";
        },
      });
    }
    execFileSync("tar", ["-czf", tarballPath, "-C", stageDir, prefixName], { stdio: "pipe" });
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

export async function runSatelliteUpgradeE2e({
  reuseNodeModules = false,
  stdout = (line) => console.log(line),
} = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  const headManifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "core-manifest.json"), "utf8"));
  const targetTag = `v${pkg.version}`;

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "portaless-satellite-gate-e-"));
  const satDir = path.join(tmpRoot, "satellite");
  const tarballPath = path.join(tmpRoot, `${targetTag}.tar.gz`);

  try {
    // 1. Construct synthetic legacy satellite
    fs.mkdirSync(satDir, { recursive: true });
    for (const baseItem of [
      "package.json",
      "package-lock.json",
      "astro.config.mjs",
      "tsconfig.json",
      "src",
      "docs",
      "spec",
      "public",
      "packages",
      "functions",
      "scripts",
    ]) {
      copyIfExists(baseItem, satDir);
    }

    // Remove pqc-crypto and pqc-ml-dsa-impl to simulate a pre-v2.3.2 legacy satellite
    fs.rmSync(path.join(satDir, "packages/pqc-crypto"), { recursive: true, force: true });
    fs.rmSync(path.join(satDir, "scripts/pqc-ml-dsa-impl.mjs"), { force: true });

    // Create custom user-owned site-profiles/starter/ content + .github workflow sentinel
    fs.mkdirSync(path.join(satDir, "site-profiles/starter/posts"), { recursive: true });
    fs.mkdirSync(path.join(satDir, "site-profiles/starter/pages"), { recursive: true });
    fs.mkdirSync(path.join(satDir, ".github/workflows"), { recursive: true });

    const customHome = JSON.stringify(
      {
        version: "0.1",
        slug: "home",
        title: "Legacy Satellite Custom Home",
        description: "Owned by satellite operator and must survive core upgrade.",
        theme: "portaless-nocturno",
        root: [
          {
            id: "sat-hero",
            type: "Hero",
            props: { title: "Legacy Satellite", subtitle: "Custom operator home page" },
          },
        ],
      },
      null,
      2
    ) + "\n";
    const customPage = JSON.stringify(
      {
        version: "0.1",
        slug: "operator-about",
        title: "Operator About Page",
        description: "Custom page owned by operator.",
        theme: "portaless-nocturno",
        root: [{ id: "about-p", type: "Paragraph", props: { text: "Must stay intact." } }],
      },
      null,
      2
    ) + "\n";
    const customPost = [
      "---",
      'title: "My Custom Satellite Post"',
      'description: "User-owned post in site-profiles/starter/posts/"',
      "pubDate: 2026-12-01",
      "lang: en",
      "---",
      "",
      "This operator post MUST survive upgrade-core untouched.",
      "",
    ].join("\n");
    const sentinelWorkflow = "name: Satellite Custom Deploy\non: workflow_dispatch\n";

    fs.writeFileSync(path.join(satDir, "site-profiles/starter/home.json"), customHome, "utf8");
    fs.writeFileSync(path.join(satDir, "site-profiles/starter/pages/operator-about.json"), customPage, "utf8");
    fs.writeFileSync(path.join(satDir, "site-profiles/starter/posts/my-custom-post.md"), customPost, "utf8");
    fs.writeFileSync(path.join(satDir, ".github/workflows/deploy-pages.yml"), sentinelWorkflow, "utf8");

    // Legacy core-manifest.json (v2.3.0, before M-14 expanded corePaths)
    const legacyManifest = {
      schema: "portaless-core-manifest/v1",
      upstreamRepo: DEFAULT_UPSTREAM_REPO,
      appliedVersion: "2.3.0",
      corePaths: headManifest.corePaths.filter(
        (p) => p !== "packages/" && p !== "packages/pqc-crypto/" && p !== "scripts/" && p !== "scripts/pqc-ml-dsa-impl.mjs"
      ),
      userOwnedPaths: headManifest.userOwnedPaths,
    };
    fs.writeFileSync(
      path.join(satDir, "core-manifest.json"),
      JSON.stringify(legacyManifest, null, 2) + "\n",
      "utf8"
    );

    if (fs.existsSync(path.join(satDir, "packages/pqc-crypto"))) {
      throw new Error("Precondition failed: packages/pqc-crypto must not exist before upgrade");
    }
    if (fs.existsSync(path.join(satDir, "scripts/pqc-ml-dsa-impl.mjs"))) {
      throw new Error("Precondition failed: scripts/pqc-ml-dsa-impl.mjs must not exist before upgrade");
    }

    const protectedFiles = [
      "site-profiles/starter/home.json",
      "site-profiles/starter/pages/operator-about.json",
      "site-profiles/starter/posts/my-custom-post.md",
      "package.json",
      "package-lock.json",
      ".github/workflows/deploy-pages.yml",
    ];
    const hashesBefore = Object.fromEntries(
      protectedFiles.map((rel) => [rel, sha256File(path.join(satDir, rel))])
    );

    // 2. Pack HEAD/working tree tarball & sign release-manifest.json with ephemeral Ed25519 key
    packWorkingTreeTarball(tarballPath, targetTag);
    const { privateKey } = generateKeyPairSync("ed25519");
    const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const signingKey = loadSigningKeyFromEnv(pem);
    const signedManifest = await signReleaseManifest({
      tag: targetTag,
      tarball: tarballPath,
      repo: DEFAULT_UPSTREAM_REPO,
      signingKey,
    });
    const tarballBytes = fs.readFileSync(tarballPath);
    const manifestJson = JSON.stringify(signedManifest, null, 2) + "\n";

    // Mock fetchImpl serving only the signed manifest and packed tarball for targetTag
    const mockFetch = async (url) => {
      const s = String(url);
      if (s.endsWith(`/releases/download/${encodeURIComponent(targetTag)}/release-manifest.json`)) {
        return new Response(manifestJson, { status: 200, headers: { "content-type": "application/json" } });
      }
      if (s.endsWith(`/archive/refs/tags/${encodeURIComponent(targetTag)}.tar.gz`)) {
        return new Response(tarballBytes, {
          status: 200,
          headers: { "content-length": String(tarballBytes.byteLength) },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    // 3. Execute real signed upgrade via runUpgradeCli
    const upgradeLogs = [];
    const upgradeRes = await runUpgradeCli(
      ["--version", targetTag, "--target", satDir, "--trusted-did", signingKey.did, "--json"],
      {
        fetchImpl: mockFetch,
        stdout: (line) => upgradeLogs.push(line),
        stderr: (line) => upgradeLogs.push(line),
        env: {},
      }
    );
    if (upgradeRes.exitCode !== 0 || !upgradeRes.summary?.ok || upgradeRes.summary?.verified !== true) {
      throw new Error(`Satellite upgrade failed: ${upgradeRes.error ?? upgradeLogs.join("\n")}`);
    }
    stdout(
      `[gate-e] Signed upgrade PASS (tag=${targetTag}, created=${upgradeRes.summary.toCreate.length}, updated=${upgradeRes.summary.toUpdate.length})`
    );

    // 4. Verify new core assets installed
    for (const requiredCore of [
      "packages/pqc-crypto/package.json",
      "packages/pqc-crypto/src/index.ts",
      "scripts/pqc-ml-dsa-impl.mjs",
      "SPEC-PIN.json",
      "schema.sql",
    ]) {
      if (!fs.existsSync(path.join(satDir, requiredCore))) {
        throw new Error(`Gate (e) FAIL: expected upgraded core file missing: ${requiredCore}`);
      }
    }
    stdout("[gate-e] Verified packages/pqc-crypto/ and scripts/pqc-ml-dsa-impl.mjs installed.");

    // 5. Verify userOwnedPaths & forbidden supply-chain paths remained byte-for-byte intact
    for (const rel of protectedFiles) {
      const afterHash = sha256File(path.join(satDir, rel));
      if (afterHash !== hashesBefore[rel]) {
        throw new Error(`Gate (e) FAIL: protected file was modified during upgrade: ${rel}`);
      }
    }
    stdout("[gate-e] Verified site-profiles/starter/, package.json, package-lock.json, and .github/** intact.");

    // 6. Install dependencies (or link repo node_modules in offline local test) and run `npm run build`
    if (reuseNodeModules && fs.existsSync(path.join(REPO_ROOT, "node_modules"))) {
      fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(satDir, "node_modules"), "dir");
    } else {
      execFileSync("npm", ["ci", "--no-audit", "--no-fund"], {
        cwd: satDir,
        stdio: "inherit",
      });
    }

    execFileSync("npm", ["run", "build"], {
      cwd: satDir,
      stdio: "inherit",
      env: { ...process.env, PORTALESS_SITE_PROFILE: "starter" },
    });
    for (const expectedOut of [
      "dist/index.html",
      "dist/blog/my-custom-post/index.html",
      "dist/pages/operator-about/index.html",
    ]) {
      if (!fs.existsSync(path.join(satDir, expectedOut))) {
        throw new Error(`Gate (e) FAIL: expected built operator route missing: ${expectedOut}`);
      }
    }
    stdout("[gate-e] Verified `PORTALESS_SITE_PROFILE=starter npm run build` PASS (operator routes rendered).");

    // 7. Verify every static import in functions/**/*.js resolves cleanly inside upgraded satellite
    const fnFiles = walkJsFiles(path.join(satDir, "functions"));
    let checkedImports = 0;
    const unresolved = [];
    for (const file of fnFiles) {
      const source = fs.readFileSync(file, "utf8");
      const specs = extractSpecifiers(source);
      for (const { specifier } of specs) {
        if (!specifier || specifier.startsWith("node:")) continue;
        checkedImports += 1;
        if (specifier.startsWith(".") || specifier.startsWith("/")) {
          const base = path.resolve(path.dirname(file), specifier);
          const candidates = [base, `${base}.js`, `${base}.mjs`, `${base}.ts`, path.join(base, "index.js"), path.join(base, "index.ts")];
          if (!candidates.some((c) => fs.existsSync(c))) {
            unresolved.push(`${path.relative(satDir, file)} -> ${specifier}`);
          }
          continue;
        }
        // Package / workspace specifier: verify resolution from the upgraded satellite
        try {
          import.meta.resolve(specifier, pathToFileURL(file).href);
        } catch (err) {
          unresolved.push(`${path.relative(satDir, file)} -> ${specifier} (${err?.code || err?.message})`);
        }
      }
    }
    if (unresolved.length > 0) {
      throw new Error(`Gate (e) FAIL: unresolved imports in functions/:\n  - ${unresolved.join("\n  - ")}`);
    }
    stdout(`[gate-e] Verified ${checkedImports} imports across ${fnFiles.length} functions/ files resolve cleanly.`);

    return {
      ok: true,
      targetTag,
      createdCount: upgradeRes.summary.toCreate.length,
      updatedCount: upgradeRes.summary.toUpdate.length,
      checkedImports,
      functionsFiles: fnFiles.length,
    };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const reuse = process.argv.includes("--reuse-node-modules");
  runSatelliteUpgradeE2e({ reuseNodeModules: reuse })
    .then((res) => {
      console.log(`[gate-e] PASS: ${JSON.stringify(res)}`);
    })
    .catch((err) => {
      console.error(`[gate-e] FAIL: ${err?.message || err}`);
      process.exit(1);
    });
}
