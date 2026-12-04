import { afterEach, describe, expect, it, vi } from "vitest";
import { loadEditorialPosts, postFromFields } from "../../src/lib/admin/editorial-data";
import {
  applyAdminTranslations,
  currentAdminLang,
  initAdminLang,
  setAdminLang,
  syncEditorialNavCurrent,
} from "../../src/lib/admin/lang-controller";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

describe("editorial-data", () => {
  it("extracts provenance, agents (string & object), apwc and flairs/tags in postFromFields", () => {
    const a = postFromFields("auto-1", {
      title: "Auto",
      status: "published",
      pubDate: "2026-11-10",
      flairs: ["Open Source", " "],
      tags: ["Guía", "Open Source"],
      apwc: { version: 3 },
      provenance: {
        type: "auto",
        agents: [{ name: "Claude", agentRuntime: "urn:apw:agent:anthropic:claude" }],
      },
    });
    expect(a).toMatchObject({
      slug: "auto-1",
      title: "Auto",
      draft: false,
      flairs: ["Open Source", "Guía"],
      provenanceType: "auto",
      agent: "Claude",
      agentRuntime: "urn:apw:agent:anthropic:claude",
      apwcVersion: 3,
    });

    const b = postFromFields("str-agent", {
      draft: true,
      date: "2026-11-01",
      provenance: { mode: "revisada", agents: ["bot-1"], agentRuntime: "urn:apw:agent:x" },
    });
    expect(b).toMatchObject({
      slug: "str-agent",
      title: "str-agent",
      draft: true,
      pubDate: "2026-11-01",
      provenanceType: "revisada",
      agent: "bot-1",
      agentRuntime: "urn:apw:agent:x",
      apwcVersion: null,
    });

    const c = postFromFields("plain", { provenance: "manual" });
    expect(c.provenanceType).toBe("manual");
    expect(c.agent).toBeUndefined();
  });

  it("loads posts in GitHub Direct, Node and locked modes", async () => {
    expect(await loadEditorialPosts("locked")).toEqual({
      mode: "locked",
      posts: [],
      files: [],
      unavailable: true,
    });
    expect(await loadEditorialPosts("github", { githubSession: null })).toEqual({
      mode: "github",
      posts: [],
      files: [],
      unavailable: true,
    });

    const md = "---\ntitle: Hola\ndraft: false\nflairs: [FOSS]\nprovenance:\n  type: manual\n---\nCuerpo\n";
    const ghFetch = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes("/posts?")) {
        return new Response(
          JSON.stringify([
            { type: "file", name: "hola.md", path: "site-profiles/starter/posts/hola.md", sha: "s1" },
            { type: "file", name: "readme.txt", path: "site-profiles/starter/posts/readme.txt", sha: "s2" },
          ]),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ sha: "s1", encoding: "base64", content: b64(md) }), { status: 200 });
    });
    const gh = await loadEditorialPosts("github", {
      githubSession: { repo: "a/b", branch: "main", profile: "starter", token: "ghp_x" },
      fetchImpl: ghFetch as unknown as typeof fetch,
    });
    expect(gh.unavailable).toBe(false);
    expect(gh.posts).toHaveLength(1);
    expect(gh.files[0].sha).toBe("s1");

    const nodeOk = await loadEditorialPosts("node", {
      base: "/sub/",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ publications: [{ slug: "p1", title: "P1", flairs: ["a"] }, { bad: 1 }] }), {
          status: 200,
        })) as unknown as typeof fetch,
    });
    expect(nodeOk.unavailable).toBe(false);
    expect(nodeOk.posts.map((p) => p.slug)).toEqual(["p1"]);

    const nodeFail = await loadEditorialPosts("cloudflare", {
      fetchImpl: (async () => new Response("err", { status: 500 })) as unknown as typeof fetch,
    });
    expect(nodeFail.unavailable).toBe(true);
  });
});

interface StubEl {
  attrs: Record<string, string>;
  dataset: Record<string, string>;
  textContent: string;
  hidden: boolean;
  listeners: Record<string, Array<(e: unknown) => void>>;
  children: StubEl[];
  getAttribute(k: string): string | null;
  setAttribute(k: string, v: string): void;
  removeAttribute(k: string): void;
  addEventListener(t: string, fn: (e: unknown) => void): void;
  dispatch(t: string, e?: unknown): void;
  focus(): void;
  contains(n: unknown): boolean;
  querySelector<T = StubEl>(sel: string): T | null;
  querySelectorAll<T = StubEl>(sel: string): T[];
}

