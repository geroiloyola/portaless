// v0.8.0 E4: automated WCAG 2.2 AA accessibility audit (axe-core) over the
// key public and admin routes.
//   - Public: /, /explore/, /blog/ and one article with the 3-layer
//     <LineagePill> progressively disclosed (Layer 1 pill, Layer 2 panel,
//     Layer 3 modal) -- each state audited.
//   - Admin (GitHub Direct mode mocked, same dist/ + api.github.com pattern
//     as admin-desk/admin-editorial-views specs): /admin/,
//     /admin/editorial?view=published, /admin/flairs, /admin/appearance.
// Fails on any `critical` or `serious` violation with tags
// ['wcag2a','wcag2aa','wcag21aa','wcag22aa'].
// @axe-core/playwright is a devDependency: zero bytes in the production
// bundle or in static satellites (never imported from src/ or functions/).

import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dist = (rel: string) => readFileSync(join(process.cwd(), "dist", rel));
const REPO = "https://api.github.com/repos/demo/demo.github.io";
const A11Y_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];

async function expectAccessible(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  const blocking = results.violations.filter(
    (violation) => violation.impact === "critical" || violation.impact === "serious"
  );
  const summary = blocking.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    tags: violation.tags.filter((tag) => tag.startsWith("wcag")),
    help: violation.helpUrl,
    nodes: violation.nodes.slice(0, 5).map((node) => node.target.join(" ")),
  }));
  expect(summary, `${label}: critical/serious WCAG violations`).toEqual([]);
}

const md = (lines: string[], body = "Cuerpo") => `---\n${lines.join("\n")}\n---\n\n${body}\n`;
const FILES: Record<string, string> = {
  "pub-one.md": md([
    "title: Publicación uno",
    "pubDate: 2026-11-01",
    "draft: false",
    "flairs: [Open Source, Guía]",
    "apwc:",
    "  code: apwc-1",
    "  version: 1",
    "  contentHash: aaa",
    "provenance:",
    "  type: manual",
  ]),
  "auto-one.md": md([
    "title: Nota automática",
    "pubDate: 2026-11-10",
    "draft: false",
    "flairs: [open source]",
    "apwc:",
    "  code: apwc-2",
    "  version: 2",
    "  contentHash: bbb",
    "provenance:",
    "  type: auto",
    "  agentName: Agente Bot",
    "  agentRuntime: urn:apw:agent:acme:harness:model:high",
  ]),
};

/** GitHub Direct mode mocked over dist/ HTML (pattern of admin-editorial-views.spec.ts). */
async function setupAdminRoutes(page: Page) {
  const html = (rel: string) => (route: import("@playwright/test").Route) =>
    route.fulfill({ contentType: "text/html", body: dist(rel) });
  await page.route(/\/admin\/$/, html("admin/index.html"));
  await page.route(/\/admin\/editorial(\/|\?|$)/, html("admin/editorial/index.html"));
  await page.route(/\/admin\/flairs(\/|\?|$)/, html("admin/flairs/index.html"));
  await page.route(/\/admin\/appearance(\/|\?|$)/, html("admin/appearance/index.html"));
  await page.route("**/admin/api/me", (route) =>
    route.fulfill({ contentType: "application/json", body: dist("admin/api/me") })
  );
  await page.route(REPO, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        full_name: "demo/demo.github.io",
        default_branch: "main",
        permissions: { pull: true, push: true, admin: true },
      }),
    })
  );
  await page.route(`${REPO}/branches/*`, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ name: "main" }) })
  );
  await page.route(new RegExp(`${REPO.replace(/\//g, "\\/")}/contents/.*`), async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = decodeURIComponent(
      url.pathname.replace(/^\/repos\/demo\/demo\.github\.io\/contents\//, "")
    );
    if (/^site-profiles\/[^/]+\/posts$/.test(path)) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          Object.keys(FILES).map((name) => ({
            type: "file",
            name,
            path: `${path}/${name}`,
            sha: `sha-${name}`,
          }))
        ),
      });
    }
    const name = path.split("/").pop() || "";
    if (FILES[name]) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          type: "file",
          name,
          path,
          sha: `sha-${name}`,
          content: Buffer.from(FILES[name], "utf8").toString("base64"),
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([]),
    });
  });
  // Appearance (site-skin) mocks, pattern of appearance-github-direct.spec.ts.
  await page.route("https://api.github.com/repos/geroiloyola/geroiloyola.github.io", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        full_name: "geroiloyola/geroiloyola.github.io",
        default_branch: "main",
        permissions: { pull: true, push: true, admin: true },
      }),
    })
  );
  await page.route("https://api.github.com/repos/geroiloyola/geroiloyola.github.io/branches/*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ name: "main" }) })
  );
  await page.route("https://api.github.com/repos/geroiloyola/geroiloyola.github.io/contents/**", async (route) => {
    const url = route.request().url();
    if (url.includes("src/config/site-skin.json")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          sha: "sha_skin_v1",
          content: Buffer.from(JSON.stringify({ skin: "base", tokens: {} }), "utf8").toString("base64"),
        }),
      });
    }
    if (url.includes("src/config/header.json")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          sha: "sha_header_v1",
          content: Buffer.from(JSON.stringify({ siteTitle: "Test Site" }), "utf8").toString("base64"),
        }),
      });
    }
    return route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ message: "Not found" }),
    });
  });
}

