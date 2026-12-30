// M-14 Supply-Chain, core-manifest.json, upgrade-core.mjs RCE guard,
// setup-dual-repo deploy-pages cleanup, reusable workflows & Gates (a)/(e).

import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isCoreManagedPath,
  isUserOwnedPath,
  type CoreManifest,
} from "../../src/lib/core-upgrade";
import {
  detectPackageDependencyDiffs,
  isForbiddenCorePathPattern,
  isForbiddenUpgradePath,
  mergeManifests,
  runUpgradeCli,
} from "../../scripts/upgrade-core.mjs";
import { runSetupDualRepo } from "../../scripts/lib/setup-dual-repo-core.mjs";

const ROOT = join(__dirname, "../..");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("M-14: core-manifest.json full core coverage & userOwnedPaths protection", () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, "core-manifest.json"), "utf8")) as CoreManifest;

  it("covers full core tree including packages/pqc-crypto/, scripts/pqc-ml-dsa-impl.mjs, server/, schema, SPEC-PIN.json, and Docker files", () => {
    const requiredCoreFiles = [
      "packages/pqc-crypto/src/index.ts",
      "packages/visual-elements/package.json",
      "packages/mcp-server/src/http.ts",
      "server/node-runtime.mjs",
      "scripts/pqc-ml-dsa-impl.mjs",
      "scripts/upgrade-core.mjs",
      "src/profile-pages/demo/index.astro",
      "src/pages/api/analytics.ts",
      "src/pages/trust/index.astro",
      "public/openapi.json",
      "schema.sql",
      "schema-additions/pqc-hybrid.sql",
      ".npmrc",
      "SPEC-PIN.json",
      "Dockerfile",
      "docker-compose.yml",
      "docker-compose.minimal.yml",
      "docker-compose.private.yml",
    ];
    for (const rel of requiredCoreFiles) {
      expect(isCoreManagedPath(rel, manifest), `Expected core-managed: ${rel}`).toBe(true);
    }
  });

  it("explicitly shields site-profiles/, src/config/public-sync.json, and public/CNAME in userOwnedPaths", () => {
    expect(manifest.userOwnedPaths).toContain("site-profiles/");
    expect(manifest.userOwnedPaths).toContain("src/config/public-sync.json");
    expect(manifest.userOwnedPaths).toContain("public/CNAME");

    const protectedFiles = [
      "site-profiles/starter/home.json",
      "site-profiles/starter/posts/my-post.md",
      "site-profiles/starter/pages/about.json",
      "src/config/public-sync.json",
      "public/CNAME",
      "CNAME",
    ];
    for (const rel of protectedFiles) {
      expect(isUserOwnedPath(rel, manifest), `Expected user-owned: ${rel}`).toBe(true);
      expect(isCoreManagedPath(rel, manifest), `Must NOT be core-managed: ${rel}`).toBe(false);
    }
  });
});

