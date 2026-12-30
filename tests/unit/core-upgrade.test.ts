import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  compareSemver,
  isCoreManagedPath,
  isSafeRelativePath,
  isUserOwnedPath,
  isValidReleaseTag,
  planCoreUpgrade,
  resolveAppliedVersion,
  MAX_RELEASE_MANIFEST_BYTES,
  MAX_TARBALL_BYTES,
  OFFICIAL_PLUGIN_SIGNING_DIDS,
  canonicalReleaseManifestPayload,
  readResponseWithByteLimit,
  validateReleaseManifestShape,
  verifyReleaseManifestSignature,
  verifyTarballIntegrity,
  type CoreManifest,
} from "../../src/lib/core-upgrade";
import { rawEd25519ToDidKey } from "../../src/lib/plugin-trust";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { resolveReleaseMlDsa65Pin } from "../../src/lib/pqc-key-pins.mjs";
import { triggerGitHubUpgradeWorkflow } from "../../src/lib/github-direct-commit";

const root = join(__dirname, "../..");
const manifest: CoreManifest = JSON.parse(readFileSync(join(root, "core-manifest.json"), "utf8"));

describe("core-upgrade pure helpers", () => {
  it("rejects path traversal, absolute paths, backslashes, and control characters", () => {
    expect(isSafeRelativePath("src/components/Header.astro")).toBe(true);
    expect(isSafeRelativePath("../secret")).toBe(false);
    expect(isSafeRelativePath("/etc/passwd")).toBe(false);
    expect(isSafeRelativePath("a/../b")).toBe(false);
    expect(isSafeRelativePath("a\\b")).toBe(false);
    expect(isSafeRelativePath("C:\\windows\\system32")).toBe(false);
    expect(isSafeRelativePath("src/\x00evil")).toBe(false);
  });

  it("gives userOwnedPaths absolute priority over corePaths", () => {
    const overlappingManifest: CoreManifest = {
      ...manifest,
      corePaths: [...manifest.corePaths, "src/content/", "src/config/header.json"],
    };

    const protectedSamples = [
      "src/content/posts/mi-post.md",
      "src/config/header.json",
      "plugins/mi-plugin/index.js",
      "public/images/foto.png",
      "CNAME",
      "astro.config.mjs",
      ".env.production",
    ];
    for (const p of protectedSamples) {
      expect(isUserOwnedPath(p, overlappingManifest)).toBe(true);
      expect(isCoreManagedPath(p, overlappingManifest)).toBe(false);
    }

    expect(isCoreManagedPath("src/components/Header.astro", manifest)).toBe(true);
    expect(isCoreManagedPath("functions/admin/api/updates.js", manifest)).toBe(true);
    expect(isCoreManagedPath("src/pages/search.astro", manifest)).toBe(true);
    expect(isCoreManagedPath("src/pages/search-index.json.ts", manifest)).toBe(true);
    expect(isCoreManagedPath("src/pages/explore.astro", manifest)).toBe(true);
    expect(isCoreManagedPath("src/pages/.well-known/webfinger.ts", manifest)).toBe(true);
    expect(isCoreManagedPath("src/pages/blog/index.astro", manifest)).toBe(true);
    expect(isCoreManagedPath("src/pages/docs/[...slug].astro", manifest)).toBe(true);
  });

  it("compares semver deterministically and validates release tags", () => {
    expect(compareSemver("0.1.0-rc.2", "0.1.0")).toBe(-1);
    expect(compareSemver("0.1.0", "0.1.0-rc.2")).toBe(1);
    expect(compareSemver("0.1.0", "0.2.0")).toBe(-1);
    expect(compareSemver("1.2.3", "1.2.3")).toBe(0);
    expect(compareSemver("v1.2.3", "1.2.4")).toBe(-1);

    expect(isValidReleaseTag("v0.1.0")).toBe(true);
    expect(isValidReleaseTag("0.1.0-rc.2")).toBe(true);
    expect(isValidReleaseTag("v1.0.0; rm -rf /")).toBe(false);
    expect(isValidReleaseTag("../main")).toBe(false);

    expect(
      resolveAppliedVersion({
        resolvedTag: "v0.2.1",
        sourcePkgVersion: "0.1.0-rc.2",
        manifestVersion: "0.1.0-rc.1",
      })
    ).toBe("0.2.1");
    expect(
      resolveAppliedVersion({
        resolvedTag: "",
        sourcePkgVersion: "0.2.0",
        manifestVersion: "0.1.0-rc.2",
      })
    ).toBe("0.2.0");
  });

  it("plans create/update/unchanged/skippedUserOwned and rejects unsafe keys", () => {
    const plan = planCoreUpgrade({
      manifest,
      sourceFiles: {
        "src/components/Header.astro": "new-header",
        "src/lib/new-helper.ts": "new-helper",
        "src/lib/same.ts": "same",
        "src/content/posts/mi-post.md": "overwrite-attempt",
        "src/config/header.json": "overwrite-attempt",
        "public/images/foto.png": "overwrite-attempt",
      },
      targetFiles: {
        "src/components/Header.astro": "old-header",
        "src/lib/same.ts": "same",
        "src/content/posts/mi-post.md": "user-post",
      },
    });

    expect(plan.toCreate).toEqual(["src/lib/new-helper.ts"]);
    expect(plan.toUpdate).toEqual(["src/components/Header.astro"]);
    expect(plan.unchanged).toEqual(["src/lib/same.ts"]);
    expect(plan.skippedUserOwned).toEqual([
      "src/config/header.json",
      "src/content/posts/mi-post.md",
      "public/images/foto.png",
    ].sort());

    expect(() =>
      planCoreUpgrade({
        manifest,
        sourceFiles: { "../escape.txt": "x" },
        targetFiles: {},
      })
    ).toThrow(/Unsafe relative path/);
  });
});

