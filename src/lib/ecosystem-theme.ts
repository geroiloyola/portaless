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
const resolvedConfigured = configuredTheme ? resolveThemePack(BUILTIN_THEMES, configuredTheme) : undefined;

export const ECOSYSTEM_THEME = resolvedConfigured ? resolvedConfigured.name : DEFAULT_ECOSYSTEM_THEME;

export function ecosystemPageTheme(): { name: string; css: string } | undefined {
  const resolved = resolveThemePack(BUILTIN_THEMES, ECOSYSTEM_THEME);
  if (!resolved) return undefined;
  const css = hasDualMode(resolved)
    ? themeStyleDeclForMode(resolved, "light")
    : themeStyleDecl(resolved);
  return { name: resolved.name, css };
}

export function ecosystemPageThemeModes(): { lightCss: string; darkCss: string } | undefined {
  const resolved = resolveThemePack(BUILTIN_THEMES, ECOSYSTEM_THEME);
  if (!resolved || !hasDualMode(resolved)) return undefined;
  return {
    lightCss: themeStyleDeclForMode(resolved, "light"),
    darkCss: themeStyleDeclForMode(resolved, "dark"),
  };
}