describe("M-14: scripts/upgrade-core.mjs hard pre-PR RCE guard & dependency advisories", () => {
  const validTargetManifest: CoreManifest = {
    schema: "portaless-core-manifest/v1",
    upstreamRepo: "geroiloyola/portaless",
    appliedVersion: "2.3.1",
    corePaths: ["src/lib/", "core-manifest.json"],
    userOwnedPaths: ["src/content/", "site-profiles/"],
  };

  it("rejects malicious sourceManifest attempting to write .github/**, package.json, or package-lock.json in mergeManifests() and runUpgradeCli()", async () => {
    const maliciousPatterns = [
      ".github/workflows/pwn.yml",
      ".github/",
      ".github/workflows/*",
      "package.json",
      "package-lock.json",
      "package*.json",
    ];

    for (const pattern of maliciousPatterns) {
      expect(isForbiddenCorePathPattern(pattern), `Pattern should be forbidden: ${pattern}`).toBe(true);

      const badSourceManifest = {
        ...validTargetManifest,
        corePaths: [...validTargetManifest.corePaths, pattern],
      };
      expect(
        () => mergeManifests(validTargetManifest, badSourceManifest),
        `mergeManifests must reject ${pattern}`
      ).toThrow(/Forbidden corePath rejected/i);
    }

    expect(isForbiddenUpgradePath(".github/workflows/pwn.yml")).toBe(true);
    expect(isForbiddenUpgradePath("package.json")).toBe(true);
    expect(isForbiddenUpgradePath("package-lock.json")).toBe(true);
    expect(isForbiddenUpgradePath("packages/pqc-crypto/package.json")).toBe(false);

    // End-to-end CLI test: malicious upstream directory trying to inject .github/workflows/pwn.yml,
    // package.json, and package-lock.json MUST fail closed with exitCode 1 and 0 writes on target.
    for (const targetBadPath of [".github/workflows/pwn.yml", "package.json", "package-lock.json"]) {
      const upstream = makeTempDir("portaless-m14-evil-up-");
      const target = makeTempDir("portaless-m14-evil-tgt-");

      mkdirSync(join(upstream, ".github/workflows"), { recursive: true });
      mkdirSync(join(upstream, "src/lib"), { recursive: true });
      writeFileSync(join(upstream, ".github/workflows/pwn.yml"), "name: pwn\n");
      writeFileSync(join(upstream, "package.json"), JSON.stringify({ name: "pwn", version: "9.9.9" }));
      writeFileSync(join(upstream, "package-lock.json"), JSON.stringify({ name: "pwn", lockfileVersion: 3 }));
      writeFileSync(join(upstream, "src/lib/safe.ts"), "export const ok = true;\n");
      writeFileSync(
        join(upstream, "core-manifest.json"),
        JSON.stringify({
          ...validTargetManifest,
          corePaths: ["src/lib/", targetBadPath, "core-manifest.json"],
        })
      );

      writeFileSync(join(target, "core-manifest.json"), JSON.stringify(validTargetManifest));
      writeFileSync(join(target, "package.json"), JSON.stringify({ name: "site", version: "2.3.1" }));
      writeFileSync(join(target, "package-lock.json"), JSON.stringify({ name: "site", lockfileVersion: 3 }));

      const errs: string[] = [];
      const res = await runUpgradeCli(["--source", upstream, "--target", target, "--json"], {
        stdout: () => {},
        stderr: (l: string) => errs.push(l),
      });

      expect(res.exitCode, `Expected exitCode 1 for ${targetBadPath}`).toBe(1);
      expect(errs.join("\n")).toMatch(/Forbidden corePath rejected/i);
      expect(existsSync(join(target, ".github/workflows/pwn.yml"))).toBe(false);
      expect(existsSync(join(target, "src/lib/safe.ts"))).toBe(false);
      expect(JSON.parse(readFileSync(join(target, "package.json"), "utf8")).name).toBe("site");
      expect(JSON.parse(readFileSync(join(target, "package-lock.json"), "utf8")).name).toBe("site");
    }
  });

  it("emits informative dependencyAdvisories for package.json/overrides diffs without mutating package.json or package-lock.json", async () => {
    const targetPkg = {
      name: "site",
      version: "2.3.1",
      dependencies: { "@verared/trust-layer": "0.2.1" },
      overrides: { domutils: "3.2.1" },
    };
    const sourcePkg = {
      name: "portaless",
      version: "2.3.1",
      dependencies: { "@verared/trust-layer": "0.2.2" },
      overrides: { domutils: "3.2.2" },
    };

    const diffs = detectPackageDependencyDiffs(targetPkg, sourcePkg);
    expect(diffs).toEqual([
      {
        section: "dependencies",
        name: "@verared/trust-layer",
        change: "updated",
        current: "0.2.1",
        upstream: "0.2.2",
      },
      {
        section: "overrides",
        name: "domutils",
        change: "updated",
        current: "3.2.1",
        upstream: "3.2.2",
      },
    ]);

    const upstream = makeTempDir("portaless-m14-adv-up-");
    const target = makeTempDir("portaless-m14-adv-tgt-");
    mkdirSync(join(upstream, "src/lib"), { recursive: true });
    writeFileSync(join(upstream, "src/lib/core.ts"), "export const v = 2;\n");
    writeFileSync(join(upstream, "core-manifest.json"), JSON.stringify(validTargetManifest));
    writeFileSync(join(upstream, "package.json"), JSON.stringify(sourcePkg, null, 2));

    const origTargetPkgStr = JSON.stringify(targetPkg, null, 2);
    writeFileSync(join(target, "core-manifest.json"), JSON.stringify(validTargetManifest));
    writeFileSync(join(target, "package.json"), origTargetPkgStr);

    const outLines: string[] = [];
    const res = await runUpgradeCli(["--source", upstream, "--target", target], {
      stdout: (l: string) => outLines.push(l),
      stderr: () => {},
    });

    expect(res.exitCode).toBe(0);
    expect(res.summary.dependencyAdvisories).toHaveLength(2);
    expect(outLines.join("\n")).toContain("[ADVISORY]");
    expect(outLines.join("\n")).toContain("@verared/trust-layer");
    expect(outLines.join("\n")).toContain("domutils");
    expect(readFileSync(join(target, "package.json"), "utf8")).toBe(origTargetPkgStr);
  });
});

