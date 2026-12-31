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
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";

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

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const STRICT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

/** Static file server over an isolated build dir (pattern of public-lineage-pill.spec.ts). */
async function startStaticDirServer(rootDir: string) {
  const absRoot = resolve(rootDir);
  const server = createServer((req, res) => {
    const rawPath = (req.url ?? "/").split("?")[0];
    if (rawPath === "/api/webmentions") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end('{"items":[]}');
      return;
    }
    if (rawPath === "/api/votes" || rawPath === "/explore.json") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end('{"items":[],"votes":{}}');
      return;
    }
    const cleanPath = decodeURIComponent(rawPath).replace(/^\/+/, "");
    let candidate = resolve(absRoot, cleanPath);
    if (!candidate.startsWith(absRoot)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    if (existsSync(candidate) && statSync(candidate).isDirectory()) {
      candidate = join(candidate, "index.html");
    }
    if (!existsSync(candidate) || !statSync(candidate).isFile()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ct = MIME[extname(candidate)] ?? "application/octet-stream";
    res.writeHead(200, { "Content-Type": ct, "Content-Security-Policy": STRICT_CSP });
    res.end(readFileSync(candidate));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  };
}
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
  await page.route(/\/admin\/publications(\/|\?|$)/, html("admin/publications/index.html"));
  await page.route(/\/admin\/pages(\/|\?|$)/, html("admin/pages/index.html"));
  await page.route(/\/admin\/plugins(\/|\?|$)/, html("admin/plugins/index.html"));
  await page.route(/\/admin\/public-sync(\/|\?|$)/, html("admin/public-sync/index.html"));
  await page.route(/\/admin\/backups(\/|\?|$)/, html("admin/backups/index.html"));
  await page.route(/\/admin\/updates(\/|\?|$)/, html("admin/updates/index.html"));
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
    // El perfil demo no incluye posts con pill interactiva: se construye un
    // build starter aislado (welcome.md tiene apwc + provenance), patron de
    // public-lineage-pill.spec.ts.
    const stageDir = mkdtempSync(join(tmpdir(), "portaless-a11y-stage-"));
    const outDir = mkdtempSync(join(tmpdir(), "portaless-a11y-out-"));
    let staticServer: { baseUrl: string; close: () => Promise<void> } | null = null;
    try {
      cpSync(join(process.cwd(), "site-profiles/starter/pages"), join(stageDir, "pages"), { recursive: true });
      cpSync(join(process.cwd(), "site-profiles/starter/posts"), join(stageDir, "posts"), { recursive: true });
      execFileSync(
        process.execPath,
        ["node_modules/astro/bin/astro.mjs", "build", "--outDir", outDir],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            PORTALESS_SITE_PROFILE: "starter",
            PORTALESS_STAGE_PROFILE_DIR: stageDir,
          },
          stdio: "pipe",
        }
      );
      staticServer = await startStaticDirServer(outDir);

      // Capa 1: articulo con la pill visible
      const res = await page.goto(`${staticServer.baseUrl}/blog/welcome/`);
      expect(res?.status()).toBe(200);
      await expect(page.locator("[data-lineage-root]")).toBeVisible();
      await expectAccessible(page, "/blog/welcome/ capa 1 (pill)");

      // Capa 2: panel expandido
      await page.locator("[data-lineage-toggle]").click();
      await expect(page.locator("[data-lineage-panel]")).toBeVisible();
      await expectAccessible(page, "/blog/welcome/ capa 2 (panel)");

      // Capa 3: modal completo
      const openModal = page.locator("[data-lineage-panel] [data-lineage-open-modal]");
      if (await openModal.count()) {
        await openModal.click();
        await expect(page.locator("[data-lineage-modal]")).toBeVisible();
        await expectAccessible(page, "/blog/welcome/ capa 3 (modal)");
      }
    } finally {
      await staticServer?.close();
      rmSync(stageDir, { recursive: true, force: true });
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  test("ApplinSlot publico (portaless-ui/v1 en post.meta y site.trust-bar): claro/oscuro, 375px/1440px, 0 peticiones externas, 0 cookies", async ({
    page,
    context,
  }) => {
    test.setTimeout(90_000);
    const stageDir = mkdtempSync(join(tmpdir(), "portaless-slots-stage-"));
    const outDir = mkdtempSync(join(tmpdir(), "portaless-slots-out-"));
    let staticServer: { baseUrl: string; close: () => Promise<void> } | null = null;
    try {
      cpSync(join(process.cwd(), "site-profiles/starter/pages"), join(stageDir, "pages"), { recursive: true });
      cpSync(join(process.cwd(), "site-profiles/starter/posts"), join(stageDir, "posts"), { recursive: true });
      const slotsPayload = JSON.stringify({
        slots: {
          "post.meta": [
            {
              schema: "portaless-ui/v1",
              surface: "slot",
              slot: "post.meta",
              pluginId: "portaless-reading-badge",
              blocks: [
                {
                  type: "badge",
                  tone: "neutral",
                  label: { en: "2 min read", es: "2 min de lectura" },
                },
              ],
            },
          ],
          "site.trust-bar": [
            {
              schema: "portaless-ui/v1",
              surface: "slot",
              slot: "site.trust-bar",
              pluginId: "portaless-provenance-badge",
              blocks: [
                {
                  type: "badge",
                  tone: "trust",
                  label: {
                    en: "Domain cryptographic identity verified (checked 2026-12-01)",
                    es: "Identidad criptográfica del dominio comprobada (2026-12-01)",
                  },
                },
                {
                  type: "disclosure",
                  summary: { en: "How to verify this identity", es: "Cómo comprobar esta identidad" },
                  blocks: [
                    {
                      type: "callout",
                      tone: "neutral",
                      title: { en: "What this does NOT guarantee", es: "Qué NO garantiza" },
                      body: {
                        en: "Only domain key control. It does not verify text truth or AI detection.",
                        es: "Solo control de clave del dominio. No verifica veracidad del texto ni detección de IA.",
                      },
                    },
                    {
                      type: "keyValue",
                      items: [
                        { label: { en: "Site DID", es: "DID del sitio" }, value: "did:apw:example.com", mono: true },
                      ],
                    },
                    {
                      type: "actions",
                      items: [
                        {
                          label: { en: "Technical DID document", es: "Documento DID técnico" },
                          variant: "ghost",
                          href: "/.well-known/did.json",
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      });

      execFileSync(
        process.execPath,
        ["node_modules/astro/bin/astro.mjs", "build", "--outDir", outDir],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            PORTALESS_SITE_PROFILE: "starter",
            PORTALESS_STAGE_PROFILE_DIR: stageDir,
            PORTALESS_APPLIN_SLOTS_JSON: slotsPayload,
          },
          stdio: "pipe",
        }
      );
      staticServer = await startStaticDirServer(outDir);
      const origin = new URL(staticServer.baseUrl).origin;
      const thirdPartyRequests: string[] = [];
      page.on("request", (req) => {
        const url = req.url();
        if (/^https?:\/\//i.test(url) && !url.startsWith(origin)) {
          thirdPartyRequests.push(url);
        }
      });

      for (const theme of ["light", "dark"] as const) {
        for (const vp of [
          { name: "mobile-375x812", width: 375, height: 812 },
          { name: "desktop-1440x900", width: 1440, height: 900 },
        ]) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          const res = await page.goto(`${staticServer.baseUrl}/blog/welcome/`);
          expect(res?.status()).toBe(200);
          await page.evaluate((t) => {
            document.documentElement.setAttribute("data-theme", t);
          }, theme);

          await expect(page.locator('[data-applin-slot="post.meta"] .pua-badge')).toBeVisible();
          const trustSlot = page.locator('[data-applin-slot="site.trust-bar"]');
          await expect(trustSlot).toBeVisible();
          await trustSlot.locator("summary.pua-disclosure-summary").click();
          await expect(trustSlot.locator(".pua-callout")).toBeVisible();

          const overflow = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          }));
          expect(
            overflow.scrollWidth,
            `ApplinSlot [${theme}/${vp.name}]: horizontal overflow`
          ).toBeLessThanOrEqual(overflow.innerWidth + 1);
          await expectAccessible(page, `/blog/welcome/ ApplinSlot [${theme}/${vp.name}]`);
        }
      }

      expect(thirdPartyRequests, "0 peticiones a terceros desde el navegador").toEqual([]);
      expect(await context.cookies(), "0 cookies").toEqual([]);
    } finally {
      await staticServer?.close();
      rmSync(stageDir, { recursive: true, force: true });
      rmSync(outDir, { recursive: true, force: true });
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

  for (const mode of ["simple", "pro"] as const) {
    const routes =
      mode === "pro"
        ? [
            "/admin/",
            "/admin/publications",
            "/admin/pages",
            "/admin/appearance",
            "/admin/plugins",
            "/admin/public-sync",
            "/admin/backups",
            "/admin/updates",
          ]
        : ["/admin/", "/admin/publications", "/admin/appearance"];
    for (const theme of ["light", "dark"] as const) {
      for (const vp of [
        { name: "desktop-1440x900", width: 1440, height: 900 },
        { name: "mobile-375x812", width: 375, height: 812 },
      ]) {
        test(`matrix (${mode} / ${theme} / ${vp.name}): ${routes.length} admin views WCAG + overflow`, async ({
          page,
        }) => {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          await page.addInitScript(
            ({ m, t }) => {
              window.localStorage.setItem("portaless_admin_mode", m);
              window.localStorage.setItem("portaless-theme", t);
            },
            { m: mode, t: theme }
          );
          await setupAdminRoutes(page);
          for (const route of routes) {
            await page.goto(route);
            await page.waitForLoadState("networkidle");
            await page.evaluate((t) => {
              document.documentElement.setAttribute("data-theme", t);
              const shell = document.querySelector("[data-admin-shell]");
              if (shell) shell.setAttribute("data-theme", t);
            }, theme);
            const overflow = await page.evaluate(() => ({
              scrollWidth: document.documentElement.scrollWidth,
              innerWidth: window.innerWidth,
            }));
            expect(
              overflow.scrollWidth,
              `${route} [${mode}/${theme}/${vp.name}]: horizontal overflow`
            ).toBeLessThanOrEqual(overflow.innerWidth + 1);
            await expectAccessible(page, `${route} [${mode}/${theme}/${vp.name}]`);
          }
        });
      }
    }
  }
});
