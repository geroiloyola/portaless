import { describe, expect, it } from "vitest";
import {
  applySiteSkinOverridesToPageTheme,
  hasCustomSiteSkin,
  normalizeSiteSkinConfig,
  resolveStaticSiteSkinCss,
} from "../../src/lib/site-skin-config";

describe("site-skin-config (v0.7.7 static + BaseLayout overrides)", () => {
  it("normalizes invalid skin/tokens fail-closed and detects custom overrides", () => {
    const def = normalizeSiteSkinConfig({});
    expect(def).toEqual({ skin: "base", tokens: {} });
    expect(hasCustomSiteSkin(def)).toBe(false);

    const custom = normalizeSiteSkinConfig({
      skin: "lanzamiento",
      tokens: {
        accent: "#ff00aa",
        bg: "javascript:alert(1)",
        unknownKey: "#123456",
      },
    });
    expect(custom.skin).toBe("lanzamiento");
    expect(custom.tokens).toEqual({ accent: "#ff00aa" });
    expect(hasCustomSiteSkin(custom)).toBe(true);
  });

  it("leaves ThemePack untouched when site-skin.json is default base with empty tokens", async () => {
    const config = normalizeSiteSkinConfig({ skin: "base", tokens: {} });
    const baseTheme = { name: "geroi-editorial", css: "--bg: #111111; --accent: #c5d86d" };
    const baseModes = {
      lightCss: "--bg: #f7f7f2; --accent: #c5d86d",
      darkCss: "--bg: #0e0b08; --accent: #c5d86d",
    };

    const res = await applySiteSkinOverridesToPageTheme(config, baseTheme, baseModes);
    expect(res.effectivePageTheme).toEqual(baseTheme);
    expect(res.effectivePageThemeModes).toEqual(baseModes);
  });

  it("overrides ThemePack (e.g. geroi-editorial) in both light and dark modes when custom skin or colors are set", async () => {
    const config = normalizeSiteSkinConfig({
      skin: "portafolio",
      tokens: {
        accent: "#ff00aa",
        bg: "#fef3c7",
      },
    });
    const baseTheme = { name: "geroi-editorial", css: "--bg: #111111; --accent: #c5d86d" };
    const baseModes = {
      lightCss: "--bg: #f7f7f2; --accent: #c5d86d",
      darkCss: "--bg: #0e0b08; --accent: #c5d86d",
    };

    const res = await applySiteSkinOverridesToPageTheme(config, baseTheme, baseModes);
    expect(res.effectivePageTheme?.css).toContain("--accent: #ff00aa");
    expect(res.effectivePageTheme?.css).toContain("--bg: #fef3c7");
    expect(res.effectivePageThemeModes?.lightCss).toContain("--accent: #ff00aa");
    expect(res.effectivePageThemeModes?.lightCss).toContain("--bg: #fef3c7");
    // Dark mode preserves brand overrides (--accent) without injecting light --bg
    expect(res.effectivePageThemeModes?.darkCss).toContain("--accent: #ff00aa");
    expect(res.effectivePageThemeModes?.darkCss).toContain("--bg: #261C15");

    const staticCss = await resolveStaticSiteSkinCss(config);
    expect(staticCss).toContain("html:root");
    expect(staticCss).toContain("--accent: #ff00aa;");
    expect(staticCss).toContain("--bg: #fef3c7;");
  });
});