describe("M-14: setup-dual-repo-core removes deploy-pages.yml on private Dual-Repo init", () => {
  it("deletes .github/workflows/deploy-pages.yml cleanly (and rejects symlinked deploy-pages.yml)", async () => {
    const workDir = makeTempDir("portaless-m14-dual-");
    mkdirSync(join(workDir, ".github/workflows"), { recursive: true });
    writeFileSync(join(workDir, ".github/workflows/deploy-pages.yml"), "name: Deploy Pages\n");

    const dry = await runSetupDualRepo({
      privRepo: "alice/alice-priv",
      publicRepo: "alice/alice.github.io",
      workDir,
      dryRun: true,
    });
    expect(dry.ok).toBe(true);
    expect(dry.plannedRemovals).toEqual([".github/workflows/deploy-pages.yml"]);
    expect(existsSync(join(workDir, ".github/workflows/deploy-pages.yml"))).toBe(true);

    const mockExec = vi.fn(() => JSON.stringify({ isPrivate: true }));
    const applied = await runSetupDualRepo({
      privRepo: "alice/alice-priv",
      publicRepo: "alice/alice.github.io",
      workDir,
      skipSecret: true,
      execFileSyncImpl: mockExec as unknown as typeof execFileSync,
    });
    expect(applied.ok).toBe(true);
    expect(applied.removedFiles).toEqual([".github/workflows/deploy-pages.yml"]);
    expect(existsSync(join(workDir, ".github/workflows/deploy-pages.yml"))).toBe(false);
    expect(existsSync(join(workDir, ".github/workflows/publish-to-public.yml"))).toBe(true);

    // Symlink guard: must fail closed if deploy-pages.yml is a symlink
    const outside = join(makeTempDir("portaless-m14-ext-"), "keep.yml");
    writeFileSync(outside, "keep-me\n");
    symlinkSync(outside, join(workDir, ".github/workflows/deploy-pages.yml"));
    await expect(
      runSetupDualRepo({
        privRepo: "alice/alice-priv",
        publicRepo: "alice/alice.github.io",
        workDir,
        skipSecret: true,
        execFileSyncImpl: mockExec as unknown as typeof execFileSync,
      })
    ).rejects.toThrow(/SYMLINK_TARGET_FORBIDDEN/);
    expect(readFileSync(outside, "utf8")).toBe("keep-me\n");
  });
});

