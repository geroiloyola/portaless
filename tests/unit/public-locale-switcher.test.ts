import { describe, expect, it } from "vitest";
import {
  normalizePublicLocales,
  renderPublicLocaleSwitcherHtml,
  resolvePublicLocaleLinks,
} from "../../src/lib/public-locales";
import { renderPublicHeaderHtml } from "../../src/lib/public-shell";

describe("configurable public locale switcher (v1.1.0)", () => {
  it("renders nothing when 0 or 1 locales are configured (satellite non-intrusion)", () => {
    expect(resolvePublicLocaleLinks([], "en")).toEqual([]);
    expect(renderPublicLocaleSwitcherHtml([], "en")).toBe("");

    const single = [{ code: "en", label: "English", url: "/" }];
    expect(resolvePublicLocaleLinks(single, "en")).toEqual([]);
    expect(renderPublicLocaleSwitcherHtml(single, "en")).toBe("");

    const headerSingle = renderPublicHeaderHtml({
      locale: "en",
      hasPosts: true,
      commerceEnabled: false,
      publicLocales: single,
    });
    expect(headerSingle).not.toContain("data-public-locale-switcher");
  });

  it("renders multi-language switcher (EN/ES/FR/ZH/PT) and resolves hreflang equivalents with clean fallback", () => {
    const locales = [
      { code: "en", label: "English", url: "/" },
      { code: "es", label: "Español", url: "/es/" },
      { code: "fr", label: "Français", url: "/fr/" },
      { code: "zh", label: "中文", url: "/zh/" },
      { code: "pt", label: "Português", url: "/pt/" },
    ];
    const alternates = [
      { hreflang: "en", href: "/pages/about/" },
      { hreflang: "es", href: "/es/paginas/acerca/" },
      { hreflang: "fr", href: "https://site.example/fr/a-propos/" },
      { hreflang: "x-default", href: "/pages/about/" },
    ];

    const links = resolvePublicLocaleLinks(locales, "en", alternates);
    expect(links).toHaveLength(5);
    expect(links[0]).toEqual({ code: "en", label: "English", href: "/pages/about/", active: true });
    expect(links[1]).toEqual({ code: "es", label: "Español", href: "/es/paginas/acerca/", active: false });
    expect(links[2]).toEqual({
      code: "fr",
      label: "Français",
      href: "https://site.example/fr/a-propos/",
      active: false,
    });
    // Pages without a zh/pt hreflang alternate fall back cleanly to the language base URL
    expect(links[3]).toEqual({ code: "zh", label: "中文", href: "/zh/", active: false });
    expect(links[4]).toEqual({ code: "pt", label: "Português", href: "/pt/", active: false });

    const html = renderPublicLocaleSwitcherHtml(locales, "en", alternates);
    expect(html).toContain('data-public-locale-switcher');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('href="/es/paginas/acerca/"');
    expect(html).toContain('href="/zh/"');
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
  });

  it("rejects unsafe URLs, invalid codes, and duplicate locales", () => {
    const normalized = normalizePublicLocales([
      { code: "en", label: "English", url: "/" },
      { code: "en", label: "Duplicate", url: "/en/" },
      { code: "es", label: "Bad JS", url: "javascript:alert(1)" },
      { code: "fr", label: "Français", url: "/fr/" },
      { code: "../bad", label: "Bad Code", url: "/bad/" },
    ]);
    expect(normalized).toEqual([
      { code: "en", label: "English", url: "/" },
      { code: "fr", label: "Français", url: "/fr/" },
    ]);
  });
});
