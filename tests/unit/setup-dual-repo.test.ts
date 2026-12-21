import { describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_CORE_TAG,
  PUBLIC_SYNC_CONFIG_SCHEMA,
  redactSecret,
  renderPublicSyncConfig,
  renderPublishToPublicWorkflow,
  runIsolationSmokeTest,
  setPublicSyncSecret,
  validateSetupDualRepoOptions,
} from "../../scripts/lib/setup-dual-repo-core.mjs";

const ROOT = join(__dirname, "../..");

describe("PR 2B — npm run setup:dual-repo core & CLI security", () => {
  describe("validateSetupDualRepoOptions (fail-closed)", () => {
    it("accepts valid private and public repository options with defaults", () => {
      const res = validateSetupDualRepoOptions({
        privRepo: "alice/alice-priv",
        publicRepo: "alice/alice.github.io",
      });
      expect(res).toEqual({
        ok: true,
        options: {
          privRepo: "alice/alice-priv",
          publicRepo: "alice/alice.github.io",
          targetBranch: "main",
          deliveryMode: "pr",
          coreTag: DEFAULT_CORE_TAG,
        },
      });
      expect(DEFAULT_CORE_TAG).toBe("v2.3.0");
    });

    it("rejects traversal, leading hyphens, self-sync (case-insensitive), bad deliveryMode, bad coreTag, and CLI secret flags", () => {
      expect(
        validateSetupDualRepoOptions({ privRepo: "alice/../evil", publicRepo: "alice/site" })
      ).toMatchObject({ ok: false, code: "invalid_priv_repo" });
      expect(
        validateSetupDualRepoOptions({ privRepo: "-alice/priv", publicRepo: "alice/site" })
      ).toMatchObject({ ok: false, code: "invalid_priv_repo" });
      expect(
        validateSetupDualRepoOptions({ privRepo: "alice/priv", publicRepo: "alice/-site" })
      ).toMatchObject({ ok: false, code: "invalid_public_repo" });
      expect(
        validateSetupDualRepoOptions({ privRepo: "Alice/Site", publicRepo: "alice/site" })
      ).toMatchObject({ ok: false, code: "self_sync_forbidden" });
      expect(
        validateSetupDualRepoOptions({
          privRepo: "alice/priv",
          publicRepo: "alice/site",
          deliveryMode: "force",
        })
      ).toMatchObject({ ok: false, code: "invalid_delivery_mode" });
      expect(
        validateSetupDualRepoOptions({
          privRepo: "alice/priv",
          publicRepo: "alice/site",
          coreTag: "main",
        })
      ).toMatchObject({ ok: false, code: "invalid_core_tag" });

      expect(() =>
        validateSetupDualRepoOptions({
          privRepo: "alice/priv",
          publicRepo: "alice/site",
          rawArgv: ["--priv-repo", "alice/priv", "--token", "nope"],
        })
      ).toThrow(/FORBIDDEN_CLI_SECRET/);

      expect(() =>
        validateSetupDualRepoOptions({
          privRepo: "alice/priv",
          publicRepo: "alice/site",
          rawArgv: ["--pat=nope"],
        })
      ).toThrow(/FORBIDDEN_CLI_SECRET/);
    });
  });

  describe("deterministic renderers & official template", () => {
    it("renders publish-to-public workflow pinned to @v2.3.0 with minimal permissions and blocks YAML injection", () => {
      const yaml = renderPublishToPublicWorkflow({
        targetRepo: "alice/alice.github.io",
        targetBranch: "main",
      });
      expect(yaml).toContain("permissions:\n  contents: read");
      expect(yaml).toContain("uses: geroiloyola/portaless/.github/workflows/sync-public-projection.yml@v2.3.0");
      expect(yaml).toContain("target_repo: alice/alice.github.io");
      expect(yaml).toContain("target_branch: main");
      expect(yaml).toContain("PUBLIC_SYNC_TOKEN: ${{ secrets.PUBLIC_SYNC_TOKEN }}");

      expect(() =>
        renderPublishToPublicWorkflow({ targetRepo: "alice/site\nrun: pwn" })
      ).toThrow();
    });

    it("renders clean non-secret public-sync config JSON", () => {
      const json = renderPublicSyncConfig({
        targetRepo: "alice/alice.github.io",
        targetBranch: "main",
        deliveryMode: "pr",
      });
      expect(JSON.parse(json)).toEqual({
        schema: PUBLIC_SYNC_CONFIG_SCHEMA,
        targetRepo: "alice/alice.github.io",
        targetBranch: "main",
        deliveryMode: "pr",
      });
    });

    it("ships infra/github-pages/publish-to-public.yml pinned to @v2.3.0 with contents: read and dry_run: true default", () => {
      const template = readFileSync(join(ROOT, "infra/github-pages/publish-to-public.yml"), "utf8");
      expect(template).toContain("permissions:\n  contents: read");
      expect(template).toContain("uses: geroiloyola/portaless/.github/workflows/sync-public-projection.yml@v2.3.0");
      expect(template).toContain("default: true");
      expect(template).toContain("PUBLIC_SYNC_TOKEN: ${{ secrets.PUBLIC_SYNC_TOKEN }}");
    });
  });

  describe("secret handling via stdin & error redaction", () => {
    it("passes PUBLIC_SYNC_TOKEN via stdin (never argv) and redacts secret from gh failures", () => {
      const syntheticPat = ["github_", "pat_", "test1234567890abcdef"].join("");

      expect(redactSecret(`token=${syntheticPat} failed`, syntheticPat)).toBe("token=[REDACTED] failed");

      const okExec = vi.fn(() => "");
      const res = setPublicSyncSecret({
        privRepo: "alice/alice-priv",
        token: syntheticPat,
        execFileSyncImpl: okExec as unknown as typeof execFileSync,
      });
      expect(res).toEqual({ ok: true, secretName: "PUBLIC_SYNC_TOKEN", repo: "alice/alice-priv" });
      expect(okExec).toHaveBeenCalledTimes(1);
      const [cmd, args, opts] = okExec.mock.calls[0] as unknown as [string, string[], { input?: string }];
      expect(cmd).toBe("gh");
      expect(args).toEqual(["secret", "set", "PUBLIC_SYNC_TOKEN", "--repo", "alice/alice-priv"]);
      expect(args.join(" ")).not.toContain(syntheticPat);
      expect(opts.input).toBe(`${syntheticPat}\n`);

      const failExec = vi.fn(() => {
        const err = new Error(`gh failed with ${syntheticPat}`) as Error & { stderr?: string };
        err.stderr = `HTTP 403 rejecting ${syntheticPat}`;
        throw err;
      });

      let caught = "";
      try {
        setPublicSyncSecret({
          privRepo: "alice/alice-priv",
          token: syntheticPat,
          execFileSyncImpl: failExec as unknown as typeof execFileSync,
        });
      } catch (err) {
        caught = err instanceof Error ? err.message : String(err);
      }
      expect(caught).toContain("[REDACTED]");
      expect(caught).not.toContain(syntheticPat);
    });
  });

  describe("real Sanitizer Gate isolation smoke test", () => {
    it("retains drafts and private posts, strips internal frontmatter, and cleans up os.tmpdir()", async () => {
      const smoke = await runIsolationSmokeTest();
      expect(smoke.ok).toBe(true);
      expect(smoke.cleaned).toBe(true);
      expect(existsSync(smoke.tmpDir)).toBe(false);
      expect(smoke.summary.excludedDrafts).toBe(1);
      expect(smoke.summary.excludedPrivate).toBe(1);
      expect(smoke.summary.includedFiles).toBe(1);
      expect(smoke.summary.strippedFrontmatterKeys).toBeGreaterThanOrEqual(1);
      expect(smoke.files.map((f) => f.path)).toEqual(["src/content/posts/smoke-public.md"]);
    });
  });

  describe("CLI offline execution (--smoke-only and --dry-run)", () => {
    it("runs --smoke-only --json and --dry-run --json cleanly without calling gh or writing files", () => {
      const smokeOut = execFileSync(
        "node",
        [join(ROOT, "scripts/setup-dual-repo.mjs"), "--smoke-only", "--json"],
        { encoding: "utf8" }
      );
      const smokeJson = JSON.parse(smokeOut);
      expect(smokeJson.ok).toBe(true);
      expect(smokeJson.mode).toBe("smoke-only");
      expect(smokeJson.smokeTest.summary.excludedDrafts).toBe(1);
      expect(smokeJson.smokeTest.summary.excludedPrivate).toBe(1);
      expect(smokeJson.smokeTest.summary.includedFiles).toBe(1);

      const dryOut = execFileSync(
        "node",
        [
          join(ROOT, "scripts/setup-dual-repo.mjs"),
          "--priv-repo",
          "alice/alice-priv",
          "--public-repo",
          "alice/alice.github.io",
          "--dry-run",
          "--json",
        ],
        { encoding: "utf8" }
      );
      const dryJson = JSON.parse(dryOut);
      expect(dryJson.ok).toBe(true);
      expect(dryJson.dryRun).toBe(true);
      expect(dryJson.secretConfigured).toBe(false);
      expect(dryJson.options.coreTag).toBe("v2.3.0");
      expect(dryJson.smokeTest.cleaned).toBe(true);
    });
  });
});
