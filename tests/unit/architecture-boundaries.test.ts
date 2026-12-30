import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, test } from "vitest";
import {
  analyzeTree,
  extractSpecifiers,
  findCycles,
  formatMarkdownSummary,
} from "../../scripts/check-architecture-boundaries.mjs";

const tempDirs: string[] = [];

function makeTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "portaless-boundaries-"));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

// M-11 (Ola 4 PR-1): SPEC-PIN.json es SSOT de 3 ejes independientes
// (spec / stack / time). Helpers de fixtures para la nueva forma.
const CORPUS_DIGEST = "wNQ9gG2BPs8JO1wPsiPgoz265juDT-TCjuGMbTzSYXA";
const SPEC_COMMIT = "d6089f58924f53b1244734cdfbf234409f789726";
const STACK_COMMIT = "8fb6c4cbed6934b6d7e675be70e8cf7ac0c72628";
const TIME_COMMIT = "b8ad0f52840cec829adff56702af2496c088e36b";
const NOTICE_TEXT = "Portaless NOTICE — third-party attributions (test fixture).\n";
const SHA512_FAKE = "sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==";

function makeAxesPin(opts: {
  specVersion: string;
  specTag: string;
  specCommit?: string;
  tarball: { filename: string; sha256: string; releaseUrl: string };
  stackVersion: string;
  stackTag: string;
  stackPackages: Record<string, string>;
  timeVersion: string;
  timeTag?: string;
  v2?: unknown;
}) {
  return {
    spec: {
      repository: "https://github.com/verared/vera-trust-spec",
      package: "@verared/spec",
      version: opts.specVersion,
      tag: opts.specTag,
      commit: opts.specCommit ?? SPEC_COMMIT,
      tarball: opts.tarball,
      digests: { corpusDigest: CORPUS_DIGEST },
      ...(opts.v2 !== undefined ? { v2: opts.v2 } : {}),
    },
    stack: {
      repository: "https://github.com/verared/vera-trust-stack",
      version: opts.stackVersion,
      tag: opts.stackTag,
      commit: STACK_COMMIT,
      packages: opts.stackPackages,
    },
    time: {
      repository: "https://github.com/verared/gerarion",
      package: "@verared/gerarion-time",
      version: opts.timeVersion,
      tag: opts.timeTag ?? `gerarion-time-v${opts.timeVersion}`,
      commit: TIME_COMMIT,
    },
  };
}

describe("extractSpecifiers", () => {
  test("detects static, type-only, export, dynamic import, and require specifiers while ignoring comments", () => {
    const sample = `
      // import { fake } from "../../sqlite-driver/src/open";
      /*
        export type { AlsoFake } from "../../dashboard/src/x";
        require("../../permissions/src/y");
      */
      import { a } from "@verared/net";
      import type { B } from "../../sqlite-driver/src/open";
      export { c } from "@portaless/auth";
      export type { D } from "../../trust-layer/src/types";
      import "./side-effect.js";
      const dyn = await import("../../deploy-engine/src/draft-filter");
      const req = require("../../dashboard/src/store");
    `;
    const specs = extractSpecifiers(sample).map((s) => s.specifier);
    expect(specs).toEqual([
      "@verared/net",
      "../../sqlite-driver/src/open",
      "@portaless/auth",
      "../../trust-layer/src/types",
      "./side-effect.js",
      "../../deploy-engine/src/draft-filter",
      "../../dashboard/src/store",
    ]);
  });
});