test.describe("WCAG 2.2 AA (axe-core) - rutas publicas", () => {
  test("/, /explore/ y /blog/ sin violaciones critical/serious", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await expectAccessible(page, "GET /");

    await page.goto("/explore/");
    await page.waitForLoadState("networkidle");
    await expectAccessible(page, "GET /explore/");

    await page.goto("/blog/");
    await page.waitForLoadState("networkidle");
    await expectAccessible(page, "GET /blog/");
  });

  test("articulo con LineagePill: Capa 1 (pill), Capa 2 (panel) y Capa 3 (modal)", async ({ page }) => {
    // Capa 1: articulo con la pill visible
    await page.goto("/blog/bienvenida/");
    await expect(page.locator("[data-lineage-root]")).toBeVisible();
    await expectAccessible(page, "/blog/bienvenida/ capa 1 (pill)");

    // Capa 2: panel expandido
    await page.locator("[data-lineage-toggle]").click();
    await expect(page.locator("[data-lineage-panel]")).toBeVisible();
    await expectAccessible(page, "/blog/bienvenida/ capa 2 (panel)");

    // Capa 3: modal completo
    const openModal = page.locator("[data-lineage-panel] [data-lineage-open-modal]");
    if (await openModal.count()) {
      await openModal.click();
      await expect(page.locator("[data-lineage-modal]")).toBeVisible();
      await expectAccessible(page, "/blog/bienvenida/ capa 3 (modal)");
    }
  });
});

test.describe("WCAG 2.2 AA (axe-core) - rutas admin (GitHub Directo mockeado)", () => {
  test("/admin/ (desk)", async ({ page }) => {
    await setupAdminRoutes(page);
    await page.goto("/admin/");
    await page.waitForLoadState("networkidle");
    await expectAccessible(page, "GET /admin/");
  });

  test("/admin/editorial?view=published", async ({ page }) => {
    await setupAdminRoutes(page);
    await page.goto("/admin/editorial?view=published");
    await page.waitForLoadState("networkidle");
    await expectAccessible(page, "GET /admin/editorial?view=published");
  });

  test("/admin/flairs", async ({ page }) => {
    await setupAdminRoutes(page);
    await page.goto("/admin/flairs");
    await page.waitForLoadState("networkidle");
    await expectAccessible(page, "GET /admin/flairs");
  });

  test("/admin/appearance", async ({ page }) => {
    await setupAdminRoutes(page);
    await page.goto("/admin/appearance");
    await page.waitForLoadState("networkidle");
    await expectAccessible(page, "GET /admin/appearance");
  });
});