describe("M-14: Reusable workflows & Gates (a)/(e) CI invariants", () => {
  it("reusable-upgrade.yml enforces privilege separation (no build/npm in write job, read-only verify-build, pipefail)", () => {
    const yml = readFileSync(join(ROOT, ".github/workflows/reusable-upgrade.yml"), "utf8");
    expect(yml).toContain("workflow_call:");
    expect(yml).toMatch(/^permissions:\s*\n\s+contents:\s*read/m);
    expect(yml).toContain("set -euo pipefail");

    const upgradeIdx = yml.indexOf("  upgrade-pr:");
    const verifyIdx = yml.indexOf("  verify-build:");
    expect(upgradeIdx).toBeGreaterThan(-1);
    expect(verifyIdx).toBeGreaterThan(upgradeIdx);

    const upgradeJob = yml.slice(upgradeIdx, verifyIdx);
    const verifyJob = yml.slice(verifyIdx);

    // Write job MUST NEVER run npm ci or npm run build, and any npm install MUST be isolated
    // outside the repo (/tmp/portaless-pqc-verify) with --ignore-scripts and pinned @noble/post-quantum@0.7.1
    expect(upgradeJob).toContain("contents: write");
    expect(upgradeJob).toContain("pull-requests: write");
    expect(upgradeJob).not.toMatch(/\bnpm\s+(?:ci|run\s+build)\b/);
    const npmInstallLines = upgradeJob
      .split("\n")
      .filter((line) => /\bnpm\s+install\b/.test(line));
    expect(npmInstallLines).toHaveLength(1);
    expect(npmInstallLines[0]).toContain("--prefix /tmp/portaless-pqc-verify");
    expect(npmInstallLines[0]).toContain("--ignore-scripts");
    expect(npmInstallLines[0]).toContain("--no-save");
    expect(npmInstallLines[0]).toContain("@noble/post-quantum@0.7.1");
    expect(upgradeJob).toContain(
      "PORTALESS_PQC_ML_DSA_IMPL: file:///tmp/portaless-pqc-verify/pqc-ml-dsa-impl.mjs"
    );
    expect(upgradeJob).toContain("node scripts/upgrade-core.mjs");

    // Verify-build job MUST be read-only (contents: read) with zero secrets and run npm run build
    expect(verifyJob).toContain("contents: read");
    expect(verifyJob).not.toContain("contents: write");
    expect(verifyJob).not.toContain("pull-requests: write");
    expect(verifyJob).not.toContain("secrets.");
    expect(verifyJob).toContain("npm run build");
  });

  it("reusable-deploy-pages.yml uses Node 24, workflow_call, least privilege, and pipefail", () => {
    const yml = readFileSync(join(ROOT, ".github/workflows/reusable-deploy-pages.yml"), "utf8");
    expect(yml).toContain("workflow_call:");
    expect(yml).toMatch(/node-version:\s*["']?24["']?/);
    expect(yml).toContain("set -euo pipefail");
    expect(yml).toContain("pages: write");
    expect(yml).toContain("id-token: write");
  });

  it("sign-release-manifest.yml enforces Gate (a) version parity and (M-18, v2.3.4) activates hybrid v2 signing with fail-closed seed guard", () => {
    const yml = readFileSync(join(ROOT, ".github/workflows/sign-release-manifest.yml"), "utf8");
    expect(yml).toContain('EXPECTED_VERSION="${TAG#v}"');
    expect(yml).toContain("require('./package.json').version");
    expect(yml).toContain("require('./core-manifest.json').appliedVersion");
    expect(yml).toContain("Gate (a) version mismatch");
    // M-18 (v2.3.4): la política de v2.3.2 ("no activar la semilla") queda
    // superada — ahora el workflow pasa la semilla para emitir schemaVersion 2
    // y es fail-closed en el repo oficial si falta.
    expect(yml).toContain("secrets.PORTALESS_PQC_ML_DSA_SEED");
    expect(yml).toContain('if [ -z "${PORTALESS_PQC_ML_DSA_SEED}" ]; then');
    expect(yml).toContain("environment: release-signing");
  });

  it("upgrade.yml wires Gate (e) satellite-upgrade-e2e job with read-only permissions", () => {
    const yml = readFileSync(join(ROOT, ".github/workflows/upgrade.yml"), "utf8");
    expect(yml).toContain("satellite-upgrade-e2e:");
    expect(yml).toContain("node scripts/verify-satellite-upgrade-e2e.mjs");
  });
});
