import { describe, expect, it } from "vitest";
import { buildThemeCanvasCss } from "../../src/pages/admin/theme-canvas.css";

describe("theme-canvas.css static generator", () => {
  it("generates scoped CSS for light/dark modes under [data-ad-canvas] with safe values only", () => {
    const css = buildThemeCanvasCss();
    expect(css).toContain('[data-ad-canvas][data-theme-pack="portaless-editorial"][data-theme="light"]');
    expect(css).toContain('[data-ad-canvas][data-theme-pack="portaless-editorial"][data-theme="dark"]');
    expect(css).toContain("--font-display:");
    expect(css).toContain('[data-ad-canvas][data-theme-pack="portaless-nocturno"]');

    // No unsafe CSS injection patterns
    expect(css).not.toMatch(/url\(|expression\(|<script/i);
  });
});
