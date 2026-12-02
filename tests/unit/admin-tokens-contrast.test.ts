import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function parseHex(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  const full = clean.length === 3
    ? clean.split("").map((c) => c + c).join("")
    : clean;
  const num = Number.parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractBlockTokens(css: string, blockMatcher: RegExp): Record<string, string> {
  const match = css.match(blockMatcher);
  if (!match) return {};
  const body = match[1] ?? "";
  const tokens: Record<string, string> = {};
  for (const line of body.split("\n")) {
    const m = line.match(/(--ad-[a-z0-9-]+)\s*:\s*([^;]+);/i);
    if (m) tokens[m[1]] = m[2].trim();
  }
  return tokens;
}

function extractFallbackHex(val: string): string {
  const hexes = val.match(/#[0-9a-fA-F]{3,6}/g);
  if (!hexes || hexes.length === 0) {
    throw new Error(`No hex color found in token value: ${val}`);
  }
  return hexes[hexes.length - 1];
}

describe("AdminShell --ad-* tokens WCAG AA contrast", () => {
  const tokensCss = readFileSync(
    join(process.cwd(), "src/styles/admin/tokens.css"),
    "utf8"
  );

  const lightTokens = extractBlockTokens(
    tokensCss,
    /\[data-admin-shell\]\s*\{([\s\S]*?)\n\}/
  );
  const darkTokens = extractBlockTokens(
    tokensCss,
    /\[data-admin-shell\]\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/
  );

  it("ensures light mode ink tokens meet WCAG AA (>= 4.5:1) on surface and canvas", () => {
    const surface = extractFallbackHex(lightTokens["--ad-surface"]);
    const canvas = extractFallbackHex(lightTokens["--ad-canvas"]);
    for (const key of ["--ad-ink", "--ad-ink-2", "--ad-ink-3"]) {
      const ink = extractFallbackHex(lightTokens[key]);
      expect(contrastRatio(ink, surface), `light ${key} on surface`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(ink, canvas), `light ${key} on canvas`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("ensures dark mode ink tokens meet WCAG AA (>= 4.5:1) on surface and canvas", () => {
    const surface = extractFallbackHex(darkTokens["--ad-surface"]);
    const canvas = extractFallbackHex(darkTokens["--ad-canvas"]);
    for (const key of ["--ad-ink", "--ad-ink-2", "--ad-ink-3"]) {
      const ink = extractFallbackHex(darkTokens[key]);
      expect(contrastRatio(ink, surface), `dark ${key} on surface`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(ink, canvas), `dark ${key} on canvas`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("ensures --ad-on-accent meets WCAG AA (>= 4.5:1) on default accent and geroi-editorial gold (#D4AF37)", () => {
    const lightOnAccent = extractFallbackHex(lightTokens["--ad-on-accent"]);
    const lightAccent = extractFallbackHex(lightTokens["--ad-accent"]);
    const darkOnAccent = extractFallbackHex(darkTokens["--ad-on-accent"]);
    const darkAccent = extractFallbackHex(darkTokens["--ad-accent"]);

    expect(contrastRatio(lightOnAccent, lightAccent)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkOnAccent, darkAccent)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightOnAccent, "#D4AF37")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkOnAccent, "#D4AF37")).toBeGreaterThanOrEqual(4.5);
  });

  it("has zero hardcoded #261C15 in AdminAuthGate.astro and gate.css", () => {
    const gateAstro = readFileSync(
      join(process.cwd(), "src/components/AdminAuthGate.astro"),
      "utf8"
    );
    const gateCss = readFileSync(
      join(process.cwd(), "src/styles/admin/gate.css"),
      "utf8"
    );
    expect(gateAstro).not.toMatch(/#261c15/i);
    expect(gateCss).not.toMatch(/#261c15/i);
  });
});
