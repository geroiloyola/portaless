import { describe, expect, it } from "vitest";
import {
  USER_OWNED_THEME_PATHS,
  contrastRatio,
  validateThemeDefinition,
} from "../../src/lib/theme-contract";

describe("AI / MCP / Skills Theme Contract (v1.1.0)", () => {
  it("accepts creative light/dark themes with valid tokens and good WCAG AA contrast", () => {
    const result = validateThemeDefinition({
      name: "warm-editorial",
      lightVars: {
        bg: "#faf8f5",
        surface: "#ffffff",
        text: "#1f1d1a",
        muted: "#5c5649",
        accent: "#5a6b24",
        border: "#e2ddd3",
        "font-display": "Georgia, serif",
        "radius-card": "12px",
        "--portaless-highlight": "#eef4d7",
        "--ve-card-bg": "#ffffff",
      },
      darkVars: {
        bg: "#171614",
        surface: "#22201d",
        text: "#f4f1ea",
        accent: "#9eb64d",
      },
    });

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.normalizedTokens.accent).toBe("#9eb64d");
    expect(USER_OWNED_THEME_PATHS).toContain("src/config/site-skin.json");
  });

  it("rejects unsafe CSP A-07 vectors (@import, javascript:, expression, <script, </style, unknown tokens)", () => {
    const bad = validateThemeDefinition({
      tokens: {
        accent: "javascript:alert(1)",
        bg: "expression(alert(1))",
        border: "url(https://evil.example/bg.png)",
        "unknown-token": "#111111",
      },
      customCss: "@import url('https://fonts.example/css'); </style><script>alert(1)</script>",
    });

    expect(bad.valid).toBe(false);
    expect(bad.errors.some((e) => e.includes("javascript:"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("expression()"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("Remote url"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("outside the allowed Portaless theme namespace"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("@import"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("<script"))).toBe(true);
  });

  it("warns when text/background contrast falls below WCAG AA (4.5:1)", () => {
    expect(contrastRatio("#111111", "#ffffff")).toBeGreaterThan(15);
    expect(contrastRatio("#cccccc", "#ffffff")).toBeLessThan(2);

    const lowContrast = validateThemeDefinition({
      lightVars: {
        bg: "#ffffff",
        text: "#bbbbbb",
      },
    });
    expect(lowContrast.valid).toBe(true);
    expect(lowContrast.warnings).toHaveLength(1);
    expect(lowContrast.warnings[0]).toContain("WCAG AA");
  });
});
