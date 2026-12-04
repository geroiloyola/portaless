import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dist = (rel: string) => readFileSync(join(process.cwd(), "dist", rel));
const REPO = "https://api.github.com/repos/demo/demo.github.io";

const md = (lines: string[], body = "Cuerpo") => `---\n${lines.join("\n")}\n---\n\n${body}\n`;
const FILES: Record<string, string> = {
  "pub-one.md": md(
    ["title: Publicación uno", "pubDate: 2026-11-01", "draft: false", "flairs: [Open Source, Guía]", "apwc:", "  code: apwc-1", "  version: 1", "  contentHash: aaa", "provenance:", "  type: manual"],
  ),
  "auto-one.md": md(
    ["title: Nota automática", "pubDate: 2026-11-10", "draft: false", "flairs: [open source]", "apwc:", "  code: apwc-2", "  version: 2", "  contentHash: bbb", "provenance:", "  type: auto", "  agentName: Agente Bot", "  agentRuntime: urn:apw:agent:acme:harness:model:high"],
  ),
  "draft-md.md": md(["title: Borrador del repo", "pubDate: 2026-11-15", "draft: true", "flairs: [Guía]"]),
};

async function setupRoutes(page: Page, commits: Array<{ path: string; body: string }>) {
  const html = (rel: string) => (route: import("@playwright/test").Route) =>
    route.fulfill({ contentType: "text/html", body: dist(rel) });
  await page.route(/\/admin\/$/, html("admin/index.html"));
  await page.route(/\/admin\/editorial(\/|\?|$)/, html("admin/editorial/index.html"));
  await page.route(/\/admin\/publications(\/|\?|$)/, html("admin/publications/index.html"));
  await page.route(/\/admin\/flairs(\/|\?|$)/, html("admin/flairs/index.html"));
  await page.route("**/admin/api/me", (route) =>
    route.fulfill({ contentType: "application/json", body: dist("admin/api/me") })
  );
  await page.route(`${REPO}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ full_name: "demo/demo.github.io", default_branch: "main", permissions: { pull: true, push: true, admin: true } }),
    })
  );
  await page.route(`${REPO}/branches/*`, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ name: "main" }) })
  );
  await page.route(new RegExp(`${REPO.replace(/\//g, "\\/")}/contents/.*`), async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = decodeURIComponent(url.pathname.replace(/^\/repos\/demo\/demo\.github\.io\/contents\//, ""));
    if (req.method() === "PUT") {
      commits.push({ path, body: req.postData() || "" });
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ content: { sha: "new" }, commit: { sha: "c1", html_url: "https://github.com/demo/demo.github.io/commit/c1" } }),
      });
    }
    if (/^site-profiles\/[^/]+\/posts$/.test(path)) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          Object.keys(FILES).map((name) => ({ type: "file", name, path: `${path}/${name}`, sha: `sha-${name}` }))
        ),
      });
    }
    const name = path.split("/").pop() || "";
    if (FILES[name]) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ sha: `sha-${name}`, encoding: "base64", content: Buffer.from(FILES[name], "utf8").toString("base64") }),
      });
    }
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });
}

async function connect(page: Page, url: string) {
  await page.goto(url);
  await page.locator('[data-ag-tab="github"]').click();
  await page.locator("[data-ag-gh-repo-input]").fill("demo/demo.github.io");
  await page.locator("[data-ag-gh-token-input]").fill("ghp_editorial_test_write");
  await page.locator("[data-ag-gh-submit]").click();
}

function guard(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    errors.push(msg.text());
  });
  return errors;
}

async function expectClean(page: Page) {
  expect(await page.locator("[style]").count()).toBe(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const violations = await page.evaluate(
    () => (window as unknown as { __cspViolations?: string[] }).__cspViolations || []
  );
  expect(violations).toEqual([]);
}

test.describe("Admin editorial views v0.7.10", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (e) => {
        const w = window as unknown as { __cspViolations?: string[] };
        (w.__cspViolations = w.__cspViolations || []).push(`${e.violatedDirective}: ${e.blockedURI}`);
      });
    });
  });

  test("language selector toggles, persists and translates menus + empty state", async ({ page }) => {
    const errors = guard(page);
    await setupRoutes(page, []);
    await connect(page, "/admin/editorial?view=scheduled");

    const trigger = page.locator(".ad-sidebar [data-ad-lang-trigger]");
    await expect(trigger).toHaveText(/Idioma: Español ▴/);
    // Next to the theme toggle
    const bar = page.locator(".ad-sidebar .ad-sidebar-footer-bar");
    await expect(bar.locator("[data-ad-lang-trigger]")).toBeVisible();
    await expect(bar.locator("[data-ad-theme-toggle]")).toBeVisible();

    const nav = page.locator(".ad-sidebar .ad-nav-label");
    for (const label of ["Publicaciones", "Borradores", "Programadas", "Publicación Manual", "Revisar Publicaciones", "Flairs / Temas"]) {
      await expect(nav.filter({ hasText: new RegExp(`^${label}$`) })).toHaveCount(1);
    }
    await expect(page.locator("[data-ed-empty]")).toHaveText("No tienes publicaciones programadas para hoy.");

    await trigger.click();
    await expect(page.locator(".ad-sidebar [data-ad-lang-option]")).toHaveText(["Español", "English"]);
    await page.keyboard.press("Escape");
    await expect(page.locator(".ad-sidebar [data-ad-lang-menu]")).toBeHidden();
    await trigger.click();
    await page.locator("h1").click(); // outside click closes
    await expect(page.locator(".ad-sidebar [data-ad-lang-menu]")).toBeHidden();

    await trigger.click();
    await page.locator('.ad-sidebar [data-ad-lang-option="en"]').click();
    await expect(trigger).toHaveText(/Language: English ▴/);
    for (const label of ["Publications", "Drafts", "Scheduled", "Manual Publication", "Review Publications", "Flairs"]) {
      await expect(nav.filter({ hasText: new RegExp(`^${label}$`) })).toHaveCount(1);
    }
    await expect(page.locator("[data-ed-empty]")).toHaveText("You have no publications scheduled for today.");

    await page.reload();
    await expect(page.locator(".ad-sidebar [data-ad-lang-trigger]")).toHaveText(/Language: English ▴/);
    await expect(page.locator("[data-ed-empty]")).toHaveText("You have no publications scheduled for today.");
    expect(await page.evaluate(() => localStorage.getItem("portaless.admin.lang"))).toBe("en");

    await expectClean(page);
    expect(errors.filter((e) => !e.includes("status of 4"))).toEqual([]);
  });

  test("five views classify posts, drafts and manual/review deep links", async ({ page }) => {
    const errors = guard(page);
    await setupRoutes(page, []);
    await page.addInitScript(() => {
      localStorage.setItem(
        "portaless:draft:github:post:mi-borrador",
        JSON.stringify({ v: 1, savedAt: "2026-12-01T10:00:00Z", markdown: "---\ntitle: Mi borrador local\n---\nhola" })
      );
    });
    await connect(page, "/admin/editorial?view=published");

    const rows = page.locator("[data-ed-list] .ed-row");
    await expect(rows).toHaveCount(2);
    await expect(page.locator("[data-ed-list]")).not.toContainText("Borrador del repo");
    await expect(rows.first()).toContainText("Publicada");
    await expect(page.locator("[data-ed-list]")).toContainText("APWC v1");
    await expect(page.locator("[data-ed-list]")).toContainText("Manual");

    // Drafts: local github:post + repo draft: true
    await page.locator('.ad-sidebar [data-ad-nav-id="pub-drafts"]').click();
    await expect(page).toHaveURL(/view=drafts/);
    await expect(page.locator("[data-ed-list] .ed-row")).toHaveCount(2);
    await expect(page.locator("[data-ed-list]")).toContainText("Mi borrador local");
    await expect(page.locator("[data-ed-list]")).toContainText("Borrador del repo");
    await expect(page.locator('[data-ed-slug="mi-borrador"] a')).toHaveText("Continuar");

    // Discard asks for confirmation
    await page.locator('[data-ed-slug="mi-borrador"] button').click();
    await expect(page.locator("[data-ed-confirm]")).toBeVisible();
    await page.locator("[data-ed-confirm-cancel]").click();
    await expect(page.locator('[data-ed-slug="mi-borrador"]')).toHaveCount(1);
    await page.locator('[data-ed-slug="mi-borrador"] button').click();
    await page.locator("[data-ed-confirm-ok]").click();
    await expect(page.locator('[data-ed-slug="mi-borrador"]')).toHaveCount(0);

    // Scheduled: empty
    await page.locator('.ad-sidebar [data-ad-nav-id="pub-scheduled"]').click();
    await expect(page.locator("[data-ed-empty]")).toHaveText("No tienes publicaciones programadas para hoy.");

    // Review: only auto
    await page.locator('.ad-sidebar [data-ad-nav-id="pub-review"]').click();
    await expect(page.locator("[data-ed-list] .ed-row")).toHaveCount(1);
    const row = page.locator('[data-ed-slug="auto-one"]');
    await expect(row).toContainText("Agente Bot");
    await expect(row).toContainText("APWC v2");
    await expect(row.locator("a", { hasText: "Revisar y corregir" })).toHaveAttribute("href", /slug=auto-one&review=1/);
    await row.locator("a", { hasText: "Revisar y corregir" }).click();
    await expect(page).toHaveURL(/\/admin\/publications\?slug=auto-one&review=1/);
    await expect(page.locator("#pub-title")).toHaveValue("Nota automática");
    await expect(page.locator("[data-prov-type]")).toHaveValue("revisada");

    // Manual publication opens the clean editor with provenance manual
    await page.locator('.ad-sidebar [data-ad-nav-id="pub-manual"]').click();
    await expect(page).toHaveURL(/new=manual/);
    await expect(page.locator("#pub-title")).toHaveValue("");
    await expect(page.locator("[data-prov-type]")).toHaveValue("manual");

    await expect(page.locator('.ad-sidebar [data-ad-nav-id="pub-manual"]')).toHaveAttribute("aria-current", "page");
    expect(errors.filter((e) => !e.includes("status of 4"))).toEqual([]);
  });

  test("flairs menu previews and applies Open Source -> FOSS", async ({ page }) => {
    const errors = guard(page);
    const commits: Array<{ path: string; body: string }> = [];
    await setupRoutes(page, commits);
    await connect(page, "/admin/flairs");

    const row = page.locator('[data-flair="Open Source"]');
    await expect(row).toContainText("2");
    await row.locator("button", { hasText: "Ver artículos" }).click();
    await expect(row.locator(".fl-articles")).toBeVisible();

    await row.locator("button", { hasText: "Renombrar / Fusionar" }).click();
    await page.locator("[data-fl-input]").fill("FOSS");
    await page.locator("[data-fl-form] button[type=submit]").click();
    const preview = page.locator("[data-fl-preview]");
    await expect(preview.locator("li")).toHaveCount(2);
    await expect(preview).toContainText("pub-one.md");
    await expect(preview).toContainText("auto-one.md");
    await expect(preview).not.toContainText("draft-md.md");

    await page.locator("[data-fl-apply]").click();
    await expect(page.locator("[data-commit-dialog]")).toBeVisible();
    await page.locator("[data-commit-confirm]").click();
    await expect.poll(() => commits.length).toBe(2);
    const decoded = commits.map((c) => Buffer.from(JSON.parse(c.body).content, "base64").toString("utf8"));
    for (const text of decoded) {
      expect(text).toContain("FOSS");
      expect(text).toMatch(/version: [12]/);
      expect(text).toMatch(/provenance:\n {2}type: "?(manual|auto)"?/);
    }
    expect(errors.filter((e) => !e.includes("status of 4"))).toEqual([]);
  });

  for (const vp of [
    { width: 390, height: 844 },
    { width: 360, height: 740 },
  ]) {
    test(`mobile ${vp.width}x${vp.height}: no overflow, 44px targets, no [style]`, async ({ page }) => {
      await page.setViewportSize(vp);
      const errors = guard(page);
      await setupRoutes(page, []);
      await connect(page, "/admin/editorial?view=published");
      await expect(page.locator("[data-ed-list] .ed-row").first()).toBeVisible();
      await expectClean(page);
      for (const a of await page.locator("[data-ed-list] .ed-row__actions a").all()) {
        expect((await a.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }

      await page.locator("[data-ad-mobile-menu-open]").click();
      const trigger = page.locator("#ad-mobile-drawer [data-ad-lang-trigger]");
      await expect(trigger).toBeVisible();
      expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await trigger.click();
      for (const opt of await page.locator("#ad-mobile-drawer [data-ad-lang-option]").all()) {
        expect((await opt.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");

      for (const path of ["/admin/editorial?view=drafts", "/admin/editorial?view=review", "/admin/flairs"]) {
        await page.goto(path);
        await expect(page.locator("[data-ed-root], [data-fl-root]")).toBeVisible();
        await expect(page.locator("[data-ed-list] .ed-row, [data-fl-list] .ed-row").first()).toBeVisible();
        await expectClean(page);
      }
      expect(errors.filter((e) => !e.includes("status of 4"))).toEqual([]);
    });
  }
});
