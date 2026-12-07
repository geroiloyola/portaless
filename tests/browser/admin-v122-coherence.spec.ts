import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dist = (rel: string) => readFileSync(join(process.cwd(), "dist", rel));

async function mockGitHubDirect(page: import("@playwright/test").Page) {
  await page.route("**/admin/", (route) =>
    route.fulfill({ contentType: "text/html", body: dist("admin/index.html") })
  );
  await page.route("**/admin/pages/", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: dist("admin/pages/index.html") })
  );
  await page.route("**/admin/api/me", (route) =>
    route.fulfill({ contentType: "application/json", body: dist("admin/api/me") })
  );
  await page.route("https://api.github.com/repos/owner/site", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        full_name: "owner/site",
        default_branch: "main",
        permissions: { push: true },
      }),
    })
  );
  await page.route("https://api.github.com/repos/owner/site/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([]),
    })
  );
}

async function connectGitHubDirect(page: import("@playwright/test").Page, url = "/admin/") {
  await page.goto(url);
  await page.locator('[data-ag-tab="github"]').click();
  await page.locator("[data-ag-gh-repo-input]").fill("owner/site");
  await page.locator("[data-ag-gh-token-input]").fill("github_pat_fake_v122_test_token");
  await page.locator("[data-ag-gh-submit]").click();
  await expect(page.locator("[data-admin-shell]")).toHaveAttribute("data-shell-state", "unlocked", {
    timeout: 10_000,
  });
}

test.describe("v1.2.2 Admin mobile & desktop UX coherence", () => {
  for (const vp of [
    { name: "mobile-375x812", width: 375, height: 812 },
    { name: "desktop-1280x800", width: 1280, height: 800 },
  ]) {
    test(`${vp.name}: single 4-lang selector, single search bar, working Simple/Pro toggle, and /admin/pages/ 200`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await mockGitHubDirect(page);
      await connectGitHubDirect(page, "/admin/");

      // 1. Exactly 1 visible language selector with 4 options (en, es, zh, pt), and changing to es translates DOM
      const langSelects = page.locator("[data-portaless-admin-lang]");
      await expect(langSelects).toHaveCount(1);
      await expect(langSelects).toBeVisible();
      await expect(page.locator("[data-ad-lang-trigger]")).toHaveCount(0);
      await expect(langSelects.locator("option")).toHaveText([
        "English",
        "Español",
        "中文",
        "Português",
      ]);

      await expect(page.locator("#ad-daily-heading")).toHaveText("Daily tasks");
      await langSelects.selectOption("es");
      await expect(page.locator("#ad-daily-heading")).toHaveText("Tareas diarias");
      await langSelects.selectOption("en");
      await expect(page.locator("#ad-daily-heading")).toHaveText("Daily tasks");

      // 2. Exactly 1 visible search bar on /admin/ and zero horizontal overflow
      await expect(page.locator("[data-desk-search-input]")).toHaveCount(1);
      await expect(page.locator("[data-desk-search-input]")).toBeVisible();
      await expect(page.locator(".ad-topbar [data-ad-cmd-trigger]")).toHaveCount(0);

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      expect(overflow).toBeLessThanOrEqual(1);

      // 3. Simple | Pro toggle actually hides/shows [data-admin-tier="pro"] and persists across reload
      const advancedSettings = page.locator("#ad-advanced-settings");
      await expect(page.locator("html")).toHaveAttribute("data-admin-mode", "simple");
      await expect(advancedSettings).toBeHidden();

      await page.locator('[data-admin-mode-btn="pro"]').click();
      await expect(page.locator("html")).toHaveAttribute("data-admin-mode", "pro");
      await expect(advancedSettings).toBeVisible();

      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-admin-mode", "pro");
      await expect(advancedSettings).toBeVisible();

      await page.locator('[data-admin-mode-btn="simple"]').click();
      await expect(page.locator("html")).toHaveAttribute("data-admin-mode", "simple");
      await expect(advancedSettings).toBeHidden();

      // 4. Navigating to /admin/pages/ never returns 404
      const pagesRes = await page.goto("/admin/pages/");
      expect(pagesRes?.status()).toBe(200);
    });
  }
});