function makeEl(attrs: Record<string, string> = {}, dataset: Record<string, string> = {}): StubEl {
  const el: StubEl = {
    attrs: { ...attrs },
    dataset: { ...dataset },
    textContent: "",
    hidden: false,
    listeners: {},
    children: [],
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
    dispatch: (t, e = { stopPropagation() {} }) => {
      for (const fn of el.listeners[t] ?? []) fn(e);
    },
    focus: () => {},
    contains: (n) => n === el || el.children.some((c) => c.contains(n)),
    querySelector: (sel) => el.querySelectorAll(sel)[0] ?? null,
    querySelectorAll: (sel) => {
      const m = /^\[([^=\]]+)(?:="([^"]+)")?\]$/.exec(sel);
      if (!m) return [];
      const [, attr, val] = m;
      const out: StubEl[] = [];
      const walk = (node: StubEl) => {
        for (const c of node.children) {
          if (attr in c.attrs && (val === undefined || c.attrs[attr] === val)) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
  };
  return el;
}

describe("lang-controller", () => {
  const origWin = globalThis.window;
  const origDoc = globalThis.document;

  afterEach(() => {
    if (origWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else globalThis.window = origWin;
    if (origDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else globalThis.document = origDoc;
  });

  it("applies translations, handles popover open/select/escape/outside and syncs editorial nav", () => {
    const store = new Map<string, string>();
    const docRoot = makeEl();
    const box = makeEl({ "data-ad-lang": "" });
    const trigger = makeEl({ "data-ad-lang-trigger": "" });
    const label = makeEl({ "data-ad-lang-label": "" });
    const code = makeEl({ "data-ad-lang-code": "" });
    const menu = makeEl({ "data-ad-lang-menu": "" });
    menu.hidden = true;
    const optEs = makeEl({ "data-ad-lang-option": "es" }, { adLangOption: "es" });
    const optEn = makeEl({ "data-ad-lang-option": "en" }, { adLangOption: "en" });
    menu.children.push(optEs, optEn);
    box.children.push(trigger, label, code, menu);
    const i18nNode = makeEl({ "data-admin-i18n": "nav.pub-drafts", "data-admin-i18n-title": "nav.pub-drafts" });
    const navPub = makeEl({ "data-ad-nav-id": "publications" });
    const navDrafts = makeEl({ "data-ad-nav-id": "pub-drafts" });
    const navManual = makeEl({ "data-ad-nav-id": "pub-manual" });
    const navReview = makeEl({ "data-ad-nav-id": "pub-review" });
    const navScheduled = makeEl({ "data-ad-nav-id": "pub-scheduled" });
    const navOther = makeEl({ "data-ad-nav-id": "pages" });
    docRoot.children.push(box, i18nNode, navPub, navDrafts, navManual, navReview, navScheduled, navOther);

    const dispatched: string[] = [];
    const loc = { pathname: "/admin/editorial", search: "?view=drafts" };
    (globalThis as Record<string, unknown>).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
      },
      location: loc,
      dispatchEvent: (e: { type: string }) => {
        dispatched.push(e.type);
        return true;
      },
    };
    (globalThis as Record<string, unknown>).document = {
      documentElement: makeEl(),
      querySelectorAll: docRoot.querySelectorAll,
      addEventListener: docRoot.addEventListener,
    };

    initAdminLang();
    expect(currentAdminLang()).toBe("es");
    expect(i18nNode.textContent).toBe("Borradores");
    expect(navDrafts.getAttribute("aria-current")).toBe("page");

    trigger.dispatch("click");
    expect(menu.hidden).toBe(false);
    optEn.dispatch("click");
    expect(currentAdminLang()).toBe("en");
    expect(i18nNode.textContent).toBe("Drafts");
    expect(i18nNode.getAttribute("title")).toBe("Drafts");
    expect(menu.hidden).toBe(true);
    expect(dispatched).toContain("portaless:admin-lang-change");

    trigger.dispatch("click");
    docRoot.dispatch("keydown", { key: "Escape" });
    expect(menu.hidden).toBe(true);

    trigger.dispatch("click");
    docRoot.dispatch("click", { target: makeEl() });
    expect(menu.hidden).toBe(true);

    loc.search = "?view=scheduled";
    syncEditorialNavCurrent();
    expect(navScheduled.getAttribute("aria-current")).toBe("page");

    loc.search = "?view=review";
    syncEditorialNavCurrent();
    expect(navReview.getAttribute("aria-current")).toBe("page");

    loc.pathname = "/admin/publications";
    loc.search = "?new=manual";
    syncEditorialNavCurrent();
    expect(navManual.getAttribute("aria-current")).toBe("page");

    loc.search = "?review=1";
    syncEditorialNavCurrent();
    expect(navReview.getAttribute("aria-current")).toBe("page");

    loc.search = "";
    syncEditorialNavCurrent();
    expect(navPub.getAttribute("aria-current")).toBe("page");

    applyAdminTranslations(docRoot as unknown as ParentNode, "es");
    setAdminLang("es", false);
    expect(label.textContent).toBe("Idioma: Español ▴");
  });

  it("renders editorial-controller views (published, drafts, scheduled, review) and flairs-controller", async () => {
    const { initEditorialViews } = await import("../../src/lib/admin/editorial-controller");
    const { initFlairsView } = await import("../../src/lib/admin/flairs-controller");

    const mkDom = (attrs: Record<string, string> = {}, ds: Record<string, string> = {}) => {
      const node = makeEl(attrs, ds) as StubEl & {
        value: string;
        open: boolean;
        disabled: boolean;
        type: string;
        href: string;
        className: string;
        appendChild(c: StubEl): StubEl;
        append(...c: StubEl[]): void;
        replaceChildren(): void;
        closest(sel: string): StubEl | null;
        showModal(): void;
        close(): void;
        select(): void;
      };
      node.value = "";
      node.open = false;
      node.disabled = false;
      node.type = "";
      node.href = "";
      node.className = "";
      node.appendChild = (c) => {
        node.children.push(c);
        return c;
      };
      node.append = (...cs) => {
        for (const c of cs) node.children.push(c);
      };
      node.replaceChildren = () => {
        node.children.length = 0;
      };
      node.closest = () => shell;
      node.showModal = () => {
        node.open = true;
      };
      node.close = () => {
        node.open = false;
      };
      node.select = () => {};
      return node;
    };

    const shell = mkDom({ "data-admin-shell": "" }, { authMode: "node" });
    const edRoot = mkDom({ "data-ed-root": "" }, { base: "/" });
    const edTitle = mkDom({ "data-ed-title": "" });
    const edDesc = mkDom({ "data-ed-desc": "" });
    const edStatus = mkDom({ "data-ed-status": "" });
    const edList = mkDom({ "data-ed-list": "" });
    const edEmpty = mkDom({ "data-ed-empty": "" });
    const edError = mkDom({ "data-ed-error": "" });
    const edConfirm = mkDom({ "data-ed-confirm": "" });
    const edConfirmText = mkDom({ "data-ed-confirm-text": "" });
    const edConfirmOk = mkDom({ "data-ed-confirm-ok": "" });
    const edConfirmCancel = mkDom({ "data-ed-confirm-cancel": "" });
    edConfirm.append(edConfirmText, edConfirmOk, edConfirmCancel);
    edRoot.append(edTitle, edDesc, edStatus, edList, edEmpty, edError, edConfirm);

    const flRoot = mkDom({ "data-fl-root": "" }, { base: "/" });
    const flStatus = mkDom({ "data-fl-status": "" });
    const flList = mkDom({ "data-fl-list": "" });
    const flEmpty = mkDom({ "data-fl-empty": "" });
    const flMsg = mkDom({ "data-fl-message": "" });
    const flForm = mkDom({ "data-fl-form": "" });
    const flFormTitle = mkDom({ "data-fl-form-title": "" });
    const flInput = mkDom({ "data-fl-input": "" });
    const flCancel = mkDom({ "data-fl-cancel": "" });
    const flPreviewBox = mkDom({ "data-fl-preview-box": "" });
    const flPreview = mkDom({ "data-fl-preview": "" });
    const flApply = mkDom({ "data-fl-apply": "" });
    flForm.append(flFormTitle, flInput, flCancel, flPreviewBox, flPreview, flApply);
    flRoot.append(flStatus, flList, flEmpty, flMsg, flForm);

    const docRoot = mkDom();
    docRoot.append(shell, edRoot, flRoot);

    const loc = { pathname: "/admin/editorial", search: "?view=published" };
    const winListeners: Record<string, Array<(e: unknown) => void>> = {};
    const store = new Map<string, string>([
      [
        "portaless:draft:node:post:loc-draft",
        JSON.stringify({ v: 1, savedAt: "2026-12-01T10:00:00Z", markdown: "---\ntitle: Local\n---\nhola" }),
      ],
    ]);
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
      location: loc,
      addEventListener: (t: string, fn: (e: unknown) => void) => {
        (winListeners[t] ||= []).push(fn);
      },
      dispatchEvent: () => true,
    };
    (globalThis as Record<string, unknown>).document = {
      documentElement: mkDom(),
      createElement: () => mkDom(),
      createTextNode: (txt: string) => {
        const n = mkDom();
        n.textContent = txt;
        return n;
      },
      querySelector: docRoot.querySelector,
      querySelectorAll: docRoot.querySelectorAll,
      addEventListener: docRoot.addEventListener,
    };

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          publications: [
            { slug: "p1", title: "P1", draft: false, pubDate: "2026-11-01", flairs: ["Open Source"], apwc: { version: 1 } },
            {
              slug: "p2",
              title: "P2",
              draft: false,
              pubDate: "2026-11-02",
              flairs: ["Open Source"],
              provenance: { type: "auto", agentName: "Bot", agentRuntime: "urn:apw:agent:x" },
            },
            { slug: "p3", title: "P3", draft: true, pubDate: "2026-11-03", flairs: ["Guía"] },
            { slug: "p4", title: "P4", draft: false, publishAt: "2099-01-01T00:00:00Z", flairs: [] },
          ],
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;

    try {
      for (const view of ["published", "scheduled", "review", "drafts"]) {
        loc.search = `?view=${view}`;
        initEditorialViews();
        await new Promise((r) => setTimeout(r, 10));
        expect(edList.children.length).toBeGreaterThan(0);
      }

      initFlairsView();
      await new Promise((r) => setTimeout(r, 10));
      expect(flList.children.length).toBe(2);
      expect(flMsg.hidden).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
