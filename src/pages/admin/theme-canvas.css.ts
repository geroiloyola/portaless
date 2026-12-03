import type { APIRoute } from "astro";
import {
  BUILTIN_THEMES,
  isSafeEditorialThemeValue,
  OPTIONAL_THEME_VARS,
  THEME_VARS,
} from "@portaless/visual-elements/themes";
import {
  ECOSYSTEM_THEME,
  resolveEcosystemPageTheme,
  resolveEcosystemPageThemeModes,
} from "../../lib/ecosystem-theme";

const ALLOWED_VARS = new Set<string>([...THEME_VARS, ...OPTIONAL_THEME_VARS]);
const OPTIONAL_SET = new Set<string>(OPTIONAL_THEME_VARS);

function sanitizeCssDecl(decl: string): string {
  const safeParts: string[] = [];
  for (const part of decl.split(";")) {
    const idx = part.indexOf(":");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!ALLOWED_VARS.has(key) || !val) continue;
    if (OPTIONAL_SET.has(key)) {
      if (!isSafeEditorialThemeValue(key, val)) continue;
    } else if (/[;{}<>]|url\(|expression\(/i.test(val)) {
      continue;
    }
    safeParts.push(`  ${key}: ${val};`);
  }
  return safeParts.join("\n");
}

/**
 * Generates static external CSS for `[data-ad-canvas][data-theme-pack="..."][data-theme="light|dark"]`.
 * Served as `'self'` stylesheet (strict CSP A-07, zero inline styles).
 */
export function buildThemeCanvasCss(): string {
  const blocks: string[] = [
    "/* Generated at build time for Portaless Visual Studio live canvas (CSP style-src 'self') */",
  ];

  const themeNames = new Set<string>(BUILTIN_THEMES.map((t) => t.name));
  if (ECOSYSTEM_THEME) themeNames.add(ECOSYSTEM_THEME);

  for (const name of themeNames) {
    const safeName = name.replace(/[^a-z0-9-]/gi, "");
    if (!safeName) continue;

    const modes = resolveEcosystemPageThemeModes(safeName);
    if (modes) {
      const lightBody = sanitizeCssDecl(modes.lightCss);
      const darkBody = sanitizeCssDecl(modes.darkCss);
      if (lightBody) {
        blocks.push(
          `[data-ad-canvas][data-theme-pack="${safeName}"][data-theme="light"] {\n${lightBody}\n}`
        );
      }
      if (darkBody) {
        blocks.push(
          `[data-ad-canvas][data-theme-pack="${safeName}"][data-theme="dark"] {\n${darkBody}\n}`
        );
      }
      continue;
    }

    const single = resolveEcosystemPageTheme(safeName);
    if (single && single.css) {
      const body = sanitizeCssDecl(single.css);
      if (body) {
        blocks.push(
          `[data-ad-canvas][data-theme-pack="${safeName}"][data-theme="light"],\n[data-ad-canvas][data-theme-pack="${safeName}"][data-theme="dark"] {\n${body}\n}`
        );
      }
    }
  }

  return blocks.join("\n\n") + "\n";
}

export const GET: APIRoute = () => {
  return new Response(buildThemeCanvasCss(), {
    status: 200,
    headers: {
      "content-type": "text/css; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
};
