import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  compareSemver,
  isCoreManagedPath,
  isSafeRelativePath,
  isUserOwnedPath,
  isValidReleaseTag,
  planCoreUpgrade,
  resolveAppliedVersion,
  type CoreManifest,
} from "../../src/lib/core-upgrade";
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
