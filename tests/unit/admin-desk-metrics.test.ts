import { describe, expect, it } from "vitest";
import { buildApwcSearchIndex } from "../../src/lib/admin/apwc-search";
import {
  compareSemver,
  computeDeskMetrics,
  ONBOARDING_DISMISSED_KEY,
  readOnboardingDismissed,
  writeOnboardingDismissed,
} from "../../src/lib/admin/desk-metrics";

const NOW = Date.parse("2026-12-04T12:00:00Z");

describe("admin desk-metrics", () => {
  it("computes totals, authorship breakdown, active agents, recent published and review queue", () => {
    const records = buildApwcSearchIndex(
      [
        {
          slug: "p1",
          kind: "publication",
          title: "Manual 1",
          pubDate: "2026-11-01",
          provenance: { type: "manual" },
        },
        {
          slug: "p2",
          kind: "publication",
          title: "Revisada 1",
          pubDate: "2026-11-10",
          provenance: { type: "revisada", agents: [{ provider: "Gemini", model: "4 Neon Medium" }] },
        },
        {
          slug: "p3",
          kind: "publication",
          title: "Auto 1",
          pubDate: "2026-11-20",
          provenance: { type: "auto", agents: [{ provider: "Gemini", model: "4 Neon Medium" }] },
        },
        {
          slug: "p4",
          kind: "publication",
          title: "Auto runtime",
          pubDate: "2026-11-15",
          provenance: { type: "auto", agentRuntime: "urn:apw:agent:anthropic:mcp:claude-sonnet:high" },
        },
        {
          slug: "p-draft",
          kind: "publication",
          title: "Borrador",
          draft: true,
        },
        {
          slug: "p-sched",
          kind: "publication",
          title: "Futura",
          publishAt: "2099-01-01T00:00:00Z",
          provenance: { type: "auto", agentName: "Claude Sonnet" },
        },
        {
          slug: "home",
          kind: "page",
          title: "Portada",
          provenance: { type: "manual" },
        },
      ],
      NOW
    );

    const m = computeDeskMetrics(records, { localDraftCount: 2, connected: true, onboardingDismissed: false });
    expect(m.totals).toEqual({
      publishedPublications: 4,
      publishedPages: 1,
      drafts: 3, // 1 repo + 2 local
      scheduled: 1,
      reviewQueue: 3, // p3, p4, p-sched (all non-draft auto)
    });
    expect(m.authorship.human).toBe(3); // p1, p2, home
    expect(m.authorship.auto).toBe(3); // p3, p4, p-sched
    expect(m.authorship.agents[0]).toMatchObject({ label: "Gemini 4 Neon Medium", count: 2 });
    expect(m.recentPublished.map((r) => r.slug)).toEqual(["p3", "p4", "p2", "p1"]);

    // >= 1 published -> onboarding completed & shown in footer until dismissed
    expect(m.onboarding).toMatchObject({
      completed: true,
      stepsDone: 3,
      showProminent: false,
      showCompletedFooter: true,
      showRestoreLink: false,
    });

    const dismissed = computeDeskMetrics(records, { onboardingDismissed: true });
    expect(dismissed.onboarding).toMatchObject({
      completed: true,
      showProminent: false,
      showCompletedFooter: false,
      showRestoreLink: true,
    });
  });

  it("keeps onboarding prominent when there are 0 published publications", () => {
    const onlyDraft = buildApwcSearchIndex([{ slug: "d1", kind: "publication", title: "Draft", draft: true }], NOW);
    const m = computeDeskMetrics(onlyDraft, { connected: true });
    expect(m.onboarding).toMatchObject({
      completed: false,
      stepsDone: 2,
      showProminent: true,
      showCompletedFooter: false,
      showRestoreLink: false,
    });

    const empty = computeDeskMetrics([], { connected: true });
    expect(empty.onboarding.stepsDone).toBe(1);
    const locked = computeDeskMetrics([], { connected: false });
    expect(locked.onboarding.stepsDone).toBe(0);
    expect(locked.onboarding.showProminent).toBe(false);
  });

  it("persists onboardingDismissed preference and compares semver cleanly", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    };
    expect(readOnboardingDismissed(storage)).toBe(false);
    writeOnboardingDismissed(storage, true);
    expect(map.get(ONBOARDING_DISMISSED_KEY)).toBe("1");
    expect(readOnboardingDismissed(storage)).toBe(true);
    writeOnboardingDismissed(storage, false);
    expect(readOnboardingDismissed(storage)).toBe(false);

    expect(compareSemver("0.7.11", "0.7.12")).toBeGreaterThan(0);
    expect(compareSemver("0.7.11", "v0.7.11")).toBe(0);
    expect(compareSemver("0.8.0", "0.7.11")).toBeLessThan(0);
  });

  it("exercises desk-controller search, filters, executive cards and onboarding hide/show", async () => {
    const { initEditorialDesk } = await import("../../src/lib/admin/desk-controller");

    interface MiniEl {
      attrs: Record<string, string>;
      dataset: Record<string, string>;
      textContent: string;
      value: string;
      hidden: boolean;
      className: string;
      href: string;
      target: string;
      rel: string;
      type: string;
      children: MiniEl[];
      listeners: Record<string, Array<(e: unknown) => void>>;
      getAttribute(k: string): string | null;
      setAttribute(k: string, v: string): void;
      removeAttribute(k: string): void;
      addEventListener(t: string, fn: (e: unknown) => void): void;
      dispatch(t: string, e?: unknown): void;
      focus(): void;
      appendChild(c: MiniEl): MiniEl;
      append(...c: MiniEl[]): void;
      replaceChildren(): void;
      closest(sel: string): MiniEl | null;
      querySelector<T = MiniEl>(sel: string): T | null;
      querySelectorAll<T = MiniEl>(sel: string): T[];
    }

    const mk = (attrs: Record<string, string> = {}, ds: Record<string, string> = {}): MiniEl => {
      const el: MiniEl = {
        attrs: { ...attrs },
        dataset: { ...ds },
        textContent: "",
        value: "",
        hidden: false,
        className: "",
        href: "",
        target: "",
        rel: "",
        type: "",
        children: [],
        listeners: {},
        getAttribute: (k) => (k in el.attrs ? el.attrs[k] : null),
        setAttribute: (k, v) => {
          el.attrs[k] = v;
        },
        removeAttribute: (k) => {
          delete el.attrs[k];
        },
        addEventListener: (t, fn) => {
          (el.listeners[t] ||= []).push(fn);
        },
        dispatch: (t, e = {}) => {
          for (const fn of el.listeners[t] ?? []) fn(e);
        },
        focus: () => {},
        appendChild: (c) => {
          el.children.push(c);
          return c;
        },
        append: (...cs) => {
          for (const c of cs) el.children.push(c);
        },
        replaceChildren: () => {
          el.children.length = 0;
        },
        closest: () => shell,
        querySelector: (sel) => el.querySelectorAll(sel)[0] ?? null,
        querySelectorAll: (sel) => {
          const m = /^\[([^=\]]+)(?:="([^"]+)")?\]$/.exec(sel);
          if (!m) return [];
          const [, attr, val] = m;
          const out: MiniEl[] = [];
          const walk = (n: MiniEl) => {
            for (const c of n.children) {
              if (attr in c.attrs && (val === undefined || c.attrs[attr] === val)) out.push(c);
              walk(c);
            }
          };
          walk(el);
          return out;
        },
      };
      return el;
    };

    const shell = mk({ "data-admin-shell": "" }, { authMode: "node" });
    const root = mk({ "data-desk-root": "" }, { base: "/", version: "0.7.11" });
    const searchInput = mk({ "data-desk-search-input": "" });
    const searchClear = mk({ "data-desk-search-clear": "" });
    const searchResults = mk({ "data-desk-search-results": "" });
    const searchCount = mk({ "data-desk-search-count": "" });
    const searchList = mk({ "data-desk-search-list": "" });
    const searchEmpty = mk({ "data-desk-search-empty": "" });
    const channelGroup = mk({ "data-desk-channel-group": "" });
    const chipTypePub = mk({ "data-filter-group": "type", "data-filter-value": "publication" }, { filterGroup: "type", filterValue: "publication" });
    const agentsHost = mk({ "data-exec-agents": "" });
    const noAgents = mk({ "data-exec-no-agents": "" });
    const recentBox = mk({ "data-desk-recent-published": "" });
    const recentList = mk({ "data-exec-recent-list": "" });
    const onboarding = mk({ "data-desk-onboarding": "" });
    const obHide = mk({ "data-desk-onboarding-hide": "" });
    const obShow = mk({ "data-desk-onboarding-show": "" });
    const obRestore = mk({ "data-desk-onboarding-restore": "" });
    const obProgress = mk({ "data-desk-onboarding-progress": "" });
    const obNote = mk({ "data-desk-onboarding-note": "" });
    onboarding.append(obProgress, obHide, obNote, mk({ "data-desk-step": "1" }), mk({ "data-desk-step": "2" }), mk({ "data-desk-step": "3" }));
    obRestore.append(obShow);
    root.append(
      mk({ "data-desk-greeting": "" }),
      searchInput,
      searchClear,
      searchResults,
      searchCount,
      searchList,
      searchEmpty,
      channelGroup,
      chipTypePub,
      mk({ "data-pulse-publications": "" }),
      mk({ "data-pulse-drafts": "" }),
      mk({ "data-pulse-pages": "" }),
      mk({ "data-pulse-last": "" }),
      mk({ "data-desk-recent-list": "" }),
      mk({ "data-desk-empty": "" }),
      mk({ "data-desk-error": "" }),
      mk({ "data-desk-drafts-link": "" }),
      mk({ "data-desk-version-text": "" }),
      mk({ "data-exec-published": "" }),
      mk({ "data-exec-pages": "" }),
      mk({ "data-exec-drafts": "" }),
      mk({ "data-exec-scheduled": "" }),
      mk({ "data-exec-review": "" }),
      mk({ "data-exec-human": "" }),
      mk({ "data-exec-auto": "" }),
      agentsHost,
      noAgents,
      recentBox,
      recentList,
      mk({ "data-exec-session": "" }),
      mk({ "data-exec-core-version": "" }),
      mk({ "data-exec-core-status": "" }),
      mk({ "data-exec-community-static": "" }),
      mk({ "data-exec-community-metrics": "" }),
      mk({ "data-exec-visits": "" }),
      mk({ "data-exec-subscribers": "" }),
      mk({ "data-exec-ratings": "" }),
      onboarding,
      obRestore
    );
    const docRoot = mk();
    docRoot.append(shell, root);

    const store = new Map<string, string>();
    const origWin = globalThis.window;
    const origDoc = globalThis.document;
    const origFetch = globalThis.fetch;

    (globalThis as Record<string, unknown>).window = {
      localStorage: {
        get length() {
          return store.size;
        },
        key: (i: number) => Array.from(store.keys())[i] ?? null,
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
      location: { pathname: "/admin/", search: "" },
      addEventListener: () => {},
      dispatchEvent: () => true,
    };
    (globalThis as Record<string, unknown>).document = {
      documentElement: mk(),
      getElementById: () => null,
      createElement: () => mk(),
      querySelector: docRoot.querySelector,
      querySelectorAll: docRoot.querySelectorAll,
      addEventListener: () => {},
    };
    globalThis.fetch = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes("/admin/api/publications")) {
        return new Response(
          JSON.stringify({
            publications: [
              {
                slug: "p1",
                title: "Post Gemini",
                status: "published",
                pubDate: "2026-11-20",
                flairs: ["APW"],
                lang: "es",
                apwc: { code: "AW1111111112GHPBESGD1", version: 2 },
                provenance: { type: "auto", agents: [{ provider: "Gemini", model: "4 Neon" }] },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (u.includes("/admin/api/pages")) {
        return new Response(JSON.stringify({ pages: [{ slug: "home", title: "Home", status: "published" }] }), { status: 200 });
      }
      if (u.includes("/admin/api/newsletter/subscribers")) {
        return new Response(JSON.stringify({ counts: { confirmed: 7 } }), { status: 200 });
      }
      if (u.includes("/admin/api/updates")) {
        return new Response(JSON.stringify({ latestVersion: "0.7.12" }), { status: 200 });
      }
      return new Response(JSON.stringify({ username: "admin", role: "admin" }), { status: 200 });
    }) as unknown as typeof fetch;

    try {
      initEditorialDesk();
      await new Promise((r) => setTimeout(r, 20));
      expect(recentList.children.length).toBe(1);
      expect(agentsHost.children.length).toBe(1);
      expect(onboarding.dataset.completed).toBe("true");

      // Search & chip interaction
      searchInput.value = "gemini";
      searchInput.dispatch("input");
      expect(searchList.children.length).toBe(1);
      chipTypePub.dispatch("click");
      expect(searchList.children.length).toBe(1);
      searchClear.dispatch("click");
      expect(searchResults.hidden).toBe(true);

      // Click agent chip
      agentsHost.children[0].dispatch("click");
      expect(searchInput.value).toBe("Gemini 4 Neon");
      expect(searchList.children.length).toBe(1);

      // Hide & show onboarding
      obHide.dispatch("click");
      expect(onboarding.hidden).toBe(true);
      expect(obRestore.hidden).toBe(false);
      obShow.dispatch("click");
      expect(onboarding.hidden).toBe(false);
    } finally {
      if (origWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else globalThis.window = origWin;
      if (origDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else globalThis.document = origDoc;
      globalThis.fetch = origFetch;
    }
  });
});
