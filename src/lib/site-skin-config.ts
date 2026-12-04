import {
  emitSiteSkinCss,
  isSkinName,
  resolveActiveSkin,
  sanitizeTokens,
  type SkinName,
} from "@portaless/dashboard/skin-store";
import { spaceUnitForDensity, TOKEN_TO_CSS_VAR } from "@portaless/dashboard/skin-tokens";
import type { DesignTokens } from "@portaless/dashboard/types";

export interface SiteSkinConfig {
  skin: SkinName;
  tokens: DesignTokens;
}

export const DEFAULT_SITE_SKIN_CONFIG: SiteSkinConfig = {
  skin: "base",
  tokens: {},
};

const SITE_SKIN_MODULES = import.meta.glob<{ default?: unknown }>("../config/site-skin.json", {
  eager: true,
});

export function normalizeSiteSkinConfig(input: unknown): SiteSkinConfig {
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const skin: SkinName = isSkinName(raw.skin) ? raw.skin : "base";
  const { tokens } = sanitizeTokens(raw.tokens);
  return { skin, tokens };
}

export function loadSiteSkinConfig(
  modules: Record<string, unknown> = SITE_SKIN_MODULES
): SiteSkinConfig {
  const entry = Object.values(modules)[0];
  if (!entry || typeof entry !== "object") {
    return { skin: DEFAULT_SITE_SKIN_CONFIG.skin, tokens: {} };
  }
  const raw = "default" in entry ? (entry as { default?: unknown }).default : entry;
  return normalizeSiteSkinConfig(raw);
}

export function hasCustomSiteSkin(config: SiteSkinConfig): boolean {
  return config.skin !== "base" || Object.keys(config.tokens).length > 0;
}

export function tokensToInlineCssDecl(tokens: DesignTokens): string {
  const safe = sanitizeTokens(tokens).tokens;
  const parts: string[] = [];
  for (const [key, cssVar] of Object.entries(TOKEN_TO_CSS_VAR)) {
    const val = (safe as Record<string, unknown>)[key];
    if (typeof val === "string" && val.trim()) {
      parts.push(`${cssVar}: ${val}`);
    }
  }
  const spaceUnit = spaceUnitForDensity(tokens.density);
  if (spaceUnit) {
    parts.push(`--space-unit: ${spaceUnit}`);
  }
  return parts.join("; ");
}

export function mergeInlineCssDecl(baseCss: string | undefined, overrideCss: string | undefined): string {
  const cleanBase = (baseCss ?? "").trim().replace(/;+\s*$/, "");
  const cleanOverride = (overrideCss ?? "").trim().replace(/;+\s*$/, "");
  if (cleanBase && cleanOverride) return `${cleanBase}; ${cleanOverride}`;
  return cleanOverride || cleanBase;
}

export async function resolveStaticSiteSkinCss(config: SiteSkinConfig): Promise<string> {
  const resolved = await resolveActiveSkin(config.skin, config.tokens);
  return emitSiteSkinCss(resolved.light, resolved.dark);
}

export async function applySiteSkinOverridesToPageTheme(
  config: SiteSkinConfig,
  pageTheme?: { name: string; css: string },
  pageThemeModes?: { lightCss: string; darkCss: string }
): Promise<{
  effectivePageTheme?: { name: string; css: string };
  effectivePageThemeModes?: { lightCss: string; darkCss: string };
}> {
  if (!hasCustomSiteSkin(config)) {
    return {
      effectivePageTheme: pageTheme,
      effectivePageThemeModes: pageThemeModes,
    };
  }
  const resolved = await resolveActiveSkin(config.skin, config.tokens);
  const lightOverride = tokensToInlineCssDecl(resolved.light);
  const darkOverride = tokensToInlineCssDecl(resolved.dark);

  if (pageThemeModes) {
    const mergedLight = mergeInlineCssDecl(pageThemeModes.lightCss, lightOverride);
    const mergedDark = mergeInlineCssDecl(pageThemeModes.darkCss, darkOverride);
    return {
      effectivePageTheme: {
        name: pageTheme?.name || config.skin,
        css: mergedLight,
      },
      effectivePageThemeModes: {
        lightCss: mergedLight,
        darkCss: mergedDark,
      },
    };
  }

  if (pageTheme) {
    return {
      effectivePageTheme: {
        name: pageTheme.name,
        css: mergeInlineCssDecl(pageTheme.css, lightOverride),
      },
      effectivePageThemeModes: undefined,
    };
  }

  return {
    effectivePageTheme: undefined,
    effectivePageThemeModes: undefined,
  };
}
