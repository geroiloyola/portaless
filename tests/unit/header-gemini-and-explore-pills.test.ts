import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderPublicHeaderHtml } from "../../src/lib/public-shell";
import { normalizeHeaderConfig, DEFAULT_HEADER_CONFIG } from "../../src/lib/header-config";

const root = join(__dirname, "../..");
const base = { base: "/", locale: "es" as const, hasPosts: true, commerceEnabled: false, context: null };

describe("Header Gemini-style: (=) + title + 1 primary action + ... popover", () => {
  const html = renderPublicHeaderHtml({ ...base, siteTitle: "Mi Sitio" });

  it("renders the (=) menu button with aria wiring and the editable title", () => {
    expect(html).toContain("data-header-menu-toggle");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-haspopup="true"');
    expect(html).toContain(">Mi Sitio<");
    expect(html).toContain('id="site-menu"');
    expect(html).toContain("Perfil");
    expect(html).toContain("/explore/");
    expect(html).toContain("/blog/");
  });

  it("shows exactly one primary action; others go to the ... popover with icon + label", () => {
    expect(html.match(/header-primary-action/g)?.length).toBe(1);
    expect(html).toContain("data-header-more-toggle");
    expect(html).toContain('role="menuitem"');
    expect(html).toContain("header-popover-ico");
    expect(html).toContain("Compartir");
    const share = renderPublicHeaderHtml({ ...base, primaryAction: "share" });
    expect(share.match(/header-primary-action/g)?.length).toBe(1);
    expect(share).toContain("Modo oscuro");
    const none = renderPublicHeaderHtml({ ...base, primaryAction: "none" });
    expect(none).not.toContain("header-primary-action");
    expect(none).toContain("data-theme-toggle");
    expect(none).toContain("data-portaless-share");
  });

  it("escapes the site title and emits no inline handlers/styles", () => {
    const evil = renderPublicHeaderHtml({ ...base, siteTitle: '<img src=x onerror=alert(1)>' });
    expect(evil).not.toContain("<img");
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toContain("style=");
    expect(html).not.toContain("<script");
  });

  it("shell JS handles Escape, click-outside and aria-expanded", () => {
    const js = readFileSync(join(root, "public/portaless-shell.js"), "utf8");
    expect(js).toContain("data-header-menu-toggle");
    expect(js).toContain('e.key !== "Escape"');
    expect(js).toContain('"aria-expanded"');
    expect(js).not.toContain("innerHTML");
  });
});

describe("header config normalization (fail-closed)", () => {
  it("falls back to defaults on invalid input", () => {
    expect(normalizeHeaderConfig(null)).toEqual(DEFAULT_HEADER_CONFIG);
    const n = normalizeHeaderConfig({ siteTitle: "  <b>Hola</b>\n", headerPrimaryAction: "evil", exploreSearchEnabled: false });
    expect(n.siteTitle).not.toMatch(/[<>]/);
    expect(n.headerPrimaryAction).toBe("theme");
    expect(n.exploreSearchEnabled).toBe(false);
    expect(normalizeHeaderConfig({ headerPrimaryAction: "share" }).headerPrimaryAction).toBe("share");
  });
});

describe("/explore/ Reddit-style pill dropdowns + search bar", () => {
  const src = readFileSync(join(root, "src/components/ExplorePage.astro"), "utf8");
  it("keeps scope before order, with icon + chevron pills", () => {
    expect(src.indexOf('name="explore-scope"')).toBeLessThan(src.indexOf('name="explore-order"'));
    expect(src).toContain("explore-dd-pill");
    expect(src).toContain("explore-dd-chev");
    expect(src).toContain('{ value: "pages", label: pagesLabel }');
  });
  it("renders Search <name> bar below controls, synced with ?q= and clearable", () => {
    expect(src.indexOf("explore-controls")).toBeLessThan(src.indexOf('id="explore-search-form"'));
    expect(src).toContain("Search ${searchSiteName}");
    expect(src).toContain("exploreSearchEnabled &&");
    expect(src).toContain("data-explore-search-clear");
    expect(src).toContain('params.set("q"');
    expect(src).not.toMatch(/\son[a-z]+\s*=/i);
  });
});

