import { describe, expect, it, vi } from "vitest";
import {
  GitHubDirectError,
  findOpenPublicProjectionPr,
  getRepoVisibility,
  listPublicProjectionRuns,
  triggerPublicProjectionWorkflow,
  validateAllowedRepoPath,
  type GitHubSessionConfig,
} from "../../src/lib/github-direct-commit";
import {
  PUBLIC_SYNC_CONFIG_PATH,
  PUBLIC_SYNC_CONFIG_SCHEMA,
  buildGuidedSetupLinks,
  computeLocalProjectionPreview,
  createSingleFlightPoller,
  serializePublicSyncConfig,
  validatePublicSyncConfig,
} from "../../src/lib/admin/public-sync-controller";
import {
  REPO_VISIBILITY_CACHE_PREFIX,
  REPO_VISIBILITY_CACHE_TTL_MS,
  clearRepoVisibilityCache,
  readCachedRepoVisibility,
  writeCachedRepoVisibility,
} from "../../src/lib/admin/shell-controller";
import { ADMIN_I18N } from "../../src/lib/admin/admin-i18n";
import { ADMIN_UI_DICTIONARY, ADMIN_UI_LANGS } from "../../src/lib/admin/i18n";
import { getCapabilities } from "../../src/lib/admin-capabilities";
import { ADMIN_NAV_ITEMS } from "../../src/lib/admin/nav-registry";