describe("scripts/upgrade-core.mjs integration", () => {
  it("upgrades an old local trust workspace and resolves every adapter import delivered by corePaths after npm ci", async () => {
    const { extractSpecifiers } = await import("../../scripts/check-architecture-boundaries.mjs");
    // Keep the synthetic satellite inside this repo, never touch an operator's site.
    const tmp = mkdtempSync(join(root, "node_modules/.core-upgrade-workspaces-"));
    const upstream = join(tmp, "upstream");
    const site = join(tmp, "site");
    const adapterDir = "packages/trust-storage-adapters";
    const migrationsDir = "packages/persistence-migrations";
    const packageName = "@portaless/trust-storage-adapters";
    const run = (command: string, args: string[]) => execFileSync(command, args, {
      cwd: site,
      encoding: "utf8",
      env: { ...process.env, npm_config_cache: join(tmp, "npm-cache"), npm_config_update_notifier: "false" },
    });
    try {
      mkdirSync(site, { recursive: true });
      mkdirSync(upstream, { recursive: true });
      // Only the manifest's payload is available to the updater, not a complete checkout.
      for (const corePath of manifest.corePaths) {
        if (!existsSync(join(root, corePath))) continue;
        const dest = join(upstream, corePath);
        mkdirSync(dirname(dest), { recursive: true });
        cpSync(join(root, corePath), dest, { recursive: true });
      }
      const sitePackage = JSON.stringify({
        name: "satellite",
        private: true,
        type: "module",
        workspaces: [adapterDir, migrationsDir, "packages/visual-elements"],
      });
      writeFileSync(join(site, "package.json"), sitePackage);
      writeFileSync(join(site, "core-manifest.json"), JSON.stringify({
        ...manifest,
        appliedVersion: "0.2.6",
        corePaths: manifest.corePaths.filter((p) => !p.startsWith("packages/")),
      }));
      // v0.2.6 exposed only '.', with no provenance/certification/reputation/studio subpaths.
      for (const [dir, name, ver] of [
        [adapterDir, packageName, "0.1.0"],
        [migrationsDir, "@portaless/persistence-migrations", "0.1.0"],
        ["packages/visual-elements", "@portaless/visual-elements", "0.0.4"],
      ]) {
        mkdirSync(join(site, dir, "src"), { recursive: true });
        writeFileSync(join(site, dir, "package.json"), JSON.stringify({
          name, version: ver, type: "module", exports: { ".": "./src/index.ts" }, dependencies: {},
        }));
        writeFileSync(join(site, dir, "src/index.ts"), "export {};\n");
      }
      // Generate the old site's lock and links entirely offline (no published adapter).
      run("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund"]);
      const oldLock = readFileSync(join(site, "package-lock.json"), "utf8");
      const broken = spawnSync(process.execPath, ["--input-type=module", "-e", `import.meta.resolve('${packageName}/provenance-core')`], { cwd: site, encoding: "utf8" });
      expect(broken.status).not.toBe(0);
      expect(broken.stderr).toContain("ERR_PACKAGE_PATH_NOT_EXPORTED");

      const result = JSON.parse(run(process.execPath, [join(root, "scripts/upgrade-core.mjs"), "--source", upstream, "--target", site, "--json"]));
      expect(result.appliedVersion).toBe(manifest.appliedVersion);
      expect(result.toUpdate).toContain(`${adapterDir}/package.json`);
      expect(result.toUpdate).toContain(`${migrationsDir}/package.json`);
      expect(readFileSync(join(site, "package.json"), "utf8")).toBe(sitePackage);
      expect(readFileSync(join(site, "package-lock.json"), "utf8")).toBe(oldLock);
      run("npm", ["ci", "--offline", "--ignore-scripts", "--no-audit", "--no-fund"]);

      const imports = new Set<string>();
      function inspect(dir: string) {
        for (const entry of readdirSync(join(upstream, dir), { withFileTypes: true })) {
          const rel = `${dir}/${entry.name}`;
          if (entry.isDirectory()) inspect(rel);
          else if (/\.(?:ts|js|mjs|astro)$/.test(rel)) {
            for (const { specifier } of extractSpecifiers(readFileSync(join(upstream, rel), "utf8"))) {
              if (specifier === packageName || specifier.startsWith(`${packageName}/`)) imports.add(specifier);
            }
          }
        }
      }
      inspect("src");
      inspect("functions");
      expect(imports).toContain(`${packageName}/provenance-core`);
      expect(imports).toContain(`${packageName}/certification-core`);
      expect(imports).toContain(`${packageName}/voter-reputation-core`);
      const adapter = JSON.parse(readFileSync(join(site, adapterDir, "package.json"), "utf8"));
      // Check every exported condition too: types, import, and any future conditions.
      for (const [subpath, conditions] of Object.entries(adapter.exports)) {
        imports.add(packageName + (subpath === "." ? "" : subpath.slice(1)));
        for (const target of Object.values(conditions as Record<string, string>)) {
          const rel = `${adapterDir}/${target.replace(/^\.\//, "")}`;
          expect(isCoreManagedPath(rel, manifest), rel).toBe(true);
          expect(readFileSync(join(site, rel))).toEqual(readFileSync(join(root, rel)));
        }
      }
      // Node resolves from the satellite, so the host's newer workspace cannot mask failures.
      const resolved = JSON.parse(run(process.execPath, ["--input-type=module", "-e", `
        console.log(JSON.stringify(${JSON.stringify([...imports])}.map(spec => import.meta.resolve(spec))));
      `]));
      for (const url of resolved) expect(url).toContain(`${site}/${adapterDir}/src/`);
      // Exercise the wrappers used by Astro, including relative dependencies of certification.
      run(process.execPath, ["--input-type=module", "-e", `
        for (const name of ['ed25519-signing', 'provenance', 'actor-verification', 'voter-reputation', 'certification', 'node-certificate']) {
          await import('./src/lib/' + name + '-core.mjs');
        }
      `]);
      run(process.execPath, ["--import", join(root, "node_modules/tsx/dist/loader.mjs"), "--input-type=module", "-e", `
        const ddl = await import('./${migrationsDir}/src/ddl.ts');
        if (!ddl.PROVENANCE_EVENTS_TABLE_DDL || !ddl.VOTER_REPUTATION_TABLE_DDL) throw new Error('Missing upgraded DDL');
      `]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("supports --dry-run without touching disk and preserves user files byte-for-byte on apply", () => {
    const tmp = mkdtempSync(join(tmpdir(), "portaless-up-int-"));
    const upstream = join(tmp, "upstream");
    const site = join(tmp, "site");
    try {
      mkdirSync(join(upstream, "src/components"), { recursive: true });
      mkdirSync(join(upstream, "src/styles"), { recursive: true });
      mkdirSync(join(upstream, "src/content/posts"), { recursive: true });
      mkdirSync(join(upstream, "src/config"), { recursive: true });
      mkdirSync(join(upstream, "public/images"), { recursive: true });
      mkdirSync(join(upstream, "plugins/mi-plugin"), { recursive: true });

      writeFileSync(join(upstream, "package.json"), JSON.stringify({ name: "portaless", version: "0.2.0" }));
      writeFileSync(join(upstream, "core-manifest.json"), JSON.stringify({ ...manifest, appliedVersion: "0.2.0" }));
      writeFileSync(join(upstream, "src/components/Header.astro"), "<!-- updated v0.2.0 -->\n");
      writeFileSync(join(upstream, "src/styles/custom.css"), "/* UPSTREAM SHOULD NOT OVERWRITE */\n");
      writeFileSync(join(upstream, "src/content/posts/mi-post.md"), "UPSTREAM_SHOULD_NOT_OVERWRITE");
      writeFileSync(join(upstream, "src/config/header.json"), '{"siteTitle":"Upstream"}');
      writeFileSync(join(upstream, "public/images/foto.png"), Buffer.from([1, 2, 3]));
      writeFileSync(join(upstream, "plugins/mi-plugin/index.js"), "upstream plugin");

      mkdirSync(join(site, "src/components"), { recursive: true });
      mkdirSync(join(site, "src/styles"), { recursive: true });
      mkdirSync(join(site, "src/content/posts"), { recursive: true });
      mkdirSync(join(site, "src/config"), { recursive: true });
      mkdirSync(join(site, "public/images"), { recursive: true });
      mkdirSync(join(site, "plugins/mi-plugin"), { recursive: true });

      writeFileSync(join(site, "core-manifest.json"), JSON.stringify({ ...manifest, appliedVersion: "0.1.0-rc.2" }));
      writeFileSync(join(site, "src/components/Header.astro"), "<!-- old v0.1.0 -->\n");
      writeFileSync(join(site, "src/styles/custom.css"), "/* MI DISENO PERSONAL */\nbody { color: navy; }\n");
      writeFileSync(join(site, "src/content/posts/mi-post.md"), "MI POST PERSONAL\n");
      writeFileSync(join(site, "src/config/header.json"), '{"siteTitle":"Mi Hub"}');
      const userImg = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 8, 7]);
      writeFileSync(join(site, "public/images/foto.png"), userImg);
      writeFileSync(join(site, "plugins/mi-plugin/index.js"), "export default 42;");
      writeFileSync(join(site, "CNAME"), "mi-sitio.example\n");
      writeFileSync(join(site, "astro.config.mjs"), "export default {};\n");

      const dryOut = execFileSync(
        "node",
        [join(root, "scripts/upgrade-core.mjs"), "--source", upstream, "--target", site, "--dry-run", "--json"],
        { encoding: "utf8" }
      );
      const dryJson = JSON.parse(dryOut);
      expect(dryJson.dryRun).toBe(true);
      expect(dryJson.toUpdate).toContain("src/components/Header.astro");
      expect(dryJson.skippedUserOwned).toContain("src/styles/custom.css");
      expect(readFileSync(join(site, "src/components/Header.astro"), "utf8")).toBe("<!-- old v0.1.0 -->\n");

      const applyOut = execFileSync(
        "node",
        [join(root, "scripts/upgrade-core.mjs"), "--source", upstream, "--target", site, "--json"],
        { encoding: "utf8" }
      );
      const applyJson = JSON.parse(applyOut);
      expect(applyJson.ok).toBe(true);
      expect(applyJson.appliedVersion).toBe("0.2.0");

      // Core updated
      expect(readFileSync(join(site, "src/components/Header.astro"), "utf8")).toBe("<!-- updated v0.2.0 -->\n");
      expect(JSON.parse(readFileSync(join(site, "core-manifest.json"), "utf8")).appliedVersion).toBe("0.2.0");

      // User files byte-for-byte intact
      expect(readFileSync(join(site, "src/styles/custom.css"), "utf8")).toBe("/* MI DISENO PERSONAL */\nbody { color: navy; }\n");
      expect(readFileSync(join(site, "src/content/posts/mi-post.md"), "utf8")).toBe("MI POST PERSONAL\n");
      expect(readFileSync(join(site, "src/config/header.json"), "utf8")).toBe('{"siteTitle":"Mi Hub"}');
      expect(readFileSync(join(site, "public/images/foto.png"))).toEqual(userImg);
      expect(readFileSync(join(site, "plugins/mi-plugin/index.js"), "utf8")).toBe("export default 42;");
      expect(readFileSync(join(site, "CNAME"), "utf8")).toBe("mi-sitio.example\n");
      expect(readFileSync(join(site, "astro.config.mjs"), "utf8")).toBe("export default {};\n");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("GET /admin/api/updates RBAC and triggerGitHubUpgradeWorkflow", () => {
  it("enforces admin-only RBAC (401/403) and returns updateAvailable for admin", async () => {
    const { handleUpdatesGet } = await import("../../functions/admin/api/updates.js");

    const unauth = await handleUpdatesGet({ data: {}, env: {} });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("content-security-policy")).toContain("script-src 'self'");

    for (const role of ["viewer", "author", "editor"]) {
      const denied = await handleUpdatesGet({ data: { user: { id: "u1", role } }, env: {} });
      expect(denied.status).toBe(403);
    }

    const ok = await handleUpdatesGet(
      { data: { user: { id: "u1", role: "admin" } }, env: {} },
      {
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              tag_name: "v9.9.9",
              html_url: "https://github.com/geroiloyola/portaless/releases/tag/v9.9.9",
              published_at: "2026-11-29T00:00:00Z",
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          ),
      }
    );
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.latestVersion).toBe("9.9.9");
    expect(body.updateAvailable).toBe(true);
    expect(Array.isArray(body.userOwnedPaths)).toBe(true);
    expect(body.userOwnedPaths).toContain("src/content/");
  });

  it("dispatches upgrade-portaless.yml via GitHub API and rejects invalid version tags", async () => {
    await expect(
      triggerGitHubUpgradeWorkflow({
        owner: "geroiloyola",
        repo: "mi-sitio",
        branch: "main",
        token: "ghp_test",
        targetVersion: "bad;tag",
      })
    ).rejects.toThrow(/inválido/);

    let capturedUrl = "";
    let capturedBody = "";
    const res = await triggerGitHubUpgradeWorkflow({
      owner: "geroiloyola",
      repo: "mi-sitio",
      branch: "main",
      token: "ghp_test",
      targetVersion: "v0.2.0",
      fetchImpl: async (url, init) => {
        capturedUrl = String(url);
        capturedBody = String(init?.body || "");
        return new Response(null, { status: 204 });
      },
    });
    expect(res.dispatched).toBe(true);
    expect(capturedUrl).toBe(
      "https://api.github.com/repos/geroiloyola/mi-sitio/actions/workflows/upgrade-portaless.yml/dispatches"
    );
    expect(JSON.parse(capturedBody)).toEqual({
      ref: "main",
      inputs: { target_version: "v0.2.0", dry_run: false },
    });
  });
});

describe("/admin/updates CSP A-07 & workflow YAML", () => {
  it("updates.astro has 0 innerHTML, 0 on*= handlers, and 44px button sizing", () => {
    const src = readFileSync(join(root, "src/pages/admin/updates.astro"), "utf8");
    expect(src).not.toContain("innerHTML");
    expect(src).not.toMatch(/\son[a-z]+\s*=/i);
    expect(src).toContain("min-height: 44px;");
    expect(src).toContain("/admin/api/updates");
  });

  it("upgrade-portaless.yml defines workflow_dispatch, Node 24, GITHUB_TOKEN, pipefail, build check, and PR creation", () => {
    const wf = readFileSync(join(root, ".github/workflows/upgrade-portaless.yml"), "utf8");
    expect(wf).toContain("workflow_dispatch:");
    expect(wf).toContain("target_version:");
    expect(wf).toContain("dry_run:");
    expect(wf).toContain('node-version: "24"');
    expect(wf).toContain("set -o pipefail");
    expect(wf).toContain("GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}");
    expect(wf).toContain("scripts/upgrade-core.mjs");
    expect(wf).toContain("npm run build");
    expect(wf).toContain("gh pr create");
  });

  it("fetchReleaseTag sends Bearer token when present and falls back to releases/latest redirect on 403/429", async () => {
    const { fetchReleaseTag } = await import("../../scripts/upgrade-core.mjs");

    let seenAuth = "";
    const apiTag = await fetchReleaseTag("latest", {
      env: { GITHUB_TOKEN: "ghs_test_token" },
      fetchImpl: async (_url, init) => {
        seenAuth = (init?.headers as Record<string, string>)?.authorization || "";
        return new Response(JSON.stringify({ tag_name: "v0.2.5" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    expect(seenAuth).toBe("Bearer ghs_test_token");
    expect(apiTag).toBe("v0.2.5");

    const fallbackCalls: string[] = [];
    const fallbackTag = await fetchReleaseTag("latest", {
      env: {},
      fetchImpl: async (url) => {
        fallbackCalls.push(String(url));
        if (String(url).includes("api.github.com")) {
          return new Response("rate limit", { status: 403 });
        }
        return new Response(null, {
          status: 302,
          headers: { location: "https://github.com/geroiloyola/portaless/releases/tag/v0.2.5" },
        });
      },
    });
    expect(fallbackTag).toBe("v0.2.5");
    expect(fallbackCalls).toEqual([
      "https://api.github.com/repos/geroiloyola/portaless/releases/latest",
      "https://github.com/geroiloyola/portaless/releases/latest",
    ]);

    await expect(
      fetchReleaseTag("latest", {
        env: {},
        fetchImpl: async (url) => {
          if (String(url).includes("api.github.com")) {
            return new Response("rate limit", { status: 429 });
          }
          return new Response(null, {
            status: 302,
            headers: { location: "https://github.com/geroiloyola/portaless/releases/tag/bad;tag" },
          });
        },
      })
    ).rejects.toThrow(/HTTP 429/);
  });
});

// ---------------------------------------------------------------------------
// U1/U2: signed release-manifest.json + hard byte caps on downloads
// ---------------------------------------------------------------------------

function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  const buf = bytes instanceof Uint8Array ? Buffer.from(bytes) : Buffer.from(new Uint8Array(bytes));
  return buf.toString("base64url");
}

async function createReleaseSigner() {
  const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const did = rawEd25519ToDidKey(rawPub);
  return {
    did,
    async signManifest(manifestWithoutSignature: Record<string, unknown>) {
      const payload = new TextEncoder().encode(canonicalReleaseManifestPayload(manifestWithoutSignature));
      const sig = await crypto.subtle.sign("Ed25519", keyPair.privateKey, payload);
      return { ...manifestWithoutSignature, signature: toBase64Url(sig) };
    },
  };
}

async function sha256HexOf(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function buildUnsignedManifest(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    repo: "geroiloyola/portaless",
    tag: "v9.9.9",
    version: "9.9.9",
    tarballUrl: "https://github.com/geroiloyola/portaless/archive/refs/tags/v9.9.9.tar.gz",
    tarballSha256: "0".repeat(64),
    sizeBytes: 123,
    publishedAt: "2026-11-30T00:00:00.000Z",
    signerDid: OFFICIAL_PLUGIN_SIGNING_DIDS[0],
    ...overrides,
  };
}

describe("U1: signed release-manifest.json (Ed25519 / did:key)", () => {
  it("verifies a real ephemeral Ed25519 signature and rejects untrusted DIDs by default", async () => {
    const signer = await createReleaseSigner();
    const unsigned = buildUnsignedManifest({ signerDid: signer.did });
    const manifest = await signer.signManifest(unsigned);

    const ok = await verifyReleaseManifestSignature(manifest, [signer.did]);
    expect(ok.valid).toBe(true);
    expect(ok.signerDid).toBe(signer.did);

    // Default trust list = official plugin signing DIDs: ephemeral DID must be rejected.
    const untrusted = await verifyReleaseManifestSignature(manifest, OFFICIAL_PLUGIN_SIGNING_DIDS);
    expect(untrusted.valid).toBe(false);
    expect(untrusted.reason).toBe("untrusted_signer_did");

    // Official DIDs are exactly the plugin signing DIDs (shared source of truth).
    expect(OFFICIAL_PLUGIN_SIGNING_DIDS.length).toBeGreaterThan(0);
  });

  it("rejects an altered signature, altered payload, and wrong shape (repo/tag)", async () => {
    const signer = await createReleaseSigner();
    const manifest = await signer.signManifest(buildUnsignedManifest({ signerDid: signer.did }));

    const tamperedSig = { ...manifest, signature: manifest.signature.slice(0, -2) + (manifest.signature.endsWith("AA") ? "BB" : "AA") };
    const badSig = await verifyReleaseManifestSignature(tamperedSig, [signer.did]);
    expect(badSig.valid).toBe(false);
    expect(badSig.reason).toBe("invalid_ed25519_signature");

    // Same valid signature, but the signed payload was altered afterwards.
    const swapped = { ...manifest, sizeBytes: manifest.sizeBytes + 1 };
    const badPayload = await verifyReleaseManifestSignature(swapped, [signer.did]);
    expect(badPayload.valid).toBe(false);
    expect(badPayload.reason).toBe("invalid_ed25519_signature");

    const shape = validateReleaseManifestShape(manifest, { repo: "geroiloyola/portaless", tag: "v9.9.9" });
    expect(shape.valid).toBe(true);
    const wrongRepo = validateReleaseManifestShape(manifest, { repo: "evil/fork", tag: "v9.9.9" });
    expect(wrongRepo.valid).toBe(false);
    expect(wrongRepo.reasons).toContain("repo_mismatch");
    const wrongTag = validateReleaseManifestShape(manifest, { repo: "geroiloyola/portaless", tag: "v8.8.8" });
    expect(wrongTag.reasons).toContain("tag_mismatch");
  });

  it("verifyTarballIntegrity checks SHA-256 (constant time) and exact sizeBytes", async () => {
    const signer = await createReleaseSigner();
    const tarball = new TextEncoder().encode("fake-tarball-bytes");
    const sha = await sha256HexOf(tarball);
    const manifest = await signer.signManifest(
      buildUnsignedManifest({ signerDid: signer.did, tarballSha256: sha, sizeBytes: tarball.byteLength })
    );

    const ok = await verifyTarballIntegrity(tarball, manifest);
    expect(ok.valid).toBe(true);
    expect(ok.actualSha256).toBe(sha);

    const otherSha = await sha256HexOf(new TextEncoder().encode("other"));
    const badSha = await verifyTarballIntegrity(tarball, { ...manifest, tarballSha256: otherSha });
    expect(badSha.valid).toBe(false);
    expect(badSha.reason).toBe("sha256_mismatch");

    const badSize = await verifyTarballIntegrity(tarball, { ...manifest, sizeBytes: tarball.byteLength + 1 });
    expect(badSize.valid).toBe(false);
    expect(badSize.reason).toBe("size_mismatch");
  });

  it("downloadVerifiedReleaseArtifact is fail-closed when the manifest is missing, and honors --allow-unsigned", async () => {
    const { downloadVerifiedReleaseArtifact } = await import("../../scripts/upgrade-core.mjs");

    const noManifestFetch = async (url: string) => {
      if (String(url).includes("release-manifest.json")) return new Response("not found", { status: 404 });
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    };

    await expect(
      downloadVerifiedReleaseArtifact({ tag: "v9.9.9", fetchImpl: noManifestFetch, env: {} })
    ).rejects.toThrow(/release-manifest\.json not found/);

    const unsigned = await downloadVerifiedReleaseArtifact({
      tag: "v9.9.9",
      fetchImpl: noManifestFetch,
      env: {},
      allowUnsigned: true,
    });
    expect(unsigned.verified).toBe(false);
    expect(unsigned.signerDid).toBeNull();
    expect(unsigned.warnings.length).toBeGreaterThan(0);

    // Invalid signature (untrusted DID) must also fail closed.
    const signer = await createReleaseSigner();
    const tarball = new TextEncoder().encode("tgz-bytes");
    const sha = await sha256HexOf(tarball);
    const manifest = await signer.signManifest(
      buildUnsignedManifest({ signerDid: signer.did, tarballSha256: sha, sizeBytes: tarball.byteLength })
    );
    const badSigFetch = async (url: string) => {
      if (String(url).includes("release-manifest.json")) {
        return new Response(JSON.stringify(manifest), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(tarball, { status: 200 });
    };
    await expect(
      downloadVerifiedReleaseArtifact({ tag: "v9.9.9", fetchImpl: badSigFetch, env: {} })
    ).rejects.toThrow(/signature verification failed: untrusted_signer_did/);

    // Happy path with --trusted-did for a fork signer.
    const good = await downloadVerifiedReleaseArtifact({
      tag: "v9.9.9",
      fetchImpl: badSigFetch,
      env: {},
      trustedDids: [signer.did],
    });
    expect(good.verified).toBe(true);
    expect(good.signerDid).toBe(signer.did);
    expect(good.tarballSha256).toBe(sha);
    expect(good.tarballBytes).toEqual(Buffer.from(tarball));

    // Tampered tarball (sha mismatch vs signed manifest) fails closed.
    const tamperedFetch = async (url: string) => {
      if (String(url).includes("release-manifest.json")) {
        return new Response(JSON.stringify(manifest), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(new TextEncoder().encode("tampered-tgz"), { status: 200 });
    };
    await expect(
      downloadVerifiedReleaseArtifact({
        tag: "v9.9.9",
        fetchImpl: tamperedFetch,
        env: {},
        trustedDids: [signer.did],
      })
    ).rejects.toThrow(/Tarball integrity check failed/);
  });

  it("runUpgradeCli end-to-end: verified remote upgrade applies; missing manifest exits 1 without writing", async () => {
    const { runUpgradeCli } = await import("../../scripts/upgrade-core.mjs");
    const tmp = mkdtempSync(join(tmpdir(), "portaless-u1-cli-"));
    try {
      // Build a real upstream tarball (tag layout: one root dir).
      const upstreamSrc = join(tmp, "portaless-9.9.9");
      mkdirSync(join(upstreamSrc, "src/components"), { recursive: true });
      writeFileSync(join(upstreamSrc, "package.json"), JSON.stringify({ name: "portaless", version: "9.9.9" }));
      writeFileSync(join(upstreamSrc, "core-manifest.json"), JSON.stringify({ ...manifest, appliedVersion: "9.9.9" }));
      writeFileSync(join(upstreamSrc, "src/components/Header.astro"), "<!-- v9.9.9 -->\n");
      const tgz = join(tmp, "v9.9.9.tar.gz");
      execFileSync("tar", ["-czf", tgz, "-C", tmp, "portaless-9.9.9"], { stdio: "pipe" });
      const tgzBytes = readFileSync(tgz);
      const sha = await sha256HexOf(tgzBytes);

      const signer = await createReleaseSigner();
      const signedManifest = await signer.signManifest(
        buildUnsignedManifest({ signerDid: signer.did, tarballSha256: sha, sizeBytes: tgzBytes.length })
      );

      const makeFetch = (withManifest: boolean) => async (url: string) => {
        const u = String(url);
        if (u.includes("release-manifest.json")) {
          if (!withManifest) return new Response("nf", { status: 404 });
          return new Response(JSON.stringify(signedManifest), {
            status: 200,
            headers: { "content-type": "application/json", "content-length": String(JSON.stringify(signedManifest).length) },
          });
        }
        if (u.includes("/archive/refs/tags/v9.9.9.tar.gz")) {
          return new Response(tgzBytes, { status: 200, headers: { "content-length": String(tgzBytes.length) } });
        }
        throw new Error(`unexpected fetch: ${u}`);
      };

      // Fail-closed: no manifest -> exitCode 1 and the site dir stays empty.
      const siteA = join(tmp, "site-a");
      mkdirSync(siteA, { recursive: true });
      const errLines: string[] = [];
      const resA = await runUpgradeCli(["--version", "v9.9.9", "--target", siteA, "--json"], {
        fetchImpl: makeFetch(false),
        env: {},
        stderr: (l: string) => errLines.push(l),
      });
      expect(resA.exitCode).toBe(1);
      expect(resA.error).toMatch(/release-manifest\.json not found/);
      expect(readdirSync(siteA)).toEqual([]);

      // Happy path: signed manifest + matching tarball -> applies, verified=true.
      const siteB = join(tmp, "site-b");
      mkdirSync(join(siteB, "src/components"), { recursive: true });
      writeFileSync(join(siteB, "core-manifest.json"), JSON.stringify({ ...manifest, appliedVersion: "0.2.5" }));
      writeFileSync(join(siteB, "src/components/Header.astro"), "<!-- old -->\n");
      const outLines: string[] = [];
      const resB = await runUpgradeCli(["--version", "v9.9.9", "--target", siteB, "--json"], {
        fetchImpl: makeFetch(true),
        env: {},
        stdout: (l: string) => outLines.push(l),
      });
      // Ephemeral signer is not in the official list -> fail closed by default.
      expect(resB.exitCode).toBe(1);
      expect(resB.error).toMatch(/untrusted_signer_did/);
      expect(readdirSync(join(siteB, "src/components"))).toEqual(["Header.astro"]);
      expect(readFileSync(join(siteB, "src/components/Header.astro"), "utf8")).toBe("<!-- old -->\n");

      const resC = await runUpgradeCli(
        ["--version", "v9.9.9", "--target", siteB, "--json", "--trusted-did", signer.did],
        { fetchImpl: makeFetch(true), env: {}, stdout: (l: string) => outLines.push(l) }
      );
      expect(resC.exitCode).toBe(0);
      expect(resC.summary?.verified).toBe(true);
      expect(resC.summary?.signerDid).toBe(signer.did);
      expect(resC.summary?.tarballSha256).toBe(sha);
      expect(resC.summary?.appliedVersion).toBe("9.9.9");
      expect(readFileSync(join(siteB, "src/components/Header.astro"), "utf8")).toBe("<!-- v9.9.9 -->\n");
      expect(JSON.parse(readFileSync(join(siteB, "core-manifest.json"), "utf8")).appliedVersion).toBe("9.9.9");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("U2: hard 50 MB byte cap on downloads (Content-Length + streaming)", () => {
  it("MAX_TARBALL_BYTES is exactly 50 * 1024 * 1024 and manifest cap is 64 KB", () => {
    expect(MAX_TARBALL_BYTES).toBe(50 * 1024 * 1024);
    expect(MAX_RELEASE_MANIFEST_BYTES).toBe(64 * 1024);
  });

  it("aborts immediately when Content-Length exceeds the cap, without reading the body", async () => {
    let pulled = 0;
    const stream = new ReadableStream({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(10));
      },
    });
    const res = new Response(stream, {
      status: 200,
      headers: { "content-length": String(MAX_TARBALL_BYTES + 1) },
    });
    await expect(
      readResponseWithByteLimit(res, MAX_TARBALL_BYTES, { label: "Tarball" })
    ).rejects.toThrow(/Tarball exceeds maximum allowed size of 50 MB \(Content-Length: 52428801\)/);
    expect(pulled).toBe(0); // body never pulled: the Content-Length pre-check fired first
  });

  it("aborts mid-stream when Content-Length is missing or lies and the body exceeds the cap", async () => {
    const chunk = new Uint8Array(1024);
    const stream = new ReadableStream({
      start(controller) {
        for (let i = 0; i < 200; i++) controller.enqueue(chunk); // 200 KB total, no content-length
        controller.close();
      },
    });
    const res = new Response(stream, { status: 200 });
    await expect(
      readResponseWithByteLimit(res, 50 * 1024, { label: "Tarball" })
    ).rejects.toThrow(/streamed \d+ bytes/);
  });

  it("returns the full body when within the cap (chunked, no Content-Length)", async () => {
    const chunk = new Uint8Array(1024).fill(7);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    });
    const res = new Response(stream, { status: 200 });
    const out = await readResponseWithByteLimit(res, MAX_TARBALL_BYTES, { label: "Tarball" });
    expect(out.byteLength).toBe(2048);
    expect(out[0]).toBe(7);
  });

  it("downloadVerifiedReleaseArtifact rejects a tarball whose Content-Length exceeds 50 MB", async () => {
    const { downloadVerifiedReleaseArtifact } = await import("../../scripts/upgrade-core.mjs");
    const signer = await createReleaseSigner();
    const manifest = await signer.signManifest(
      buildUnsignedManifest({ signerDid: signer.did, tarballSha256: "0".repeat(64), sizeBytes: 1 })
    );
    const fetchImpl = async (url: string) => {
      const u = String(url);
      if (u.includes("release-manifest.json")) {
        return new Response(JSON.stringify(manifest), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(new Uint8Array([1]), {
        status: 200,
        headers: { "content-length": String(MAX_TARBALL_BYTES + 1) },
      });
    };
    await expect(
      downloadVerifiedReleaseArtifact({ tag: "v9.9.9", fetchImpl, env: {}, trustedDids: [signer.did] })
    ).rejects.toThrow(/Tarball exceeds maximum allowed size of 50 MB/);
  });
});

describe("sign-release-manifest: PORTALESS_RELEASE_SIGNING_KEY normalization (fixes v0.2.6 DECODER error)", () => {
  let loadSigningKeyFromEnv: (raw: unknown) => { did: string; signBytes: (b: Uint8Array) => Uint8Array };
  let normalizeSigningKeyMaterial: (raw: unknown) => string;

  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const jwkJson = JSON.stringify(privateKey.export({ format: "jwk" }));
  const rawSeedB64Url = Buffer.from(privateKey.export({ format: "jwk" }).d, "base64url").toString("base64url");
  const rawSeedHex = Buffer.from(privateKey.export({ format: "jwk" }).d, "base64url").toString("hex");

  beforeAll(async () => {
    ({ loadSigningKeyFromEnv, normalizeSigningKeyMaterial } = await import(
      "../../scripts/sign-release-manifest.mjs"
    ));
  });

  it("accepts a plain PKCS#8 PEM and derives the did:key", () => {
    const key = loadSigningKeyFromEnv(pem);
    expect(key.did).toMatch(/^did:key:z[1-9A-HJ-NP-Za-km-z]+$/);
    // the signature it produces verifies against the same did
    return verifyReleaseManifestSignature(
      (() => {
        const unsigned = buildUnsignedManifest({ signerDid: key.did });
        const payload = new TextEncoder().encode(canonicalReleaseManifestPayload(unsigned));
        return { ...unsigned, signature: Buffer.from(key.signBytes(payload)).toString("base64url") };
      })(),
      [key.did]
    ).then((res) => expect(res.valid).toBe(true));
  });

  it("accepts PEM with literal \\n escapes instead of real newlines", () => {
    const mangled = pem.replace(/\n/g, "\\n");
    expect(mangled).not.toContain("\n");
    expect(loadSigningKeyFromEnv(mangled).did).toBe(loadSigningKeyFromEnv(pem).did);
    expect(normalizeSigningKeyMaterial(mangled)).toContain("\n");
  });

  it("accepts PEM wrapped in double or single quotes (with literal \\n)", () => {
    const quoted = `"${pem.replace(/\n/g, "\\n")}"`;
    const quotedSingle = `'${pem.replace(/\n/g, "\\n")}'`;
    const expected = loadSigningKeyFromEnv(pem).did;
    expect(loadSigningKeyFromEnv(quoted).did).toBe(expected);
    expect(loadSigningKeyFromEnv(quotedSingle).did).toBe(expected);
  });

  it("accepts a PEM collapsed into a single line with spaces", () => {
    const oneLine = pem.replace(/\n/g, " ").trim();
    expect(oneLine).not.toContain("\n");
    expect(oneLine).toContain("-----BEGIN PRIVATE KEY-----");
    expect(loadSigningKeyFromEnv(oneLine).did).toBe(loadSigningKeyFromEnv(pem).did);
  });

  it("accepts a whole PEM block base64-encoded", () => {
    const b64 = Buffer.from(pem, "utf8").toString("base64");
    expect(b64).not.toContain("BEGIN");
    expect(loadSigningKeyFromEnv(b64).did).toBe(loadSigningKeyFromEnv(pem).did);
  });

  it("accepts JWK JSON, raw base64url seed and raw hex seed", () => {
    const expected = loadSigningKeyFromEnv(pem).did;
    expect(loadSigningKeyFromEnv(jwkJson).did).toBe(expected);
    expect(loadSigningKeyFromEnv(rawSeedB64Url).did).toBe(expected);
    expect(loadSigningKeyFromEnv(rawSeedHex).did).toBe(expected);
  });

  it("fails with a clear format hint and never prints the key material", () => {
    const garbage = "not-a-real-key-0123456789abcdef";
    let err: Error | null = null;
    try {
      loadSigningKeyFromEnv(garbage);
    } catch (e) {
      err = e as Error;
    }
    expect(err).not.toBeNull();
    expect(err!.message).toMatch(/PORTALESS_RELEASE_SIGNING_KEY/);
    expect(err!.message).toMatch(/PKCS#8|JWK|32-byte/);
    expect(err!.message).not.toContain(garbage);
    expect(() => loadSigningKeyFromEnv("")).toThrow(/not set/);
    expect(() => loadSigningKeyFromEnv(undefined)).toThrow(/not set/);
  });
});

describe("zero-deps: firma/upgrade corren sin node_modules (sign-release-manifest.yml hace checkout SIN npm ci)", () => {
  const ZERO_DEPS_FILES = [
    "src/lib/node-certificate-core.mjs",
    "scripts/sign-release-manifest.mjs",
    "scripts/upgrade-core.mjs",
    "src/lib/core-upgrade-core.mjs",
    "src/lib/ed25519-signing-core.mjs",
    // v0.13.0: trust anchors; lo importa core-upgrade-core.mjs (zero-deps).
    "src/lib/pqc-key-pins.mjs",
    // M-11 (Ola 4 PR-1): SSOT de raíces; la importan ed25519-signing-core.mjs
    // y pqc-key-pins.mjs por ruta relativa pura (zero-deps).
    "src/lib/trust-roots.mjs",
  ];

  it("never adds a new trust-adapter subpath in satellite src/functions and delivers every new phase-6 core file", async () => {
    const { extractSpecifiers } = await import("../../scripts/check-architecture-boundaries.mjs");
    const existingSubpaths = new Set(["provenance-core", "voter-reputation-core", "certification-core", "trust-policy-core", "provenance-signer", "provenance-store", "provenance-anchor", "ranking-math", "trust-ledger", "url-guard", "commerce-store", "commerce-catalog"]);
    function inspect(dir: string) {
      for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${entry.name}`;
        if (entry.isDirectory()) inspect(rel);
        else if (/\.(?:ts|js|mjs|astro)$/.test(rel)) for (const { specifier } of extractSpecifiers(readFileSync(join(root, rel), "utf8"))) {
          const prefix = "@portaless/trust-storage-adapters/";
          if (specifier.startsWith(prefix)) expect(existingSubpaths.has(specifier.slice(prefix.length)), `${rel}: ${specifier}`).toBe(true);
        }
      }
    }
    inspect("src"); inspect("functions");
    for (const rel of ["src/lib/node-certificate-core.mjs", "src/lib/node-trust-render.ts", "src/lib/provenance-policy-core.mjs", "src/pages/api/node-trust.json.ts", "functions/_shared/node-certificates.js"]) {
      expect(isCoreManagedPath(rel, manifest), rel).toBe(true);
    }
  });

  it("v0.13.0: src/lib/pqc-key-pins.mjs viaja a los satelites (cubierto por corePaths)", () => {
    // El updater lo importa: si no se entregara, el satelite fallaria al
    // arrancar con ERR_MODULE_NOT_FOUND tras actualizar.
    expect(manifest.corePaths).toContain("src/lib/");
    expect(isCoreManagedPath("src/lib/pqc-key-pins.mjs", manifest)).toBe(true);
    expect(readFileSync(join(root, "src/lib/core-upgrade-core.mjs"), "utf8")).toContain(
      'from "./pqc-key-pins.mjs"'
    );
  });

  it("updater and new certificate core only import node:* or relative paths (never bare/workspace packages)", async () => {
    const { extractSpecifiers } = await import("../../scripts/check-architecture-boundaries.mjs");
    for (const rel of ZERO_DEPS_FILES) {
      const specs = extractSpecifiers(readFileSync(join(root, rel), "utf8")).map((s) => s.specifier);
      for (const spec of specs) {
        expect(
          spec.startsWith("node:") || spec.startsWith("./") || spec.startsWith("../"),
          `${rel} importa un paquete bare (requeriria node_modules): ${spec}`
        ).toBe(true);
      }
    }
    // sanity: el extractor encontro imports en los scripts (que si los tienen)
    const scriptSpecs = extractSpecifiers(readFileSync(join(root, "scripts/sign-release-manifest.mjs"), "utf8"));
    expect(scriptSpecs.length).toBeGreaterThan(0);
  });

  it("node scripts/*.mjs --help arranca en un checkout temporal SIN node_modules", () => {
    const tmp = mkdtempSync(join(tmpdir(), "portaless-zero-deps-"));
    try {
      mkdirSync(join(tmp, "scripts"), { recursive: true });
      mkdirSync(join(tmp, "src/lib"), { recursive: true });
      copyFileSync(join(root, "scripts/sign-release-manifest.mjs"), join(tmp, "scripts/sign-release-manifest.mjs"));
      copyFileSync(join(root, "scripts/upgrade-core.mjs"), join(tmp, "scripts/upgrade-core.mjs"));
      copyFileSync(join(root, "src/lib/core-upgrade-core.mjs"), join(tmp, "src/lib/core-upgrade-core.mjs"));
      copyFileSync(join(root, "src/lib/ed25519-signing-core.mjs"), join(tmp, "src/lib/ed25519-signing-core.mjs"));
      copyFileSync(join(root, "src/lib/pqc-key-pins.mjs"), join(tmp, "src/lib/pqc-key-pins.mjs"));
      copyFileSync(join(root, "src/lib/trust-roots.mjs"), join(tmp, "src/lib/trust-roots.mjs"));
      copyFileSync(join(root, "src/lib/node-certificate-core.mjs"), join(tmp, "src/lib/node-certificate-core.mjs"));
      execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(join(tmp, "src/lib/node-certificate-core.mjs"))})`]);
      // sin node_modules: cualquier import bare lanzaria ERR_MODULE_NOT_FOUND
      expect(existsSync(join(tmp, "node_modules"))).toBe(false);
      for (const script of ["sign-release-manifest.mjs", "upgrade-core.mjs"]) {
        const res = spawnSync("node", [join(tmp, "scripts", script), "--help"], { encoding: "utf8" });
        const errText = `${res.stderr ?? ""}`;
        expect(errText, `${script} fallo al importar: ${errText}`).not.toContain("ERR_MODULE_NOT_FOUND");
        expect(errText).not.toContain("Cannot find package");
        expect(res.status, `${script} --help deberia salir 0: ${errText}`).toBe(0);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// v0.13.0 — pinning de la clave ML-DSA-65 del release manifest (trust anchor).
// Vector: un CRQC rompe Ed25519 y re-firma el manifest con una ML-DSA-65
// propia que el propio manifest declara. Con pin, esa sustitucion se rechaza.
// ---------------------------------------------------------------------------
describe("v0.13.0: release manifest con clave ML-DSA-65 pineada", () => {
  const PIN_SEED = new Uint8Array(32).fill(7);
  const OTHER_SEED = new Uint8Array(32).fill(9);

  function verifyMlDsa65(payloadBytes: Uint8Array, mlDsa65B64u: string, mlDsa65PublicKeyB64u: string) {
    try {
      return ml_dsa65.verify(
        new Uint8Array(Buffer.from(mlDsa65B64u, "base64url")),
        payloadBytes,
        new Uint8Array(Buffer.from(mlDsa65PublicKeyB64u, "base64url"))
      );
    } catch {
      return false;
    }
  }

  async function hybridManifest(signer: { did: string; signManifest: (m: Record<string, unknown>) => Promise<any> }, seed: Uint8Array) {
    const { publicKey, secretKey } = ml_dsa65.keygen(seed);
    const pqcPublicKey = toBase64Url(publicKey);
    const withKey = {
      ...buildUnsignedManifest({ signerDid: signer.did }),
      pqc: { alg: "ed25519+ml-dsa-65", mlDsa65PublicKey: pqcPublicKey },
    };
    const payload = new TextEncoder().encode(canonicalReleaseManifestPayload(withKey));
    const mlSig = toBase64Url(ml_dsa65.sign(payload, secretKey));
    return {
      manifest: await signer.signManifest({ ...withKey, pqc: { ...withKey.pqc, mlDsa65: mlSig } }),
      pinnedPublicKey: pqcPublicKey,
    };
  }

  it("acepta el manifest hibrido cuando el pin coincide con la clave declarada", async () => {
    const signer = await createReleaseSigner();
    const { manifest, pinnedPublicKey } = await hybridManifest(signer, PIN_SEED);
    const res = await verifyReleaseManifestSignature(manifest, [signer.did], {
      verifyMlDsa65,
      expectedMlDsa65PublicKeyB64u: pinnedPublicKey,
    });
    expect(res).toMatchObject({ valid: true, reason: "ok" });
  });

  it("rechaza pqc_pinned_key_mismatch si el manifest sustituye la clave pineada", async () => {
    const signer = await createReleaseSigner();
    const { manifest } = await hybridManifest(signer, PIN_SEED);
    const foreignPin = toBase64Url(ml_dsa65.keygen(OTHER_SEED).publicKey);
    const res = await verifyReleaseManifestSignature(manifest, [signer.did], {
      verifyMlDsa65,
      expectedMlDsa65PublicKeyB64u: foreignPin,
    });
    expect(res).toMatchObject({ valid: false, reason: "pqc_pinned_key_mismatch" });
  });

  it("rechaza pqc_pin_missing_envelope si el firmante pineado trae solo Ed25519", async () => {
    const signer = await createReleaseSigner();
    const legacy = await signer.signManifest(buildUnsignedManifest({ signerDid: signer.did }));
    const pinned = toBase64Url(ml_dsa65.keygen(PIN_SEED).publicKey);
    const res = await verifyReleaseManifestSignature(legacy, [signer.did], {
      verifyMlDsa65,
      expectedMlDsa65PublicKeyB64u: pinned,
    });
    expect(res).toMatchObject({ valid: false, reason: "pqc_pin_missing_envelope" });
  });

  it("sin pin el comportamiento es el de v0.12.1 (retrocompatible)", async () => {
    const signer = await createReleaseSigner();
    const { manifest } = await hybridManifest(signer, PIN_SEED);
    const res = await verifyReleaseManifestSignature(manifest, [signer.did], { verifyMlDsa65 });
    expect(res).toMatchObject({ valid: true, reason: "ok" });
  });

  it("resolveReleaseMlDsa65Pin lee el mapa de trust anchors y el pin unico", () => {
    const pin = toBase64Url(ml_dsa65.keygen(PIN_SEED).publicKey);
    const did = "did:key:z6MkExampleReleaseSigner";
    expect(resolveReleaseMlDsa65Pin({}, did)).toBeNull();
    expect(resolveReleaseMlDsa65Pin({ PORTALESS_PQC_KEY_PINS: JSON.stringify({ [did]: pin }) }, did)).toBe(pin);
    // Un DID ausente del mapa no hereda el pin de otro.
    expect(
      resolveReleaseMlDsa65Pin({ PORTALESS_PQC_KEY_PINS: JSON.stringify({ "did:key:z6MkOther": pin }) }, did)
    ).toBeNull();
    // Pin unico del updater (sin mapa).
    expect(resolveReleaseMlDsa65Pin({ PORTALESS_RELEASE_MLDSA65_PIN: pin }, did)).toBe(pin);
    // Configuracion invalida: falla cerrado, nunca "sin pinning".
    expect(() => resolveReleaseMlDsa65Pin({ PORTALESS_PQC_KEY_PINS: "{not-json" }, did)).toThrow();
    expect(() => resolveReleaseMlDsa65Pin({ PORTALESS_PQC_KEY_PINS: JSON.stringify({ [did]: "no b64u!" }) }, did)).toThrow();
  });
});

// ---------------------------------------------------------------------------
// v2.3.8 (P1) — kid del release manifest v2 derivado de los BYTES de la
// clave pública. Regresión: antes se hasheaba el string base64url y
// new Uint8Array(str) producía 0 bytes -> kid siempre "k-e3b0c44298fc1c14".
// ---------------------------------------------------------------------------
describe("v2.3.8: kid del release manifest v2 = k- + sha256(bytes clave pública).slice(0,16)", () => {
  it("firma un manifiesto v2 real y el kid no es el hash vacío ni deriva del string base64url", async () => {
    const { signReleaseManifest, loadSigningKeyFromEnv } = await import(
      "../../scripts/sign-release-manifest.mjs"
    );
    const { privateKey } = generateKeyPairSync("ed25519");
    const rawSeedHex = Buffer.from(privateKey.export({ format: "jwk" }).d as string, "base64url").toString("hex");
    const signingKey = loadSigningKeyFromEnv(rawSeedHex);

    const dir = mkdtempSync(join(tmpdir(), "portaless-kid-v238-"));
    try {
      const tarballPath = join(dir, "release.tar.gz");
      writeFileSync(tarballPath, Buffer.from("portaless-v238-kid-regression-tarball"));

      const manifest = await signReleaseManifest({
        tag: "v9.9.9",
        tarball: tarballPath,
        signingKey,
        pqcSeed: Buffer.from(new Uint8Array(32).fill(11)).toString("hex"),
        publishedAt: "2026-12-30T00:00:00.000Z",
      });

      expect(manifest.schemaVersion).toBe(2);
      expect(manifest.kid).toMatch(/^k-[0-9a-f]{16}$/);
      // P1: nunca más el SHA-256 de la cadena vacía.
      expect(manifest.kid).not.toBe("k-e3b0c44298fc1c14");

      // El kid debe coincidir EXACTAMENTE con el SHA-256 de los bytes crudos
      // de la clave pública ML-DSA-65 que el propio manifiesto declara.
      const publicKeyBytes = new Uint8Array(Buffer.from(manifest.pqc.mlDsa65PublicKey, "base64url"));
      expect(publicKeyBytes.byteLength).toBeGreaterThan(0);
      const expectedKid = `k-${(await sha256HexOf(publicKeyBytes)).slice(0, 16)}`;
      expect(manifest.kid).toBe(expectedKid);

      // Y NO debe ser el hash del string base64url (el bug previo).
      const wrongKid = `k-${(await sha256HexOf(new TextEncoder().encode(manifest.pqc.mlDsa65PublicKey))).slice(0, 16)}`;
      expect(manifest.kid).not.toBe(wrongKid);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// v1.9.0 (Fase 2, Lote 2.3) — Release Manifest dual v1 | v2
// ---------------------------------------------------------------------------
describe("v1.9.0: release manifest dual v1 | v2 (portaless-release-manifest/v2)", () => {
  const V2_SEED = new Uint8Array(32).fill(11);

  function verifyMlDsa65(payloadBytes: Uint8Array, mlDsa65B64u: string, mlDsa65PublicKeyB64u: string) {
    try {
      return ml_dsa65.verify(
        new Uint8Array(Buffer.from(mlDsa65B64u, "base64url")),
        payloadBytes,
        new Uint8Array(Buffer.from(mlDsa65PublicKeyB64u, "base64url"))
      );
    } catch {
      return false;
    }
  }

  async function buildSignedV2Manifest(
    signer: { did: string; signManifest: (m: Record<string, unknown>) => Promise<any> },
    overrides: Record<string, unknown> = {}
  ) {
    const { publicKey, secretKey } = ml_dsa65.keygen(V2_SEED);
    const pqcPublicKey = toBase64Url(publicKey);
    const base = {
      ...buildUnsignedManifest({
        schema: "portaless-release-manifest/v2",
        schemaVersion: 2,
        alg: "ed25519+ml-dsa-65",
        kid: "release-key-2026-q4",
        signerDid: signer.did,
        ...overrides,
      }),
      pqc: { alg: "ed25519+ml-dsa-65", mlDsa65PublicKey: pqcPublicKey },
    };
    const payload = new TextEncoder().encode(canonicalReleaseManifestPayload(base));
    const mlSig = toBase64Url(ml_dsa65.sign(payload, secretKey));
    return {
      manifest: await signer.signManifest({ ...base, pqc: { ...base.pqc, mlDsa65: mlSig } }),
      pqcPublicKey,
    };
  }

  it("round-trip v2 válido con schema, alg y kid firmados por Ed25519 + ML-DSA-65", async () => {
    const signer = await createReleaseSigner();
    const { manifest: m2, pqcPublicKey } = await buildSignedV2Manifest(signer);

    const shape = validateReleaseManifestShape(m2, { repo: "geroiloyola/portaless", tag: "v9.9.9" });
    expect(shape).toEqual({ valid: true, reasons: [] });

    const res = await verifyReleaseManifestSignature(m2, [signer.did], {
      verifyMlDsa65,
      expectedMlDsa65PublicKeyB64u: pqcPublicKey,
    });
    expect(res).toEqual({ valid: true, reason: "ok", signerDid: signer.did });
  });

  it("rechaza sustitución de alg y de kid en v2 (ambos van dentro del payload canónico firmado)", async () => {
    const signer = await createReleaseSigner();
    const { manifest: m2 } = await buildSignedV2Manifest(signer);

    // Sustitución de alg -> fail-closed invalid_alg (sin fallback a v1).
    const badAlg = await verifyReleaseManifestSignature({ ...m2, alg: "ed25519" }, [signer.did], { verifyMlDsa65 });
    expect(badAlg).toMatchObject({ valid: false, reason: "invalid_alg" });

    // Sustitución de kid -> el payload canónico cambia y la firma Ed25519 falla.
    const badKid = await verifyReleaseManifestSignature({ ...m2, kid: "attacker-kid" }, [signer.did], { verifyMlDsa65 });
    expect(badKid).toMatchObject({ valid: false, reason: "invalid_ed25519_signature" });

    // kid vacío o solo espacios -> fail-closed missing_kid.
    for (const emptyKid of ["", "   ", undefined]) {
      const res = await verifyReleaseManifestSignature({ ...m2, kid: emptyKid }, [signer.did], { verifyMlDsa65 });
      expect(res).toMatchObject({ valid: false, reason: "missing_kid" });
    }
  });

  it("rechaza schema desconocido o versión inconsistente (fail-closed) y ausencia de verifyMlDsa65 (pqc_unavailable)", async () => {
    const signer = await createReleaseSigner();
    const { manifest: m2 } = await buildSignedV2Manifest(signer);

    for (const bad of [
      { ...m2, schema: "portaless-release-manifest/v3" },
      { ...m2, schema: "portaless-release-manifest/v2", schemaVersion: 1 },
      { ...m2, schema: undefined, schemaVersion: 2 },
      { ...m2, schema: "unknown", schemaVersion: 1 },
    ]) {
      const shape = validateReleaseManifestShape(bad, { repo: "geroiloyola/portaless", tag: "v9.9.9" });
      expect(shape.valid).toBe(false);
      expect(shape.reasons).toContain("unsupported_schema_version");

      const sig = await verifyReleaseManifestSignature(bad, [signer.did], { verifyMlDsa65 });
      expect(sig).toMatchObject({ valid: false, reason: "unsupported_schema_version" });
    }

    // Sin callback verifyMlDsa65 en v2 -> pqc_unavailable (fail-closed, sin fallback a v1).
    const noPqc = await verifyReleaseManifestSignature(m2, [signer.did]);
    expect(noPqc).toMatchObject({ valid: false, reason: "pqc_unavailable" });
  });

  it("carga adaptador ML-DSA-65 externo vía PORTALESS_PQC_ML_DSA_IMPL=file://... y valida/rechaza manifiestos v2 fail-closed", async () => {
    const { pathToFileURL } = await import("node:url");
    const { makeMlDsa65VerifierLazy } = await import("../../scripts/upgrade-core.mjs");

    const dir = mkdtempSync(join(tmpdir(), "portaless-pqc-impl-test-"));
    const prevEnv = process.env.PORTALESS_PQC_ML_DSA_IMPL;
    try {
      const adapterPath = join(dir, "pqc-ml-dsa-impl.mjs");
      const nobleUrl = pathToFileURL(
        join(root, "node_modules/@noble/post-quantum/ml-dsa.js")
      ).href;
      writeFileSync(
        adapterPath,
        [
          `import { ml_dsa65 } from ${JSON.stringify(nobleUrl)};`,
          `function decodeB64Url(input) {`,
          `  const b64 = String(input).replace(/-/g, "+").replace(/_/g, "/");`,
          `  return Uint8Array.from(Buffer.from(b64, "base64"));`,
          `}`,
          `export function verifyMlDsa65B64u(payloadBytes, signatureB64u, publicKeyB64u) {`,
          `  try {`,
          `    const sig = decodeB64Url(signatureB64u);`,
          `    const pub = decodeB64Url(publicKeyB64u);`,
          `    if (!sig.length || !pub.length) return false;`,
          `    return ml_dsa65.verify(sig, payloadBytes, pub);`,
          `  } catch { return false; }`,
          `}`,
        ].join("\n"),
        "utf8"
      );

      process.env.PORTALESS_PQC_ML_DSA_IMPL = pathToFileURL(adapterPath).href;
      const loadedVerifier = await makeMlDsa65VerifierLazy();
      expect(typeof loadedVerifier).toBe("function");

      const signer = await createReleaseSigner();
      const { manifest: m2, pqcPublicKey } = await buildSignedV2Manifest(signer);

      const okRes = await verifyReleaseManifestSignature(m2, [signer.did], {
        verifyMlDsa65: loadedVerifier!,
        expectedMlDsa65PublicKeyB64u: pqcPublicKey,
      });
      expect(okRes).toEqual({ valid: true, reason: "ok", signerDid: signer.did });

      // Alterar 1 byte de la firma ML-DSA-65 -> rechazo fail-closed
      const origSig = String(m2.pqc.mlDsa65);
      const tamperedSig = (origSig[0] === "A" ? "B" : "A") + origSig.slice(1);
      const badRes = await verifyReleaseManifestSignature(
        { ...m2, pqc: { ...m2.pqc, mlDsa65: tamperedSig } },
        [signer.did],
        {
          verifyMlDsa65: loadedVerifier!,
          expectedMlDsa65PublicKeyB64u: pqcPublicKey,
        }
      );
      expect(badRes.valid).toBe(false);
    } finally {
      if (prevEnv === undefined) delete process.env.PORTALESS_PQC_ML_DSA_IMPL;
      else process.env.PORTALESS_PQC_ML_DSA_IMPL = prevEnv;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
