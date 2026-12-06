/**
 * Public Theme Contract for humans, AI agents, MCP clients, and Skills (v1.1.0).
 *
 * - Defines the allowed CSS token namespace for full creative freedom.
 * - Enforces hard CSP A-07 and safety boundaries (zero remote @import, zero javascript:,
 *   zero expression(), zero script/style tag escapes).
 * - Checks WCAG AA contrast (>= 4.5:1) when valid hex or rgb() text/surface pairs are provided.
 * - Keeps custom themes strictly inside userOwnedPaths (never corePaths).
 */

export const USER_OWNED_THEME_PATHS = [
  "src/config/site-skin.json",
  "src/config/header.json",
  "src/styles/custom.css",
] as const;

export const ALLOWED_SKIN_TOKEN_KEYS = [
  "bg",
  "surface",
  "panel-bg",
  "text",
  "fg",
  "muted",
  "accent",
  "accent-text",
  "border",
  "font-display",
  "font-sans",
  "font-mono",
  "radius-card",
  "radius-button",
  "radius-input",
  "space-section",
  "elevation",
] as const;

const ALLOWED_KEY_SET = new Set<string>(ALLOWED_SKIN_TOKEN_KEYS);

const ALLOWED_CSS_VAR_RE = /^--(?:portaless|ve|ad)-[a-z0-9-]{1,48}$/;
const ALLOWED_SHORT_VAR_RE = /^--(?:bg|surface|panel-bg|text|fg|muted|accent|accent-text|border|font-display|font-sans|font-mono|radius-[a-z0-9-]+|space-[a-z0-9-]+|elevation)$/;

const UNSAFE_VALUE_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /@import\b/i, reason: "Remote or CSS @import rules are disallowed under strict CSP A-07." },
  { re: /javascript\s*:/i, reason: "javascript: URLs are forbidden." },
  { re: /expression\s*\(/i, reason: "CSS expression() is forbidden." },
  { re: /<\s*script/i, reason: "<script tags are forbidden in theme definitions." },
  { re: /<\/\s*style/i, reason: "</style closing tags are forbidden in theme definitions." },
  { re: /data\s*:\s*text\/html/i, reason: "data:text/html URIs are forbidden." },
  { re: /url\s*\(\s*["']?\s*https?:/i, reason: "Remote url(http/https) assets are disallowed under strict CSP A-07." },
  { re: /[;{}<>]/, reason: "Semicolons, braces, and angle brackets are not allowed in token values." },
];

export interface ThemeDefinitionInput {
  name?: string;
  tokens?: Record<string, unknown>;
  lightVars?: Record<string, unknown>;
  darkVars?: Record<string, unknown>;
  customCss?: string;
}

export interface ThemeValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  normalizedTokens: Record<string, string>;
}

function isAllowedTokenName(rawName: string): boolean {
  const name = rawName.trim();
  if (ALLOWED_KEY_SET.has(name)) return true;
  if (ALLOWED_CSS_VAR_RE.test(name)) return true;
  if (ALLOWED_SHORT_VAR_RE.test(name)) return true;
  return false;
}

function parseColorRgb(raw: string): [number, number, number] | null {
  const value = raw.trim().toLowerCase();
  const hex3 = value.match(/^#([0-9a-f]{3})$/);
  if (hex3) {
    const h = hex3[1];
    return [
      parseInt(h[0] + h[0], 16),
      parseInt(h[1] + h[1], 16),
      parseInt(h[2] + h[2], 16),
    ];
  }
  const hex6 = value.match(/^#([0-9a-f]{6})$/);
  if (hex6) {
    const h = hex6[1];
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
    ];
  }
  const rgb = value.match(/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/);
  if (rgb) {
    const r = Number(rgb[1]);
    const g = Number(rgb[2]);
    const b = Number(rgb[3]);
    if (r <= 255 && g <= 255 && b <= 255) return [r, g, b];
  }
  return null;
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(colorA: string, colorB: string): number | null {
  const rgbA = parseColorRgb(colorA);
  const rgbB = parseColorRgb(colorB);
  if (!rgbA || !rgbB) return null;
  const lumA = relativeLuminance(rgbA);
  const lumB = relativeLuminance(rgbB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

function inspectTokenMap(
  map: Record<string, unknown> | undefined,
  scopeLabel: string,
  errors: string[],
  warnings: string[],
  normalized: Record<string, string>
): void {
  if (!map || typeof map !== "object") return;

  const localColors: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(map)) {
    const key = rawKey.trim();
    if (!isAllowedTokenName(key)) {
      errors.push(
        `Token "${key}" (${scopeLabel}) is outside the allowed Portaless theme namespace (--portaless-*, --ve-*, or standard skin keys).`
      );
      continue;
    }
    if (typeof rawVal !== "string") {
      errors.push(`Token "${key}" (${scopeLabel}) must be a string.`);
      continue;
    }
    const val = rawVal.trim();
    if (!val) continue;
    if (val.length > 160) {
      errors.push(`Token "${key}" (${scopeLabel}) exceeds the 160-character limit.`);
      continue;
    }
    const unsafe = UNSAFE_VALUE_PATTERNS.find((p) => p.re.test(val));
    if (unsafe) {
      errors.push(`Token "${key}" (${scopeLabel}) rejected: ${unsafe.reason}`);
      continue;
    }
    normalized[key] = val;
    localColors[key.replace(/^--(?:portaless-|ve-)?/, "")] = val;
  }

  const bg = localColors.bg || localColors.surface || localColors["panel-bg"];
  const fg = localColors.text || localColors.fg;
  if (bg && fg) {
    const ratio = contrastRatio(fg, bg);
    if (ratio !== null && ratio < 4.5) {
      warnings.push(
        `Low text contrast in ${scopeLabel}: ${fg} on ${bg} has ratio ${ratio}:1 (WCAG AA requires at least 4.5:1).`
      );
    }
  }
}

/**
 * Validates a theme definition (tokens, lightVars, darkVars, optional customCss)
 * against Portaless's CSP A-07, token namespace, and WCAG AA contrast contract.
 */
export function validateThemeDefinition(themeInput: unknown): ThemeValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const normalizedTokens: Record<string, string> = {};

  if (!themeInput || typeof themeInput !== "object") {
    return {
      valid: false,
      errors: ["Theme definition must be a JSON object with tokens, lightVars, or darkVars."],
      warnings,
      normalizedTokens,
    };
  }

  const input = themeInput as ThemeDefinitionInput;

  inspectTokenMap(input.tokens, "tokens", errors, warnings, normalizedTokens);
  inspectTokenMap(input.lightVars, "lightVars", errors, warnings, normalizedTokens);
  inspectTokenMap(input.darkVars, "darkVars", errors, warnings, normalizedTokens);

  if (typeof input.customCss === "string" && input.customCss.trim().length > 0) {
    const css = input.customCss;
    for (const rule of UNSAFE_VALUE_PATTERNS.slice(0, 7)) {
      if (rule.re.test(css)) {
        errors.push(`customCss rejected: ${rule.reason}`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    normalizedTokens,
  };
}