describe("analyzeTree synthetic boundary graphs", () => {
  test("passes cleanly when all imports respect layers and use package entry points", () => {
    const root = makeTempRepo({
      "docs/protocol-apw/tools/check.mjs": `import { readFileSync } from "node:fs";\n`,
      "packages/net/src/index.ts": `export const safeFetch = () => {};\n`,
      "packages/apw-resolver/src/index.ts": `import { safeFetch } from "@verared/net";\nexport { safeFetch };\n`,
      "packages/trust-layer/src/index.ts": `import { safeFetch } from "@verared/net";\nimport { x } from "@verared/apw-resolver";\nexport { safeFetch, x };\n`,
      "packages/plugin-sdk/src/index.ts": `export type Cap = string;\n`,
      "packages/commerce-plugin/src/index.ts": `import type { Cap } from "@portaless/plugin-sdk";\nexport const c: Cap = "content:read";\n`,
      "src/pages/index.astro": `---\nimport { x } from "@portaless/trust-layer";\n---\n`,
    });

    const report = analyzeTree(root);
    expect(report.deepSrcImports.total).toBe(0);
    expect(report.cycles).toEqual([]);
    expect(report.layerViolations.total).toBe(0);
    expect(report.exportReady.ready).toBe(true);
  });

  test("detects cycles, verared->geroiloyola (including type-only), L2->L3, L4->L5, Contracts->code, Extensions->core, and L5 deep src/", () => {
    const root = makeTempRepo({
      "docs/protocol-apw/tools/leak.mjs": `import { x } from "../../../packages/apw-resolver/src/index";\n`,
      "packages/apw-resolver/src/a.ts": `
        import type { Db } from "../../sqlite-driver/src/open";
        import { verify } from "../../trust-layer/src/attest";
      `,
      "packages/trust-layer/src/attest.ts": `
        import { fetchSafe } from "../../apw-resolver/src/safe-fetch";
        import { ddl } from "../../dashboard/src/settings";
      `,
      "packages/mcp-server/src/tool.ts": `
        import { nav } from "../../../src/lib/docs-nav.mjs";
      `,
      "packages/commerce-plugin/src/bridge.ts": `
        import { run } from "../../plugin-sandbox/src/runner";
      `,
      "functions/api/example.js": `
        const mod = require("../../packages/auth/src/service");
      `,
      "src/lib/helper.ts": `
        const lazy = import("../../packages/visual-elements/src/render");
      `,
    });

    const report = analyzeTree(root);
    expect(report.cycles).toEqual([["apw-resolver", "trust-layer"]]);
    expect(report.layerViolations.byType["contracts-to-portaless"]).toBe(1);
    expect(report.layerViolations.byType["verared-to-geroiloyola"]).toBe(2);
    expect(report.layerViolations.byType["l1-to-l2"]).toBe(1);
    expect(report.layerViolations.byType["l4-to-l5"]).toBe(1);
    expect(report.layerViolations.byType["extension-to-core"]).toBe(1);
    expect(report.deepSrcImports.l5).toBe(2);
    expect(report.deepSrcImports.packages).toBe(6);
    expect(report.exportReady.ready).toBe(false);
    expect(report.exportReady.zeroVeraredReverseImports).toBe(false);
  });

  test("findCycles returns deterministic sorted SCCs", () => {
    const adj = new Map([
      ["b", new Set(["a"])],
      ["a", new Set(["b", "c"])],
      ["c", new Set(["d"])],
      ["d", new Set([])],
    ]);
    expect(findCycles(adj)).toEqual([["a", "b"]]);
  });

  test("formatMarkdownSummary renders the metrics and Export-Ready status", () => {
    const root = makeTempRepo({
      "packages/net/src/index.ts": `export const ok = true;\n`,
    });
    const report = analyzeTree(root);
    const md = formatMarkdownSummary(report);
    expect(md).toContain("Architecture Boundaries Gate");
    expect(md).toContain("License boundary violations");
    expect(md).toContain("Export-Ready (Wave 1 -> Wave 2)");
    expect(md).toContain("**READY**");
  });

  test("detects license mismatches and missing LICENSE files across org boundaries", () => {
    const root = makeTempRepo({
      "package.json": JSON.stringify({ name: "root", license: "MIT" }),
      "docs/protocol-apw/package.json": JSON.stringify({ name: "spec", license: "Apache-2.0" }),
      "packages/plugin-sdk/package.json": JSON.stringify({ name: "@portaless/plugin-sdk", license: "AGPL-3.0-or-later" }),
      "packages/net/package.json": JSON.stringify({ name: "@portaless/net", license: "AGPL-3.0-or-later" }),
      "packages/apw-resolver/package.json": JSON.stringify({ name: "@portaless/apw-resolver", license: "Apache-2.0" }),
      "packages/auth/package.json": JSON.stringify({ name: "@portaless/auth", license: "MIT" }),
    });
    const report = analyzeTree(root);
    expect(report.licenseViolations.total).toBe(7);
    expect(report.exportReady.zeroLicenseViolations).toBe(false);
    expect(report.exportReady.ready).toBe(false);
    const reasons = report.licenseViolations.items.map((i) => `${i.file}:${i.reason}`);
    expect(reasons).toContain("package.json:license-mismatch");
    expect(reasons).toContain("docs/protocol-apw/package.json:license-mismatch");
    expect(reasons).toContain("packages/plugin-sdk/package.json:license-mismatch");
    expect(reasons).toContain("packages/net/package.json:license-mismatch");
    expect(reasons).toContain("packages/net/LICENSE:missing-license-file");
    expect(reasons).toContain("packages/apw-resolver/LICENSE:missing-license-file");
    expect(reasons).toContain("packages/auth/package.json:license-mismatch");
  });
});