describe("custom navLinks normalization and rendering", () => {
  it("accepts relative /path/ and public https:// URLs, rejects javascript:/data:/http:///// and caps at 10", () => {
    const many = Array.from({ length: 14 }, (_, i) => ({
      label: `Item ${i}`,
      href: i % 2 === 0 ? `/pages/p-${i}/` : `https://example.com/p-${i}`,
    }));
    const cfg = normalizeHeaderConfig({
      navLinks: [
        { label: "Bad JS", href: "javascript:alert(1)" },
        { label: "Bad Data", href: "data:text/html,<h1>x</h1>" },
        { label: "Bad Proto", href: "//evil.example/x" },
        { label: "Bad HTTP", href: "http://example.com/" },
        { label: "Bad Local", href: "https://localhost/admin" },
        ...many,
      ],
    });
    expect(cfg.navLinks).toHaveLength(10);
    expect(cfg.navLinks[0]).toEqual({ label: "Item 0", href: "/pages/p-0/" });
    expect(cfg.navLinks[1]).toEqual({ label: "Item 1", href: "https://example.com/p-1" });
    expect(cfg.navLinks.some((l) => l.href.startsWith("javascript:") || l.href.startsWith("data:"))).toBe(false);
  });

  it("renders custom navLinks inside (=) menu when non-empty and falls back to defaults when empty", () => {
    const custom = renderPublicHeaderHtml({
      ...base,
      navLinks: [
        { label: "Sobre mí", href: "/pages/about/" },
        { label: "GitHub", href: "https://github.com/geroiloyola" },
      ],
    });
    expect(custom).toContain('href="/pages/about/"');
    expect(custom).toContain("Sobre mí");
    expect(custom).toContain('href="https://github.com/geroiloyola" rel="noopener noreferrer"');
    expect(custom).not.toContain('href="/explore/"');

    const empty = renderPublicHeaderHtml({ ...base, navLinks: [] });
    expect(empty).toContain('href="/explore/"');
    expect(empty).toContain("Perfil");
  });
});

describe("/admin/api/header-config RBAC, 501, and persistence", () => {
  it("enforces 401/403 RBAC, returns 501 NOT_CONFIGURED without DB, and persists on SQLite", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const mod = await import("../../functions/admin/api/header-config.js");

    // 401 anonymous
    const unauth = await mod.onRequestGet({ data: {}, env: {} });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("content-security-policy")).toContain("script-src 'self'");

    // 403 viewer / author
    for (const role of ["viewer", "author"]) {
      const rGet = await mod.onRequestGet({ data: { user: { id: "u1", role } }, env: {} });
      expect(rGet.status).toBe(403);
      const rPut = await mod.onRequestPut({
        request: new Request("https://example.test/admin/api/header-config", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ siteTitle: "X" }),
        }),
        data: { user: { id: "u1", role } },
        env: {},
      });
      expect(rPut.status).toBe(403);
    }

    // 501 NOT_CONFIGURED without DB
    const noDb = await mod.onRequestGet({ data: { user: { id: "u1", role: "editor" } }, env: {} });
    expect(noDb.status).toBe(501);
    expect((await noDb.json()).error).toBe("NOT_CONFIGURED");

    // SQLite round-trip + invalid navLink rejection
    const dir = mkdtempSync(join(tmpdir(), "portaless-hc-"));
    const dbPath = join(dir, "test.sqlite");
    try {
      const badPut = await mod.onRequestPut({
        request: new Request("https://example.test/admin/api/header-config", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ navLinks: [{ label: "XSS", href: "javascript:alert(1)" }] }),
        }),
        data: { user: { id: "u1", role: "editor" } },
        env: { PORTALESS_SQLITE_PATH: dbPath },
      });
      expect(badPut.status).toBe(400);

      const goodPut = await mod.onRequestPut({
        request: new Request("https://example.test/admin/api/header-config", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            siteTitle: "Geroi Hub",
            headerPrimaryAction: "share",
            exploreSearchEnabled: false,
            exploreSearchPlaceholderName: "geroiloyola",
            navLinks: [{ label: "Sobre mí", href: "/pages/about/" }],
          }),
        }),
        data: { user: { id: "u1", role: "editor" } },
        env: { PORTALESS_SQLITE_PATH: dbPath },
      });
      expect(goodPut.status).toBe(200);
      const saved = await goodPut.json();
      expect(saved.config.siteTitle).toBe("Geroi Hub");
      expect(saved.config.headerPrimaryAction).toBe("share");
      expect(saved.config.exploreSearchEnabled).toBe(false);
      expect(saved.config.navLinks).toEqual([{ label: "Sobre mí", href: "/pages/about/" }]);

      const fetched = await mod.onRequestGet({
        data: { user: { id: "u1", role: "admin" } },
        env: { PORTALESS_SQLITE_PATH: dbPath },
      });
      expect(fetched.status).toBe(200);
      expect((await fetched.json()).config.siteTitle).toBe("Geroi Hub");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("/admin/appearance CSP A-07 compliance", () => {
  it("contains zero innerHTML, zero on*= handlers, and 44px button sizing", () => {
    const src = readFileSync(join(root, "src/pages/admin/appearance.astro"), "utf8");
    expect(src).not.toContain("innerHTML");
    expect(src).not.toMatch(/\son[a-z]+\s*=/i);
    expect(src).toContain("hc-btn { min-height: 44px; }");
    expect(src).toContain("/admin/api/header-config");
    expect(src).toContain("src/config/header.json");
    expect(src).toContain("hc-ecosystem-theme");
  });
});

