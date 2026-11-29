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