describe("repository scan and CLI --report / --strict behavior", () => {
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
  const scriptPath = join(repoRoot, "scripts/check-architecture-boundaries.mjs");

  test("scans the real repository without errors and satisfies Export-Ready", () => {
    const report = analyzeTree(repoRoot);
    expect(report.scannedFiles).toBeGreaterThan(100);
    expect(report.layerViolations.byType["contracts-to-portaless"] ?? 0).toBe(0);
    expect(report.layerViolations.total).toBe(0);
    expect(report.cycles).toEqual([]);
    expect(report.deepSrcImports.packages).toBe(0);
    expect(report.deepSrcImports.l5).toBe(0);
    expect(report.deepSrcImports.byTargetOrg.verared).toBe(0);
    expect(report.deepSrcImports.byTargetOrg.geroiloyola).toBe(0);
    expect(report.licenseViolations.total).toBe(0);
    expect(report.exportReady.zeroLicenseViolations).toBe(true);
    expect(report.veraredPinViolations.total).toBe(0);
    expect(report.exportReady.zeroVeraredPinViolations).toBe(true);
    expect(report.exportReady.ready).toBe(true);
  });

  test("CLI --report exits 0 and writes GITHUB_STEP_SUMMARY when configured", () => {
    const dir = makeTempRepo({});
    const summaryPath = join(dir, "summary.md");
    const res = spawnSync(
      process.execPath,
      [scriptPath, "--report"],
      {
        cwd: repoRoot,
        env: { ...process.env, GITHUB_STEP_SUMMARY: summaryPath },
        encoding: "utf8",
      },
    );
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("[check-architecture-boundaries]");
    const summary = readFileSync(summaryPath, "utf8");
    expect(summary).toContain("### Architecture Boundaries Gate");
    expect(summary).toContain("Export-Ready (Wave 1 -> Wave 2)");
  });

  test("CLI --strict exits 0 on the real repository", () => {
    const res = spawnSync(process.execPath, [scriptPath, "--strict"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("license violations: 0");
    expect(res.stdout).toContain("export-ready (Wave 1 -> Wave 2): READY");
  });

  test("CLI --strict exits 1 on a synthetic repo with a deep src/ import", () => {
    const root = makeTempRepo({
      "src/lib/leak.ts": `import { x } from "../../packages/net/src/safe-fetch";\nexport { x };\n`,
    });
    const res = spawnSync(process.execPath, [scriptPath, "--strict", "--root", root], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain("deep packages/*/src/ imports: 1");
    expect(res.stdout).toContain("export-ready (Wave 1 -> Wave 2): NOT READY");
  });

  test("CLI --strict exits 1 on a synthetic repo with a layer/org violation", () => {
    const root = makeTempRepo({
      "packages/trust-layer/src/leak.ts": `import { db } from "@portaless/sqlite-driver";\nexport { db };\n`,
    });
    const res = spawnSync(process.execPath, [scriptPath, "--strict", "--root", root], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain("verared-to-geroiloyola: 1");
    expect(res.stdout).toContain("export-ready (Wave 1 -> Wave 2): NOT READY");
  });

  test("CLI --strict exits 1 on a synthetic repo with a license violation", () => {
    const root = makeTempRepo({
      "packages/net/package.json": JSON.stringify({ name: "@portaless/net", license: "AGPL-3.0-or-later" }),
      "packages/net/src/index.ts": `export const ok = true;\n`,
    });
    const res = spawnSync(process.execPath, [scriptPath, "--strict", "--root", root], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain("license violations: 2");
    expect(res.stdout).toContain("export-ready (Wave 1 -> Wave 2): NOT READY");
  });

  test("CLI --strict exits 1 when packages/plugin-sdk is duplicated locally alongside SPEC-PIN.json", () => {
    const root = makeTempRepo({
      "SPEC-PIN.json": JSON.stringify(
        makeAxesPin({
          specVersion: "0.1.0-draft.1",
          specTag: "v0.1.0-draft.1",
          specCommit: "7787966a38fb08ceb509df295ee814ba93af4dec",
          tarball: {
            filename: "verared-spec-0.1.0-draft.1.tgz",
            sha256: "a7f1580d3690a4cfe1b33b5267c8a98cc199dbd183579ab6b42c0f4418a18ef5",
            releaseUrl: "https://github.com/verared/vera-trust-spec/releases/download/v0.1.0-draft.1/verared-spec-0.1.0-draft.1.tgz",
          },
          stackVersion: "0.1.0-alpha.1",
          stackTag: "v0.1.0-alpha.1",
          stackPackages: {},
          timeVersion: "0.1.0-alpha.1",
        })
      ),
      NOTICE: NOTICE_TEXT,
      "packages/plugin-sdk/package.json": JSON.stringify({ name: "@portaless/plugin-sdk", license: "MIT" }),
      "packages/plugin-sdk/src/index.ts": `export const ok = true;\n`,
    });
    const res = spawnSync(process.execPath, [scriptPath, "--strict", "--root", root], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain("duplicated-plugin-sdk-package");
  });

  test("CLI --strict exits 1 when site-profiles/demo is duplicated locally alongside SPEC-PIN.json", () => {
    const root = makeTempRepo({
      "SPEC-PIN.json": JSON.stringify(
        makeAxesPin({
          specVersion: "0.1.0-draft.1",
          specTag: "v0.1.0-draft.1",
          specCommit: "7787966a38fb08ceb509df295ee814ba93af4dec",
          tarball: {
            filename: "verared-spec-0.1.0-draft.1.tgz",
            sha256: "a7f1580d3690a4cfe1b33b5267c8a98cc199dbd183579ab6b42c0f4418a18ef5",
            releaseUrl: "https://github.com/verared/vera-trust-spec/releases/download/v0.1.0-draft.1/verared-spec-0.1.0-draft.1.tgz",
          },
          stackVersion: "0.1.0-alpha.1",
          stackTag: "v0.1.0-alpha.1",
          stackPackages: {},
          timeVersion: "0.1.0-alpha.1",
        })
      ),
      NOTICE: NOTICE_TEXT,
      "site-profiles/demo/home.json": JSON.stringify({ slug: "home", root: [] }),
    });
    const res = spawnSync(process.execPath, [scriptPath, "--strict", "--root", root], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain("duplicated-demo-templates");
  });

  test("CLI --strict exits 1 when docs/screenshots is reintroduced alongside SPEC-PIN.json", () => {
    const root = makeTempRepo({
      "SPEC-PIN.json": JSON.stringify(
        makeAxesPin({
          specVersion: "0.1.0-draft.1",
          specTag: "v0.1.0-draft.1",
          specCommit: "7787966a38fb08ceb509df295ee814ba93af4dec",
          tarball: {
            filename: "verared-spec-0.1.0-draft.1.tgz",
            sha256: "a7f1580d3690a4cfe1b33b5267c8a98cc199dbd183579ab6b42c0f4418a18ef5",
            releaseUrl: "https://github.com/verared/vera-trust-spec/releases/download/v0.1.0-draft.1/verared-spec-0.1.0-draft.1.tgz",
          },
          stackVersion: "0.1.0-alpha.1",
          stackTag: "v0.1.0-alpha.1",
          stackPackages: {},
          timeVersion: "0.1.0-alpha.1",
        })
      ),
      NOTICE: NOTICE_TEXT,
      "docs/screenshots/demo.png": "fake-png",
    });
    const res = spawnSync(process.execPath, [scriptPath, "--strict", "--root", root], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain("forbidden-docs-screenshots");
  });

  test("CLI --strict accepts @verared/*@0.1.0-rc.1 from registry.npmjs.org with exact version + sha512 and tarballs for spec/sdk/templates", () => {
    const stackPkgs = [
      "@verared/net",
      "@verared/apw",
      "@verared/local-trust",
      "@verared/reputation",
      "@verared/trust-layer",
      "@verared/cloud-images",
      "@verared/identity-atproto",
    ];
    const dependencies: Record<string, string> = {};
    const lockPackages: Record<string, Record<string, string>> = {};
    const stackPackages: Record<string, string> = {};
    for (const name of stackPkgs) {
      const short = name.split("/")[1];
      dependencies[name] = "0.1.0-rc.1";
      stackPackages[name] = "0.1.0-rc.1";
      lockPackages[`node_modules/${name}`] = {
        version: "0.1.0-rc.1",
        resolved: `https://registry.npmjs.org/${name}/-/${short}-0.1.0-rc.1.tgz`,
        integrity: SHA512_FAKE,
      };
    }
    lockPackages["node_modules/@verared/spec"] = {
      version: "0.1.0-draft.1",
      resolved: "https://github.com/verared/vera-trust-spec/releases/download/v0.1.0-draft.1/verared-spec-0.1.0-draft.1.tgz",
      integrity: SHA512_FAKE,
    };
    lockPackages["node_modules/@portaless/plugin-sdk"] = {
      version: "0.1.0",
      resolved: "https://github.com/geroiloyola/portaless-plugin-sdk/releases/download/v0.1.0/portaless-plugin-sdk-0.1.0.tgz",
    };
    lockPackages["node_modules/@portaless/templates"] = {
      version: "0.1.0",
      resolved: "https://github.com/geroiloyola/portaless-templates/releases/download/v0.1.0/portaless-templates-0.1.0.tgz",
    };

    const specPin = JSON.stringify(
      makeAxesPin({
        specVersion: "0.1.0-draft.1",
        specTag: "v0.1.0-draft.1",
        specCommit: "7787966a38fb08ceb509df295ee814ba93af4dec",
        tarball: {
          filename: "verared-spec-0.1.0-draft.1.tgz",
          sha256: "a7f1580d3690a4cfe1b33b5267c8a98cc199dbd183579ab6b42c0f4418a18ef5",
          releaseUrl:
            "https://github.com/verared/vera-trust-spec/releases/download/v0.1.0-draft.1/verared-spec-0.1.0-draft.1.tgz",
        },
        stackVersion: "0.1.0-rc.1",
        stackTag: "v0.1.0-rc.1",
        stackPackages,
        timeVersion: "0.1.0-rc.1",
      })
    );
    const specTarballUrl =
      "https://github.com/verared/vera-trust-spec/releases/download/v0.1.0-draft.1/verared-spec-0.1.0-draft.1.tgz";
    const dependenciesWithSpec: Record<string, string> = {
      ...dependencies,
      "@verared/spec": specTarballUrl,
      "@verared/gerarion-time": "0.1.0-rc.1",
    };
    lockPackages["node_modules/@verared/gerarion-time"] = {
      version: "0.1.0-rc.1",
      resolved: "https://registry.npmjs.org/@verared/gerarion-time/-/gerarion-time-0.1.0-rc.1.tgz",
      integrity: SHA512_FAKE,
    };

    // 1. Valid exact pin + sha512 passes
    const validRoot = makeTempRepo({
      "SPEC-PIN.json": specPin,
      NOTICE: NOTICE_TEXT,
      "package.json": JSON.stringify({ name: "portaless", license: "AGPL-3.0-or-later", dependencies: dependenciesWithSpec }),
      "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: lockPackages }),
    });
    const okRes = spawnSync(process.execPath, [scriptPath, "--strict", "--root", validRoot], { cwd: repoRoot, encoding: "utf8" });
    expect(okRes.status, okRes.stdout).toBe(0);

    // 2. Missing sha512 integrity fails
    const noIntegrityPackages = structuredClone(lockPackages);
    delete noIntegrityPackages["node_modules/@verared/net"].integrity;
    const noIntRoot = makeTempRepo({
      "SPEC-PIN.json": specPin,
      NOTICE: NOTICE_TEXT,
      "package.json": JSON.stringify({ name: "portaless", license: "AGPL-3.0-or-later", dependencies }),
      "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: noIntegrityPackages }),
    });
    const noIntRes = spawnSync(process.execPath, [scriptPath, "--strict", "--root", noIntRoot], { cwd: repoRoot, encoding: "utf8" });
    expect(noIntRes.status).toBe(1);
    expect(noIntRes.stdout).toContain("missing-verared-integrity:@verared/net");

    // 3. Floating range (^ / ~) in package.json fails
    const floatingDeps = { ...dependencies, "@verared/apw": "^0.1.0-rc.1" };
    const floatRoot = makeTempRepo({
      "SPEC-PIN.json": specPin,
      NOTICE: NOTICE_TEXT,
      "package.json": JSON.stringify({ name: "portaless", license: "AGPL-3.0-or-later", dependencies: floatingDeps }),
      "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: lockPackages }),
    });
    const floatRes = spawnSync(process.execPath, [scriptPath, "--strict", "--root", floatRoot], { cwd: repoRoot, encoding: "utf8" });
    expect(floatRes.status).toBe(1);
    expect(floatRes.stdout).toContain("unpinned-verared-version:@verared/apw");

    // 4. @verared/spec from registry.npmjs.org still fails (tarball required)
    const badSpecPackages = structuredClone(lockPackages);
    badSpecPackages["node_modules/@verared/spec"].resolved = "https://registry.npmjs.org/@verared/spec/-/spec-0.1.0-draft.1.tgz";
    const badSpecRoot = makeTempRepo({
      "SPEC-PIN.json": specPin,
      NOTICE: NOTICE_TEXT,
      "package.json": JSON.stringify({ name: "portaless", license: "AGPL-3.0-or-later", dependencies }),
      "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: badSpecPackages }),
    });
    const badSpecRes = spawnSync(process.execPath, [scriptPath, "--strict", "--root", badSpecRoot], { cwd: repoRoot, encoding: "utf8" });
    expect(badSpecRes.status).toBe(1);
    expect(badSpecRes.stdout).toContain("invalid-verared-tarball-source:@verared/spec");
  });

  test("Lote 2.1: @verared/gerarion-time ausente o con caret en package.json falla cerrado", () => {
    const stackPkgNames = [
      "@verared/net",
      "@verared/apw",
      "@verared/local-trust",
      "@verared/reputation",
      "@verared/trust-layer",
      "@verared/cloud-images",
      "@verared/identity-atproto",
    ];
    const stackPackages: Record<string, string> = {};
    for (const n of stackPkgNames) stackPackages[n] = "0.2.0";
    const basePin = makeAxesPin({
      specVersion: "0.2.0",
      specTag: "v0.2.0",
      specCommit: "21e506ad3d4d4e55230a0db234df4afb8d6c7b18",
      tarball: {
        filename: "verared-spec-0.2.0.tgz",
        sha256: "65d03f75055ba09d48eff18c3c049b78b73b2cae94f028f11720dd99d1a27554",
        releaseUrl: "https://github.com/verared/vera-trust-spec/releases/download/v0.2.0/verared-spec-0.2.0.tgz",
      },
      stackVersion: "0.2.0",
      stackTag: "v0.2.0",
      stackPackages,
      timeVersion: "0.2.0",
    });
    const specUrl = basePin.spec.tarball.releaseUrl;
    const baseDeps: Record<string, string> = {
      "@verared/net": "0.2.0",
      "@verared/apw": "0.2.0",
      "@verared/local-trust": "0.2.0",
      "@verared/reputation": "0.2.0",
      "@verared/trust-layer": "0.2.0",
      "@verared/cloud-images": "0.2.0",
      "@verared/identity-atproto": "0.2.0",
      "@verared/spec": specUrl,
    };
    const baseLock: Record<string, Record<string, string>> = {
      "node_modules/@verared/spec": { version: "0.2.0", resolved: specUrl, integrity: SHA512_FAKE },
      "node_modules/@portaless/plugin-sdk": {
        version: "0.1.0",
        resolved: "https://github.com/geroiloyola/portaless-plugin-sdk/releases/download/v0.1.0/portaless-plugin-sdk-0.1.0.tgz",
      },
      "node_modules/@portaless/templates": {
        version: "0.1.0",
        resolved: "https://github.com/geroiloyola/portaless-templates/releases/download/v0.1.0/portaless-templates-0.1.0.tgz",
      },
    };
    for (const name of stackPkgNames) {
      const short = name.split("/")[1];
      baseLock[`node_modules/${name}`] = {
        version: "0.2.0",
        resolved: `https://registry.npmjs.org/${name}/-/${short}-0.2.0.tgz`,
        integrity: SHA512_FAKE,
      };
    }
    const pinJson = JSON.stringify(basePin);

    // 1. Falta @verared/gerarion-time en package.json -> missing-verared-package
    const missingRoot = makeTempRepo({
      "SPEC-PIN.json": pinJson,
      NOTICE: NOTICE_TEXT,
      "package.json": JSON.stringify({ name: "portaless", license: "AGPL-3.0-or-later", dependencies: baseDeps }),
      "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: baseLock }),
    });
    const missingRes = spawnSync(process.execPath, [scriptPath, "--strict", "--root", missingRoot], { cwd: repoRoot, encoding: "utf8" });
    expect(missingRes.status).toBe(1);
    expect(missingRes.stdout).toContain("missing-verared-package:@verared/gerarion-time");

    // 2. Caret ^0.2.0 -> unpinned-verared-version
    const caretRoot = makeTempRepo({
      "SPEC-PIN.json": pinJson,
      NOTICE: NOTICE_TEXT,
      "package.json": JSON.stringify({ name: "portaless", license: "AGPL-3.0-or-later", dependencies: { ...baseDeps, "@verared/gerarion-time": "^0.2.0" } }),
      "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: baseLock }),
    });
    const caretRes = spawnSync(process.execPath, [scriptPath, "--strict", "--root", caretRoot], { cwd: repoRoot, encoding: "utf8" });
    expect(caretRes.status).toBe(1);
    expect(caretRes.stdout).toContain("unpinned-verared-version:@verared/gerarion-time");
  });

  test("Lote 2.1: pin.tarball malformado o releaseUrl discrepante con package.json/lock falla cerrado", () => {
    const goodTarball = {
      filename: "verared-spec-0.2.0.tgz",
      sha256: "65d03f75055ba09d48eff18c3c049b78b73b2cae94f028f11720dd99d1a27554",
      releaseUrl: "https://github.com/verared/vera-trust-spec/releases/download/v0.2.0/verared-spec-0.2.0.tgz",
    };
    const stackPkgNames = [
      "@verared/net",
      "@verared/apw",
      "@verared/local-trust",
      "@verared/reputation",
      "@verared/trust-layer",
      "@verared/cloud-images",
      "@verared/identity-atproto",
    ];
    const stackPackages: Record<string, string> = {};
    for (const n of stackPkgNames) stackPackages[n] = "0.2.0";
    const basePin = makeAxesPin({
      specVersion: "0.2.0",
      specTag: "v0.2.0",
      specCommit: "21e506ad3d4d4e55230a0db234df4afb8d6c7b18",
      tarball: goodTarball,
      stackVersion: "0.2.0",
      stackTag: "v0.2.0",
      stackPackages,
      timeVersion: "0.2.0",
    });
    const specUrl = goodTarball.releaseUrl;
    const deps: Record<string, string> = {
      "@verared/net": "0.2.0",
      "@verared/apw": "0.2.0",
      "@verared/local-trust": "0.2.0",
      "@verared/reputation": "0.2.0",
      "@verared/trust-layer": "0.2.0",
      "@verared/cloud-images": "0.2.0",
      "@verared/identity-atproto": "0.2.0",
      "@verared/gerarion-time": "0.2.0",
      "@verared/spec": specUrl,
    };
    const lockPackages: Record<string, Record<string, string>> = {
      "node_modules/@verared/spec": { version: "0.2.0", resolved: specUrl, integrity: SHA512_FAKE },
      "node_modules/@portaless/plugin-sdk": {
        version: "0.1.0",
        resolved: "https://github.com/geroiloyola/portaless-plugin-sdk/releases/download/v0.1.0/portaless-plugin-sdk-0.1.0.tgz",
      },
      "node_modules/@portaless/templates": {
        version: "0.1.0",
        resolved: "https://github.com/geroiloyola/portaless-templates/releases/download/v0.1.0/portaless-templates-0.1.0.tgz",
      },
      "node_modules/@verared/gerarion-time": {
        version: "0.2.0",
        resolved: "https://registry.npmjs.org/@verared/gerarion-time/-/gerarion-time-0.2.0.tgz",
        integrity: SHA512_FAKE,
      },
    };
    for (const name of stackPkgNames) {
      const short = name.split("/")[1];
      lockPackages[`node_modules/${name}`] = {
        version: "0.2.0",
        resolved: `https://registry.npmjs.org/${name}/-/${short}-0.2.0.tgz`,
        integrity: SHA512_FAKE,
      };
    }
    const pkgJson = JSON.stringify({ name: "portaless", license: "AGPL-3.0-or-later", dependencies: deps });
    const lockJson = () => JSON.stringify({ lockfileVersion: 3, packages: lockPackages });

    const run = (pin: unknown, pkg = pkgJson, lock = lockJson()) => {
      const root = makeTempRepo({
        "SPEC-PIN.json": JSON.stringify(pin),
        NOTICE: NOTICE_TEXT,
        "package.json": pkg,
        "package-lock.json": lock,
      });
      return spawnSync(process.execPath, [scriptPath, "--strict", "--root", root], { cwd: repoRoot, encoding: "utf8" });
    };

    // 0. Baseline válido -> 0
    expect(run(basePin).status).toBe(0);

    // 1. sha256 ausente -> invalid-tarball-sha256
    const noSha = structuredClone(basePin);
    delete (noSha.spec.tarball as Record<string, unknown>).sha256;
    const r1 = run(noSha);
    expect(r1.status).toBe(1);
    expect(r1.stdout).toContain("invalid-tarball-sha256");

    // 2. sha256 malformado (no hex 64) -> invalid-tarball-sha256
    const badSha = structuredClone(basePin);
    (badSha.spec.tarball as Record<string, unknown>).sha256 = "ZZ-not-hex";
    const r2 = run(badSha);
    expect(r2.status).toBe(1);
    expect(r2.stdout).toContain("invalid-tarball-sha256");

    // 3. filename que no es .tgz -> invalid-tarball-filename
    const badName = structuredClone(basePin);
    (badName.spec.tarball as Record<string, unknown>).filename = "spec.zip";
    const r3 = run(badName);
    expect(r3.status).toBe(1);
    expect(r3.stdout).toContain("invalid-tarball-filename");

    // 4. releaseUrl del pin que no coincide con package.json/lock -> spec-tarball-url-mismatch
    const wrongUrl = structuredClone(basePin);
    (wrongUrl.spec.tarball as Record<string, unknown>).releaseUrl =
      "https://github.com/verared/vera-trust-spec/releases/download/v0.2.0/otro-nombre.tgz";
    const r4 = run(wrongUrl);
    expect(r4.status).toBe(1);
    expect(r4.stdout).toContain("tarball-release-url-mismatch");

    // 5. package.json declara otra URL de spec -> spec-tarball-url-mismatch en package.json
    const wrongPkgDeps = { ...deps, "@verared/spec": "https://example.com/spec.tgz" };
    const r5 = run(basePin, JSON.stringify({ name: "portaless", license: "AGPL-3.0-or-later", dependencies: wrongPkgDeps }));
    expect(r5.status).toBe(1);
    expect(r5.stdout).toContain("spec-tarball-url-mismatch");
  });

  test("Lote 2.1 H-3: el digest IERS instalado debe coincidir con SPEC-PIN.json (spec.v2.iersTable.jcsSha256)", () => {
    const specUrl = "https://github.com/verared/vera-trust-spec/releases/download/v0.2.0/verared-spec-0.2.0.tgz";
    const pinnedJcs = "a6187258a85863e259a45f363d98ac5071f007ba4c0b61a1f331bb0b0f562f5b";
    const stackPkgNames = [
      "@verared/net",
      "@verared/apw",
      "@verared/local-trust",
      "@verared/reputation",
      "@verared/trust-layer",
      "@verared/cloud-images",
      "@verared/identity-atproto",
    ];
    const stackPackages: Record<string, string> = {};
    for (const n of stackPkgNames) stackPackages[n] = "0.2.0";
    const basePin = makeAxesPin({
      specVersion: "0.2.0",
      specTag: "v0.2.0",
      specCommit: "21e506ad3d4d4e55230a0db234df4afb8d6c7b18",
      tarball: {
        filename: "verared-spec-0.2.0.tgz",
        sha256: "65d03f75055ba09d48eff18c3c049b78b73b2cae94f028f11720dd99d1a27554",
        releaseUrl: specUrl,
      },
      stackVersion: "0.2.0",
      stackTag: "v0.2.0",
      stackPackages,
      timeVersion: "0.2.0",
      v2: { iersTable: { file: "spec/vectors/temporal/v0.2/iers-c-2026.1.json", id: "IERS-C-2026.1", jcsSha256: pinnedJcs } },
    });
    const deps: Record<string, string> = {
      "@verared/net": "0.2.0",
      "@verared/apw": "0.2.0",
      "@verared/local-trust": "0.2.0",
      "@verared/reputation": "0.2.0",
      "@verared/trust-layer": "0.2.0",
      "@verared/cloud-images": "0.2.0",
      "@verared/identity-atproto": "0.2.0",
      "@verared/gerarion-time": "0.2.0",
      "@verared/spec": specUrl,
    };
    const lockPackages: Record<string, Record<string, string>> = {
      "node_modules/@verared/spec": { version: "0.2.0", resolved: specUrl, integrity: SHA512_FAKE },
      "node_modules/@portaless/plugin-sdk": {
        version: "0.1.0",
        resolved: "https://github.com/geroiloyola/portaless-plugin-sdk/releases/download/v0.1.0/portaless-plugin-sdk-0.1.0.tgz",
      },
      "node_modules/@portaless/templates": {
        version: "0.1.0",
        resolved: "https://github.com/geroiloyola/portaless-templates/releases/download/v0.1.0/portaless-templates-0.1.0.tgz",
      },
      "node_modules/@verared/gerarion-time": {
        version: "0.2.0",
        resolved: "https://registry.npmjs.org/@verared/gerarion-time/-/gerarion-time-0.2.0.tgz",
        integrity: SHA512_FAKE,
      },
    };
    for (const name of Object.keys(deps)) {
      if (name === "@verared/gerarion-time" || name === "@verared/spec") continue;
      const short = name.split("/")[1];
      lockPackages[`node_modules/${name}`] = {
        version: "0.2.0",
        resolved: `https://registry.npmjs.org/${name}/-/${short}-0.2.0.tgz`,
        integrity: SHA512_FAKE,
      };
    }
    const pkgJson = JSON.stringify({ name: "portaless", license: "AGPL-3.0-or-later", dependencies: deps });
    const lockJson = JSON.stringify({ lockfileVersion: 3, packages: lockPackages });
    const iersPath = "node_modules/@verared/spec/spec/vectors/temporal/v0.2/iers-c-2026.1.json";
    const vectorsPath = "node_modules/@verared/spec/spec/vectors/v2/conformance-v2.0.json";
    const iersWith = (digest: string, id = "IERS-C-2026.1") =>
      JSON.stringify({ id, digest, validUntilUnixSeconds: "1809129600", smearPolicy: "reject", entries: [] });

    const run = (pin: unknown, iersDigest: string, iersId = "IERS-C-2026.1") => {
      const root = makeTempRepo({
        "SPEC-PIN.json": JSON.stringify(pin),
        NOTICE: NOTICE_TEXT,
        "package.json": pkgJson,
        "package-lock.json": lockJson,
        [iersPath]: iersWith(iersDigest, iersId),
        [vectorsPath]: JSON.stringify({ suite: "verared-conformance-v2", vectors: [] }),
      });
      return spawnSync(process.execPath, [scriptPath, "--strict", "--root", root], { cwd: repoRoot, encoding: "utf8" });
    };

    // Baseline: id y digest instalados == pineados -> 0
    expect(run(basePin, `sha256:${pinnedJcs}`).status).toBe(0);

    // Digest distinto del pineado -> invalid-iers-table fail-closed
    const tampered = run(basePin, `sha256:${"b".repeat(64)}`);
    expect(tampered.status).toBe(1);
    expect(tampered.stdout).toContain("invalid-iers-table");

    // v2.3.8: el id instalado se compara contra spec.v2.iersTable.id del pin
    // (ya no contra un literal hardcodeado): id distinto -> fail-closed.
    const wrongId = run(basePin, `sha256:${pinnedJcs}`, "IERS-C-2027.1");
    expect(wrongId.status).toBe(1);
    expect(wrongId.stdout).toContain("invalid-iers-table");

    // v2.3.8: sin bloque v2 en SPEC-PIN falta spec.v2.iersTable.id -> el
    // chequeo falla cerrado (antes solo se validaba el formato y pasaba).
    const pinNoV2 = structuredClone(basePin) as Record<string, unknown>;
    delete (pinNoV2.spec as Record<string, unknown>).v2;
    const noV2 = run(pinNoV2, `sha256:${pinnedJcs}`);
    expect(noV2.status).toBe(1);
    expect(noV2.stdout).toContain("invalid-iers-table");

    // Digest malformado -> invalid-iers-table aunque no haya bloque v2
    const malformed = run(pinNoV2, "not-a-digest");
    expect(malformed.status).toBe(1);
    expect(malformed.stdout).toContain("invalid-iers-table");
  });

  test("Gate (f): CLI --strict rejects local machine paths and silent external existsSync skips", () => {
    const localToken = ["", "home", "antigravity", "secret-clone"].join("/");
    const rootLocalPath = makeTempRepo({
      "tests/unit/bad-local.test.ts": `const p = "${localToken}/manifest.json";\nexport { p };\n`,
    });
    const resLocal = spawnSync(process.execPath, [scriptPath, "--strict", "--root", rootLocalPath], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(resLocal.status).toBe(1);
    expect(resLocal.stdout).toContain("forbidden-local-path:local-path-antigravity");

    const checkFn = ["exists", "Sync"].join("");
    const rootSilentSkip = makeTempRepo({
      "tests/unit/bad-skip.test.ts":
        `import { ${checkFn} } from "node:fs";\n` +
        `const ext = "../portaless-plugin-forms/manifest.json";\n` +
        `export function run() { if (!${checkFn}(ext)) return; }\n`,
    });
    const resSkip = spawnSync(process.execPath, [scriptPath, "--strict", "--root", rootSilentSkip], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(resSkip.status).toBe(1);
    expect(resSkip.stdout).toContain("silent-external-skip:negated-existsSync-return");

    const rootCondSkip = makeTempRepo({
      "tests/unit/bad-cond-skip.test.ts":
        `import fs from "node:fs";\n` +
        `const ext = "../portaless-plugin-forms/manifest.json";\n` +
        `export function run() { if (fs.${checkFn}(ext)) { return true; } }\n`,
    });
    const resCond = spawnSync(process.execPath, [scriptPath, "--strict", "--root", rootCondSkip], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(resCond.status).toBe(1);
    expect(resCond.stdout).toContain("silent-external-skip:conditional-existsSync-external");
  });
});



