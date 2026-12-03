import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

describe("PR A — /admin UX hierarchy, wizard rescue & publish clarity", () => {
  it("AdminShell nav-registry exposes direct links to /admin/wizard, /admin/security, /admin/settlement and logout action", () => {
    const nav = read("src/lib/admin/nav-registry.ts");
    const accountMenu = read("src/components/admin/AccountMenu.astro");
    expect(nav).toContain('href: "/admin/wizard"');
    expect(nav).toContain('href: "/admin/security"');
    expect(nav).toContain('href: "/admin/settlement"');
    expect(accountMenu).toContain("data-ad-account-logout");
  });

  it("Editorial Desk collapses advanced node/protocol details inside native <details> by default", () => {
    const desk = read("src/pages/admin/index.astro");
    const nodeDetails = read("src/components/admin/desk/NodeDetails.astro");
    const nav = read("src/lib/admin/nav-registry.ts");
    expect(desk).toContain("<NodeDetails");

    const detailsStart = nodeDetails.indexOf('<details class="ad-node" id="ai-advanced-section">');
    const detailsEnd = nodeDetails.indexOf("</details>", detailsStart);
    expect(detailsStart).toBeGreaterThan(-1);
    expect(detailsEnd).toBeGreaterThan(detailsStart);

    const detailsBlock = nodeDetails.slice(detailsStart, detailsEnd);
    expect(detailsBlock).not.toMatch(/<details[^>]*\bopen\b/);
    expect(detailsBlock).toContain('id="ai-apw-checklist"');
    expect(detailsBlock).toContain('id="ai-risk-summary"');

    // Protocol tools remain reachable in unified sidebar/command-palette nav registry
    expect(nav).toContain('href: "/admin/witness-index"');
    expect(nav).toContain('href: "/admin/trust-svri"');
    expect(nav).toContain('href: "/admin/authorized-escrow-providers"');
    expect(nav).toContain('href: "/admin/editor"');
    expect(nav).toContain('href: "/admin/pages"');
    expect(nav).toContain('href: "/admin/appearance"');
    expect(nav).toContain('href: "/admin/publish"');
  });

  it("wizard progress indicators are sequential 1..4 of 4 and step-2 has no broken /docs/DEPLOY_GITHUB_PAGES.md link", () => {
    expect(read("src/pages/admin/wizard/step-1-intent.astro")).toContain("Paso 1 de 4");
    const step2 = read("src/pages/admin/wizard/step-2-infrastructure.astro");
    expect(step2).toContain("Paso 2 de 4");
    expect(step2).not.toContain('href="/docs/DEPLOY_GITHUB_PAGES.md"');
    expect(step2).toContain("https://github.com/geroiloyola/portaless/blob/main/docs/DEPLOY_GITHUB_PAGES.md");
    expect(step2).toContain('href="/admin/wizard/step-4-backup-key"');
    expect(read("src/pages/admin/wizard/step-4-backup-key.astro")).toContain("Paso 3 de 4");
    expect(read("src/pages/admin/wizard/step-5-admin-credentials.astro")).toContain("Paso 4 de 4");
  });

  it("editor.astro and publish.astro clearly distinguish instant node publish from optional GitHub Pages export", () => {
    const editor = read("src/pages/admin/editor.astro");
    expect(editor).toContain("/pages/&lt;slug&gt;");
    expect(editor).toContain('href="/admin/publish"');

    const publish = read("src/pages/admin/publish.astro");
    expect(publish).toContain("GitHub Pages");
    expect(publish).toContain('href="/admin/editor"');
  });

  it("admin/index.astro, admin/pages.astro and admin/editor.astro expose the editable home (/) flow", () => {
    expect(read("src/pages/admin/index.astro")).toContain("/admin/editor?slug=home");
    expect(read("src/components/admin/desk/Greeting.astro")).toContain("/admin/editor?slug=home");
    const pages = read("src/pages/admin/pages.astro");
    expect(pages).toContain('href="/admin/editor?slug=home"');
    expect(pages).toContain('page.slug === "home"');
    const editor = read("src/pages/admin/editor.astro");
    expect(editor).toContain("defaultHomeLayout");
    expect(editor).toContain('slug === "home"');
  });

  it("admin/publish.astro handles buildRuntimeAvailable === false with a preventive notice", () => {
    const publish = read("src/pages/admin/publish.astro");
    expect(publish).toContain('id="publish-runtime-notice"');
    expect(publish).toContain("buildRuntimeAvailable");
    expect(publish).toContain("publishBtn.disabled = !buildRuntimeAvailable");
  });
});