const BASE_CFG: GitHubSessionConfig = {
  repo: "alice/alice-priv",
  branch: "main",
  profile: "starter",
  token: ["github", "_pat_", "synthetic_test_token_123456"].join(""),
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("PR 2A — /admin/public-sync native UI & GitHub Direct security", () => {
  describe("validateAllowedRepoPath allowlist", () => {
    it("allows src/config/public-sync.json and continues rejecting workflows, secrets, and backups", () => {
      expect(validateAllowedRepoPath(PUBLIC_SYNC_CONFIG_PATH, "starter")).toBe("src/config/public-sync.json");
      expect(validateAllowedRepoPath(".github/workflows/publish-to-public.yml", "starter")).toBeNull();
      expect(validateAllowedRepoPath(".github/workflows/sync-public-projection.yml", "starter")).toBeNull();
      expect(validateAllowedRepoPath(".env", "starter")).toBeNull();
      expect(validateAllowedRepoPath(".env.local", "starter")).toBeNull();
      expect(validateAllowedRepoPath("backups/x.json", "starter")).toBeNull();
      expect(validateAllowedRepoPath("src/config/private-secrets.json", "starter")).toBeNull();
      expect(validateAllowedRepoPath("src/config/../.env", "starter")).toBeNull();
    });
  });

  describe("validatePublicSyncConfig (fail-closed + strict strip)", () => {
    it("accepts valid config and strips any extra or secret properties", () => {
      const res = validatePublicSyncConfig(
        {
          targetRepo: "alice/alice.github.io",
          targetBranch: "main",
          deliveryMode: "pr",
          token: "should-never-persist",
          secret: "also-stripped",
          extraField: 123,
        },
        "alice/alice-priv"
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.config).toEqual({
        schema: PUBLIC_SYNC_CONFIG_SCHEMA,
        targetRepo: "alice/alice.github.io",
        targetBranch: "main",
        deliveryMode: "pr",
      });
      const serialized = serializePublicSyncConfig(res.config);
      expect(serialized).not.toContain("should-never-persist");
      expect(serialized).not.toContain("also-stripped");
      expect(serialized).not.toContain("extraField");
    });

    it("rejects traversal, leading hyphens, self-sync (case-insensitive), invalid branch, and invalid deliveryMode", () => {
      expect(validatePublicSyncConfig({ targetRepo: "alice/../evil" }, "alice/alice-priv")).toMatchObject({
        ok: false,
        code: "invalid_target_repo",
      });
      expect(validatePublicSyncConfig({ targetRepo: "-alice/site" }, "alice/alice-priv")).toMatchObject({
        ok: false,
        code: "invalid_target_repo",
      });
      expect(validatePublicSyncConfig({ targetRepo: "alice/-site" }, "alice/alice-priv")).toMatchObject({
        ok: false,
        code: "invalid_target_repo",
      });
      expect(validatePublicSyncConfig({ targetRepo: "ALICE/Alice-Priv" }, "alice/alice-priv")).toMatchObject({
        ok: false,
        code: "self_sync_forbidden",
      });
      expect(
        validatePublicSyncConfig({ targetRepo: "alice/alice.github.io", targetBranch: "-main" }, "alice/alice-priv")
      ).toMatchObject({
        ok: false,
        code: "invalid_target_branch",
      });
      expect(
        validatePublicSyncConfig({ targetRepo: "alice/alice.github.io", deliveryMode: "force" }, "alice/alice-priv")
      ).toMatchObject({
        ok: false,
        code: "invalid_delivery_mode",
      });
    });
  });

  describe("computeLocalProjectionPreview", () => {
    it("accurately counts ready, draft, private, future-scheduled, and invalid frontmatter files", async () => {
      const preview = await computeLocalProjectionPreview({
        now: "2026-12-20T12:00:00Z",
        files: [
          {
            path: "src/content/blog/published.md",
            content: "---\ntitle: Hello\ndraft: false\npublishAt: 2026-12-19T12:00:00Z\n---\nBody",
          },
          {
            path: "src/content/blog/draft-bool.md",
            content: "---\ntitle: Draft 1\ndraft: true\n---\nSecret draft",
          },
          {
            path: "src/content/blog/draft-str.md",
            content: '---\ntitle: Draft 2\ndraft: "true"\n---\nSecret draft string',
          },
          {
            path: "src/content/blog/private-note.md",
            content: "---\ntitle: Private\nprivate: true\n---\nPrivate note",
          },
          {
            path: "src/content/blog/future-post.md",
            content: "---\ntitle: Future\npublishAt: 2027-01-01T00:00:00Z\n---\nScheduled",
          },
          {
            path: "src/content/blog/broken-fm.md",
            content: "---\ntitle: Unclosed\nNo closing fence",
          },
          {
            path: "src/content/blog/ambiguous-draft.md",
            content: "---\ntitle: Ambiguous\ndraft: yes\n---\nAmbiguous boolean fails closed",
          },
        ],
      });

      expect(preview.totalScanned).toBe(7);
      expect(preview.readyToPublish).toBe(1);
      expect(preview.draftsProtected).toBe(2);
      expect(preview.privateProtected).toBe(1);
      expect(preview.scheduledProtected).toBe(1);
      expect(preview.invalidFrontmatter).toBe(2);
      expect(preview.invalidFiles).toEqual([
        "src/content/blog/broken-fm.md",
        "src/content/blog/ambiguous-draft.md",
      ]);
    });
  });

  describe("buildGuidedSetupLinks", () => {
    it("builds strict https://github.com/ URLs and clean workflow YAML pinned to v2.3.1 with dry_run: true default", () => {
      const links = buildGuidedSetupLinks({
        sourceOwner: "alice",
        sourceRepo: "alice-priv",
        sourceBranch: "main",
        targetRepo: "alice/alice.github.io",
        targetBranch: "main",
      });

      expect(links.createPatUrl).toBe("https://github.com/settings/personal-access-tokens/new");
      expect(links.createSecretUrl).toBe("https://github.com/alice/alice-priv/settings/secrets/actions/new");
      expect(links.createWorkflowUrl).toMatch(
        /^https:\/\/github\.com\/alice\/alice-priv\/new\/main\?filename=\.github%2Fworkflows%2Fpublish-to-public\.yml&value=/
      );
      expect(links.workflowYaml).toContain(
        "uses: geroiloyola/portaless/.github/workflows/sync-public-projection.yml@v2.3.1"
      );
      expect(links.workflowYaml).toContain("default: true");
      expect(links.workflowYaml).toContain("dry_run: ${{ inputs.dry_run }}");
      expect(links.workflowYaml).toContain("target_repo: alice/alice.github.io");
      expect(links.workflowYaml).toContain("target_branch: main");
      expect(links.workflowYaml).toContain("PUBLIC_SYNC_TOKEN: ${{ secrets.PUBLIC_SYNC_TOKEN }}");
    });

    it("rejects newline/YAML injection and self-sync in guided links", () => {
      expect(() =>
        buildGuidedSetupLinks({
          sourceOwner: "alice",
          sourceRepo: "alice-priv",
          targetRepo: "alice/site\nrun: pwn",
        })
      ).toThrow();
      expect(() =>
        buildGuidedSetupLinks({
          sourceOwner: "alice",
          sourceRepo: "alice-priv",
          targetRepo: "alice/alice-priv",
        })
      ).toThrow();
    });
  });

  describe("GitHub API helpers (mocked fetch on api.github.com)", () => {
    it("getRepoVisibility returns private=true and private=false accurately", async () => {
      const fetchPrivate = vi.fn(async (url: string | URL | Request) => {
        expect(String(url)).toBe("https://api.github.com/repos/alice/alice-priv");
        return jsonResponse({ private: true, full_name: "alice/alice-priv", default_branch: "main" });
      });
      const priv = await getRepoVisibility(BASE_CFG, fetchPrivate as unknown as typeof fetch);
      expect(priv).toEqual({ private: true, fullName: "alice/alice-priv", defaultBranch: "main" });

      const fetchPublic = vi.fn(async () =>
        jsonResponse({ private: false, full_name: "alice/alice.github.io", default_branch: "main" })
      );
      const pub = await getRepoVisibility(
        { ...BASE_CFG, repo: "alice/alice.github.io" },
        fetchPublic as unknown as typeof fetch
      );
      expect(pub.private).toBe(false);
    });

    it("triggerPublicProjectionWorkflow dispatches on 204 and maps 404 to workflow_not_installed", async () => {
      const fetch204 = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(String(url)).toBe(
          "https://api.github.com/repos/alice/alice-priv/actions/workflows/publish-to-public.yml/dispatches"
        );
        expect(init?.method).toBe("POST");
        const body = JSON.parse(String(init?.body));
        expect(body).toEqual({
          ref: "main",
          inputs: { delivery_mode: "pr", dry_run: "true" },
        });
        return new Response(null, { status: 204 });
      });

      const ok = await triggerPublicProjectionWorkflow(
        BASE_CFG,
        { deliveryMode: "pr", dryRun: true },
        fetch204 as unknown as typeof fetch
      );
      expect(ok.dispatched).toBe(true);
      expect(ok.actionsUrl).toBe("https://github.com/alice/alice-priv/actions/workflows/publish-to-public.yml");

      const fetch404 = vi.fn(async () => jsonResponse({ message: "Not Found" }, 404));
      await expect(
        triggerPublicProjectionWorkflow(
          BASE_CFG,
          { deliveryMode: "pr", dryRun: false },
          fetch404 as unknown as typeof fetch
        )
      ).rejects.toMatchObject({
        name: "GitHubDirectError",
        status: 404,
        code: "workflow_not_installed",
      } satisfies Partial<GitHubDirectError>);
    });

    it("listPublicProjectionRuns normalizes workflow runs and returns [] on 404", async () => {
      const fetchRuns = vi.fn(async (url: string | URL | Request) => {
        expect(String(url)).toBe(
          "https://api.github.com/repos/alice/alice-priv/actions/workflows/publish-to-public.yml/runs?per_page=5"
        );
        return jsonResponse({
          workflow_runs: [
            {
              id: 901,
              status: "completed",
              conclusion: "success",
              html_url: "https://github.com/alice/alice-priv/actions/runs/901",
              created_at: "2026-12-20T12:00:00Z",
              event: "workflow_dispatch",
            },
          ],
        });
      });

      const runs = await listPublicProjectionRuns(BASE_CFG, { perPage: 5 }, fetchRuns as unknown as typeof fetch);
      expect(runs).toHaveLength(1);
      expect(runs[0]).toEqual({
        id: 901,
        status: "completed",
        conclusion: "success",
        htmlUrl: "https://github.com/alice/alice-priv/actions/runs/901",
        createdAt: "2026-12-20T12:00:00Z",
        event: "workflow_dispatch",
      });

      const fetch404 = vi.fn(async () => new Response(null, { status: 404 }));
      expect(await listPublicProjectionRuns(BASE_CFG, {}, fetch404 as unknown as typeof fetch)).toEqual([]);
    });

    it("findOpenPublicProjectionPr finds sync/public-projection PR and rejects invalid targetRepo", async () => {
      const fetchPrs = vi.fn(async (url: string | URL | Request) => {
        expect(String(url)).toBe("https://api.github.com/repos/alice/alice.github.io/pulls?state=open&per_page=10");
        return jsonResponse([
          { number: 12, title: "Other PR", html_url: "https://github.com/alice/alice.github.io/pull/12", head: { ref: "feat/x" } },
          {
            number: 15,
            title: "Sync public projection",
            html_url: "https://github.com/alice/alice.github.io/pull/15",
            body: "Sanitizer Gate summary",
            head: { ref: "sync/public-projection" },
          },
        ]);
      });

      const pr = await findOpenPublicProjectionPr(BASE_CFG, "alice/alice.github.io", fetchPrs as unknown as typeof fetch);
      expect(pr).toEqual({
        number: 15,
        title: "Sync public projection",
        htmlUrl: "https://github.com/alice/alice.github.io/pull/15",
        body: "Sanitizer Gate summary",
      });

      await expect(
        findOpenPublicProjectionPr(BASE_CFG, "-alice/bad", fetchPrs as unknown as typeof fetch)
      ).rejects.toMatchObject({ code: "invalid_target_repo" });
    });
  });

  describe("Navigation, capabilities, and 4-language i18n parity", () => {
    it("registers public-sync in editorial capabilities and nav-registry with githubDirect: true", () => {
      expect(getCapabilities("github").has("public-sync")).toBe(true);
      expect(getCapabilities("node").has("public-sync")).toBe(true);
      expect(getCapabilities("locked").has("public-sync")).toBe(false);

      const navItem = ADMIN_NAV_ITEMS.find((item) => item.id === "public-sync");
      expect(navItem).toBeDefined();
      expect(navItem?.href).toBe("/admin/public-sync");
      expect(navItem?.githubDirect).toBe(true);
    });

    it("has 100% parity across en, es, zh, and pt for all new space.* and publicSync.* keys", () => {
      for (const lang of ADMIN_UI_LANGS) {
        expect(ADMIN_I18N[lang]["nav.public-sync"]).toBeTruthy();
        expect(ADMIN_I18N[lang]["space.private"]).toBeTruthy();
        expect(ADMIN_I18N[lang]["space.public"]).toBeTruthy();
      }
      const enPsKeys = Object.keys(ADMIN_UI_DICTIONARY.en).filter((k) => k.startsWith("publicSync.")).sort();
      expect(enPsKeys.length).toBeGreaterThanOrEqual(40);
      for (const lang of ADMIN_UI_LANGS) {
        const langPsKeys = Object.keys(ADMIN_UI_DICTIONARY[lang]).filter((k) => k.startsWith("publicSync.")).sort();
        expect(langPsKeys, `${lang} publicSync parity`).toEqual(enPsKeys);
        for (const key of enPsKeys) {
          expect(ADMIN_UI_DICTIONARY[lang][key].trim().length, `${lang}:${key}`).toBeGreaterThan(0);
        }
      }
    });
  });

  describe("PR #247 Security Review hardening (F-1 & F-2)", () => {
    function createMockStorage(): Storage {
      const store = new Map<string, string>();
      return {
        get length() {
          return store.size;
        },
        clear() {
          store.clear();
        },
        getItem(k: string) {
          return store.get(k) ?? null;
        },
        key(index: number) {
          return Array.from(store.keys())[index] ?? null;
        },
        removeItem(k: string) {
          store.delete(k);
        },
        setItem(k: string, v: string) {
          store.set(k, v);
        },
      };
    }

    it("F-1: enforces 5-minute TTL on repo visibility cache and clears all prefix keys on disconnect", () => {
      const storage = createMockStorage();
      const t0 = 1_700_000_000_000;

      storage.setItem("unrelated.key", "keep");
      writeCachedRepoVisibility("alice/alice-priv", "private", storage, t0);
      writeCachedRepoVisibility("alice/alice.github.io", "public", storage, t0);

      // Fresh within TTL
      expect(readCachedRepoVisibility("alice/alice-priv", storage, t0 + 60_000)).toBe("private");
      expect(readCachedRepoVisibility("alice/alice.github.io", storage, t0 + REPO_VISIBILITY_CACHE_TTL_MS)).toBe(
        "public"
      );

      // Expired past 5 minutes -> must not be reused
      expect(readCachedRepoVisibility("alice/alice-priv", storage, t0 + REPO_VISIBILITY_CACHE_TTL_MS + 1)).toBeNull();

      // Corrupt JSON -> fail safe to null
      storage.setItem(`${REPO_VISIBILITY_CACHE_PREFIX}corrupt/repo`, "{broken");
      expect(readCachedRepoVisibility("corrupt/repo", storage, t0)).toBeNull();

      // Disconnect clears all portaless.github_repo_visibility.* keys without touching unrelated keys
      clearRepoVisibilityCache(storage);
      expect(storage.getItem(`${REPO_VISIBILITY_CACHE_PREFIX}alice/alice-priv`)).toBeNull();
      expect(storage.getItem(`${REPO_VISIBILITY_CACHE_PREFIX}alice/alice.github.io`)).toBeNull();
      expect(storage.getItem(`${REPO_VISIBILITY_CACHE_PREFIX}corrupt/repo`)).toBeNull();
      expect(storage.getItem("unrelated.key")).toBe("keep");
    });

    it("F-2: stop() cancels previous poll timer and invalidates prior generation on re-dispatch", () => {
      const scheduled = new Map<number, () => void>();
      let nextId = 1;
      const cleared: number[] = [];

      const poller = createSingleFlightPoller(
        (fn) => {
          const id = nextId++;
          scheduled.set(id, fn);
          return id;
        },
        (id) => {
          cleared.push(id);
          scheduled.delete(id);
        }
      );

      const fired: number[] = [];
      const gen1 = poller.schedule((g) => fired.push(g), 4000);
      expect(poller.hasPending()).toBe(true);
      expect(poller.isCurrent(gen1)).toBe(true);

      // Simulate re-dispatch calling stop() before scheduling new poll chain
      poller.stop();
      expect(cleared).toContain(1);
      expect(poller.isCurrent(gen1)).toBe(false);
      expect(poller.hasPending()).toBe(false);

      const gen2 = poller.schedule((g) => fired.push(g), 4000);
      expect(poller.isCurrent(gen2)).toBe(true);
      expect(scheduled.size).toBe(1);

      // Execute remaining timer -> only gen2 fires
      for (const fn of scheduled.values()) fn();
      expect(fired).toEqual([gen2]);
    });
  });
});
