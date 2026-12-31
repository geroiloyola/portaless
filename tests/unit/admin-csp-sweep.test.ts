import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) results.push(...walkFiles(full));
    else results.push(full);
  }
  return results;
}

describe("AdminShell strict CSP (A-07) & DOM safety sweep", () => {
  it("contains zero unsafe DOM HTML sinks in new and legacy admin shell code", () => {
    const studioDir = join(process.cwd(), "src/components/admin/studio");
    const studioFiles = walkFiles(studioDir);
    expect(studioFiles.length).toBeGreaterThanOrEqual(7);

    const adminPagesDir = join(process.cwd(), "src/pages/admin");
    const adminPageFiles = walkFiles(adminPagesDir).filter((f) => f.endsWith(".astro"));
    expect(adminPageFiles.length).toBeGreaterThanOrEqual(20);

    const files = [
      ...walkFiles(join(process.cwd(), "src/lib/admin")),
      ...walkFiles(join(process.cwd(), "src/components/admin")),
      ...adminPageFiles,
      ...walkFiles(join(process.cwd(), "packages/visual-elements/src/blocks")),
      join(process.cwd(), "packages/visual-elements/src/editor/canvas-controller.ts"),
      join(process.cwd(), "packages/visual-elements/src/editor/tree-controller.ts"),
      join(process.cwd(), "packages/visual-elements/src/editor/inspector-controller.ts"),
      join(process.cwd(), "packages/visual-elements/src/editor/block-keyboard.ts"),
      join(process.cwd(), "packages/visual-elements/src/editor/pointer-drag.ts"),
      join(process.cwd(), "packages/visual-elements/src/editor/mobile-quick-editor.ts"),
      join(process.cwd(), "packages/visual-elements/src/editor/studio.ts"),
      join(process.cwd(), "src/components/AdminShell.astro"),
      join(process.cwd(), "src/components/AdminAuthGate.astro"),
      join(process.cwd(), "src/components/trust/SvriBadge.astro"),
      join(process.cwd(), "src/lib/admin-capabilities.ts"),
      join(process.cwd(), "src/lib/admin/error-format.ts"),
      join(process.cwd(), "src/lib/agent-policy.ts"),
      join(process.cwd(), "src/lib/pwa-register.ts"),
      join(process.cwd(), "src/lib/plugin-trust.ts"),
      // PR 3 (portaless-ui/v1): renderizadores de superficies de Applins.
      join(process.cwd(), "src/components/applins/UiSurface.astro"),
      join(process.cwd(), "src/components/applins/UiBlock.astro"),
    ];

    const unsafeSinkRe = /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/;
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      expect(content, `Unsafe DOM sink in ${file}`).not.toMatch(unsafeSinkRe);
    }

    for (const file of [
      ...studioFiles,
      ...adminPageFiles,
      join(process.cwd(), "src/components/trust/SvriBadge.astro"),
      join(process.cwd(), "src/components/applins/UiSurface.astro"),
      join(process.cwd(), "src/components/applins/UiBlock.astro"),
    ]) {
      const content = readFileSync(file, "utf8");
      expect(content, `Inline style=""/style={} in ${file}`).not.toMatch(/\sstyle\s*=\s*["'{]/i);
      expect(content, `Inline on*= handler in ${file}`).not.toMatch(/\son[a-z]+\s*=/i);
      expect(content, `Inline <style is:inline> in ${file}`).not.toMatch(/<style[^>]*\bis:inline\b/i);
      expect(content, `Dynamic inline style mutation in ${file}`).not.toMatch(/\.setAttribute\(\s*["']style["']|\.style\.cssText\b/i);
    }
  });

  it("portaless-ui/v1: componentes Applin sin set:html y CSS editorial sin sombras/gradientes/filtros", () => {
    const componentFiles = [
      join(process.cwd(), "src/components/applins/UiSurface.astro"),
      join(process.cwd(), "src/components/applins/UiBlock.astro"),
      join(process.cwd(), "src/lib/admin/ui-surface-renderer.ts"),
      join(process.cwd(), "src/lib/admin/applin-app-controller.ts"),
      join(process.cwd(), "src/pages/admin/plugins/app.astro"),
    ];
    for (const file of componentFiles) {
      const content = readFileSync(file, "utf8");
      expect(content, `set:html in ${file}`).not.toMatch(/set:html/);
      expect(content, `raw HTML sink in ${file}`).not.toMatch(
        /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/
      );
    }

    const css = readFileSync(join(process.cwd(), "src/styles/applins-ui.css"), "utf8");
    expect(css, "box-shadow in applins-ui.css").not.toMatch(/box-shadow/);
    expect(css, "gradient in applins-ui.css").not.toMatch(/linear-gradient|radial-gradient/);
    expect(css, "backdrop-filter in applins-ui.css").not.toMatch(/backdrop-filter/);
    // tabular-nums obligatorio en metricas y columnas numericas
    expect(css).toMatch(/font-variant-numeric:\s*tabular-nums/);
  });

  it("Provenance Badge & Verify Identity: 0 JS cliente, 0 set:html, 0 style=, 0 on*= y CSS editorial plano", () => {
    const provenanceAstroFiles = [
      join(process.cwd(), "src/components/SiteIdentityBadge.astro"),
      join(process.cwd(), "src/components/VerifyIdentityPage.astro"),
      join(process.cwd(), "src/pages/verify-identity.astro"),
      join(process.cwd(), "src/pages/como-comprobarlo.astro"),
    ];
    for (const file of provenanceAstroFiles) {
      const content = readFileSync(file, "utf8");
      expect(content, `set:html in ${file}`).not.toMatch(/set:html/);
      expect(content, `raw HTML sink in ${file}`).not.toMatch(
        /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/
      );
      expect(content, `<script> in ${file}`).not.toMatch(/<script\b/i);
      expect(content, `Inline style=""/style={} in ${file}`).not.toMatch(/\sstyle\s*=\s*["'{]/i);
      expect(content, `Inline on*= handler in ${file}`).not.toMatch(/\son[a-z]+\s*=/i);
      expect(content, `Inline <style is:inline> in ${file}`).not.toMatch(/<style[^>]*\bis:inline\b/i);
    }

    const provenanceTsFiles = [
      join(process.cwd(), "src/lib/site-identity-badge.ts"),
      join(process.cwd(), "src/lib/site-identity-resolver.ts"),
      join(process.cwd(), "src/lib/verify-identity-content.ts"),
    ];
    for (const file of provenanceTsFiles) {
      const content = readFileSync(file, "utf8");
      expect(content, `raw HTML sink in ${file}`).not.toMatch(
        /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/
      );
    }

    for (const cssPath of [
      join(process.cwd(), "src/styles/site-identity-badge.css"),
      join(process.cwd(), "src/styles/verify-identity.css"),
    ]) {
      const css = readFileSync(cssPath, "utf8");
      expect(css, `box-shadow in ${cssPath}`).not.toMatch(/box-shadow/);
      expect(css, `gradient in ${cssPath}`).not.toMatch(/linear-gradient|radial-gradient/);
      expect(css, `backdrop-filter in ${cssPath}`).not.toMatch(/backdrop-filter/);
    }
  });

  it("compiled HTML for 100% of dist/admin pages has 0 inline scripts, 0 on* handlers, 0 <style>, and 0 style=", () => {
    const distAdminDir = join(process.cwd(), "dist/admin");
    if (!existsSync(distAdminDir)) {
      // dist/ is generated by `npm run build` before full verification / CI
      return;
    }

    const htmlFiles = walkFiles(distAdminDir).filter((f) => f.endsWith(".html"));
    expect(htmlFiles.length).toBeGreaterThanOrEqual(20);

    for (const abs of htmlFiles) {
      const rel = abs.slice(process.cwd().length + 1);
      const html = readFileSync(abs, "utf8");
      // 0 inline executable scripts (allow <script type="application/json"> and <script ... src="...">)
      const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
      for (const m of scriptTags) {
        const attrs = m[1] || "";
        const body = (m[2] || "").trim();
        const isJson = /type\s*=\s*["']application\/json["']/i.test(attrs);
        const hasSrc = /\bsrc\s*=/i.test(attrs);
        if (!isJson && !hasSrc) {
          expect(body, `Inline executable <script> in ${rel}`).toBe("");
        }
      }

      // 0 inline event handlers
      expect(html, `Inline on*= handler in ${rel}`).not.toMatch(/\son[a-z]+\s*=/i);

      // 0 inline <style> tags in emitted HTML
      expect(html, `Inline <style> in ${rel}`).not.toMatch(/<style\b/i);

      // 0 inline style="" attributes
      expect(html, `Inline style="" attribute in ${rel}`).not.toMatch(/\sstyle\s*=\s*["']/i);
    }
  });
});
