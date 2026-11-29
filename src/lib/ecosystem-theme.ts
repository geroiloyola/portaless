// Tema del ecosistema Portaless (default: "portaless-nocturno").
// Un sitio satelite puede elegir otro ThemePack registrado (ej. "geroi-editorial")
// mediante `ecosystemTheme` en `src/config/header.json` (protegido en userOwnedPaths),
// sin necesidad de modificar src/lib/ecosystem-theme.ts.
import {
  BUILTIN_THEMES,
  hasDualMode,
  resolveThemePack,
  themeStyleDecl,
  themeStyleDeclForMode,
} from "@portaless/visual-elements/themes";
import { normalizeHeaderConfig } from "./header-config";
import headerConfigJson from "../config/header.json";

export const DEFAULT_ECOSYSTEM_THEME = "portaless-nocturno";

const configuredTheme = normalizeHeaderConfig(headerConfigJson).ecosystemTheme;

export const ECOSYSTEM_THEME = configuredTheme || DEFAULT_ECOSYSTEM_THEME;

export function resolveEcosystemPageTheme(themeName = ECOSYSTEM_THEME): { name: string; css: string } | undefined {
  const resolved = resolveThemePack(BUILTIN_THEMES, themeName);
  if (!resolved) {
    return themeName ? { name: themeName, css: "" } : undefined;
  }
  const css = hasDualMode(resolved)
    ? themeStyleDeclForMode(resolved, "light")
    : themeStyleDecl(resolved);
  return { name: resolved.name, css };
}

export function resolveEcosystemPageThemeModes(
  themeName = ECOSYSTEM_THEME
): { lightCss: string; darkCss: string } | undefined {
  const resolved = resolveThemePack(BUILTIN_THEMES, themeName);
  if (!resolved || !hasDualMode(resolved)) return undefined;
  return {
    lightCss: themeStyleDeclForMode(resolved, "light"),
    darkCss: themeStyleDeclForMode(resolved, "dark"),
  };
}

export function ecosystemPageTheme(): { name: string; css: string } | undefined {
  return resolveEcosystemPageTheme(ECOSYSTEM_THEME);
}

export function ecosystemPageThemeModes(): { lightCss: string; darkCss: string } | undefined {
  return resolveEcosystemPageThemeModes(ECOSYSTEM_THEME);
}
