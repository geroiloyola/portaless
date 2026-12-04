import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applySiteSkinOverridesToPageTheme,
  DEFAULT_SITE_SKIN_CONFIG,
  hasCustomSiteSkin,
  loadSiteSkinConfig,
  normalizeSiteSkinConfig,
  resolveStaticSiteSkinCss,
} from "../../src/lib/site-skin-config";

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (/\.(astro|ts|mts|js|mjs)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe("site-skin-config (v0.7.7 static + BaseLayout overrides, v0.7.8 optional satellite import)", () => {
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

  it("has zero static literal imports of site-skin.json in src/pages/ and src/layouts/", () => {
    const staticImportRe = /^\s*import\s+[\s\S]*?from\s+["'][^"']*site-skin\.json["']/m;
    const dirs = [
      resolve(process.cwd(), "src/pages"),
      resolve(process.cwd(), "src/layouts"),
      resolve(process.cwd(), "src/lib"),
    ];
    const offenders: string[] = [];
    for (const dir of dirs) {
      for (const file of collectSourceFiles(dir)) {
        const src = readFileSync(file, "utf8");
        if (staticImportRe.test(src)) {
          offenders.push(file);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("resolves cleanly to default base skin when site-skin.json is absent (satellite upgrade safety)", async () => {
    const absentConfig = loadSiteSkinConfig({});
    expect(absentConfig).toEqual(DEFAULT_SITE_SKIN_CONFIG);
    expect(hasCustomSiteSkin(absentConfig)).toBe(false);

    const css = await resolveStaticSiteSkinCss(absentConfig);
    expect(css).toContain("html:root");

    const presentConfig = loadSiteSkinConfig({
      "../config/site-skin.json": {
        default: {
          skin: "blog",
          tokens: { accent: "#2255aa" },
        },
      },
    });
    expect(presentConfig).toEqual({
      skin: "blog",
      tokens: { accent: "#2255aa" },
    });
  });
});