describe("ExplorePage search feedback, empty state, relevance & mobile clear button", () => {
  const src = readFileSync(join(root, "src/components/ExplorePage.astro"), "utf8");

  it("renders div.explore-search-field (clear button outside label), #explore-empty, score sorting, count status and hides #network on query", () => {
    expect(src).toContain('<div class="explore-search-field">');
    expect(src).toContain('<label class="explore-search-sr" for="explore-search-input">');
    expect(src).toContain("::-webkit-search-cancel-button");
    expect(src).toContain('id="explore-empty"');
    expect(src).toContain("buildSearchScoreMap");
    expect(src).toContain("data-search-score");
    expect(src).toContain('document.getElementById("network")');
    expect(src).toContain("Mostrando ${lastVisibleCount}");
    expect(src).toContain("Showing ${lastVisibleCount}");
  });
});

describe("ecosystemTheme fail-closed & bilingual navLinksEn", () => {
  it("normalizes ecosystemTheme fail-closed and uses navLinksEn when locale === en", () => {
    expect(normalizeHeaderConfig({ ecosystemTheme: "geroi-editorial" }).ecosystemTheme).toBe("geroi-editorial");
    expect(normalizeHeaderConfig({ ecosystemTheme: "../evil;alert(1)" }).ecosystemTheme).toBe("");
    expect(normalizeHeaderConfig({ ecosystemTheme: "A".repeat(45) }).ecosystemTheme).toBe("");

    const navEs = [{ label: "Proyectos", href: "/pages/projects/" }];
    const navEn = [{ label: "Projects", href: "/pages/en-projects/" }];

    const htmlEs = renderPublicHeaderHtml({ ...base, locale: "es", navLinks: navEs, navLinksEn: navEn });
    expect(htmlEs).toContain('href="/pages/projects/"');
    expect(htmlEs).toContain("Proyectos");
    expect(htmlEs).not.toContain('href="/pages/en-projects/"');

    const htmlEn = renderPublicHeaderHtml({ ...base, locale: "en", navLinks: navEs, navLinksEn: navEn });
    expect(htmlEn).toContain('href="/pages/en-projects/"');
    expect(htmlEn).toContain("Projects");
    expect(htmlEn).not.toContain('href="/pages/projects/"');
  });
});

describe("hybrid desktop pinned nav, exploreShowNetwork & ThemePack consistency", () => {
  it("renders explicit pinned links and auto-pins /explore/ and /publications/ when pinned is omitted", () => {
    const htmlAuto = renderPublicHeaderHtml({
      ...base,
      locale: "en",
      navLinks: [
        { label: "Profile", href: "/" },
        { label: "Explore", href: "/explore/" },
        { label: "Publications", href: "/publications/" },
        { label: "Projects", href: "/pages/projects/" },
      ],
    });
    expect(htmlAuto).toContain('class="site-nav-pinned"');
    expect(htmlAuto).toContain('class="nav-link-pinned" href="/explore/"');
    expect(htmlAuto).toContain('class="nav-link-pinned" href="/publications/"');
    expect(htmlAuto).not.toContain('class="nav-link-pinned" href="/pages/projects/"');
    expect(htmlAuto).toContain('data-has-unpinned="true"');

    const htmlExplicit = renderPublicHeaderHtml({
      ...base,
      locale: "es",
      navLinks: [
        { label: "Explorar", href: "/explore/" },
        { label: "Proyectos", href: "/pages/projects/", pinned: true },
      ],
    });
    expect(htmlExplicit).toContain('class="nav-link-pinned" href="/pages/projects/"');
    expect(htmlExplicit).not.toContain('class="nav-link-pinned" href="/explore/"');
  });

  it("defaults exploreShowNetwork to false and gates #network in ExplorePage.astro", () => {
    expect(normalizeHeaderConfig({}).exploreShowNetwork).toBe(false);
    expect(normalizeHeaderConfig({ exploreShowNetwork: true }).exploreShowNetwork).toBe(true);
    const exploreSrc = readFileSync(join(root, "src/components/ExplorePage.astro"), "utf8");
    expect(exploreSrc).toContain("headerConfig.exploreShowNetwork");
  });

  it("passes pageThemeModes on search, blog and docs routes and uses ThemePack tokens in search.astro", () => {
    const searchSrc = readFileSync(join(root, "src/pages/search.astro"), "utf8");
    expect(searchSrc).toContain("ecosystemPageThemeModes()");
    expect(searchSrc).toContain("pageTheme={pageTheme}");
    expect(searchSrc).toContain("pageThemeModes={pageThemeModes}");
    expect(searchSrc).toContain("var(--panel-bg)");
    expect(searchSrc).toContain("var(--panel-border)");
    expect(searchSrc).not.toContain("#1d4ed8");
    expect(searchSrc).not.toContain("#fef08a");

    for (const rel of [
      "src/pages/blog/index.astro",
      "src/pages/blog/[...slug].astro",
      "src/pages/docs/[...slug].astro",
    ]) {
      const src = readFileSync(join(root, rel), "utf8");
      expect(src).toContain("ecosystemPageThemeModes()");
      expect(src).toContain("pageThemeModes={pageThemeModes}");
    }
  });

  it("ExplorePage.astro passes pageThemeModes and ecosystem-theme handles both builtin ThemePacks and custom CSS themes", async () => {
    const exploreSrc = readFileSync(join(root, "src/components/ExplorePage.astro"), "utf8");
    expect(exploreSrc).toContain("pageTheme={pageTheme}");
    expect(exploreSrc).toContain("pageThemeModes={ecosystemPageThemeModes()}");

    const {
      ecosystemPageThemeModes,
      resolveEcosystemPageTheme,
      resolveEcosystemPageThemeModes,
    } = await import("../../src/lib/ecosystem-theme");

    const editorialModes = resolveEcosystemPageThemeModes("portaless-editorial");
    expect(editorialModes?.lightCss).toContain("--bg:");
    expect(editorialModes?.darkCss).toContain("--bg:");
    expect(ecosystemPageThemeModes()).toBeUndefined();

    const customTheme = resolveEcosystemPageTheme("geroi-editorial");
    expect(customTheme).toEqual({ name: "geroi-editorial", css: "" });
    expect(resolveEcosystemPageThemeModes("geroi-editorial")).toBeUndefined();
  });

  it("portaless-theme-init.js and portaless-shell.js inherit prefers-color-scheme and listen for live OS changes unless overridden", async () => {
    const { runInNewContext } = await import("node:vm");
    const initCode = readFileSync(join(root, "public/portaless-theme-init.js"), "utf8");
    const shellCode = readFileSync(join(root, "public/portaless-shell.js"), "utf8");

    expect(shellCode).toContain("readStoredTheme()");
    expect(shellCode).toContain("applyDualMeta(sysDark)");

    const attrs: Record<string, string> = {};
    const store: Record<string, string> = {};
    let mqMatches = true;
    const listeners: Array<() => void> = [];

    const ctx = {
      document: {
        documentElement: {
          setAttribute: (k: string, v: string) => { attrs[k] = v; },
          getAttribute: (k: string) => attrs[k] ?? null,
        },
        querySelector: (sel: string) => {
          if (sel === 'meta[name="portaless-theme-light"]') return { getAttribute: () => "--bg:#fff" };
          if (sel === 'meta[name="portaless-theme-dark"]') return { getAttribute: () => "--bg:#000" };
          return null;
        },
      },
      localStorage: {
        getItem: (k: string) => store[k] ?? null,
        setItem: (k: string, v: string) => { store[k] = v; },
      },
      window: {
        matchMedia: () => ({
          get matches() { return mqMatches; },
          addEventListener: (_ev: string, fn: () => void) => { listeners.push(fn); },
        }),
      },
    };

    runInNewContext(initCode, ctx);
    expect(attrs["data-theme"]).toBe("dark");
    expect(attrs["style"]).toBe("--bg:#000");

    // OS switches to light -> follows automatically when no manual override in localStorage
    mqMatches = false;
    listeners.forEach((fn) => fn());
    expect(attrs["data-theme"]).toBe("light");
    expect(attrs["style"]).toBe("--bg:#fff");

    // Manual override in localStorage blocks automatic OS switch
    store["portaless-theme"] = "dark";
    attrs["data-theme"] = "dark";
    attrs["style"] = "--bg:#000";
    mqMatches = false;
    listeners.forEach((fn) => fn());
    expect(attrs["data-theme"]).toBe("dark");
    expect(attrs["style"]).toBe("--bg:#000");
  });
});


