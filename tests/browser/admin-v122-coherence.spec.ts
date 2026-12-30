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
  await expect(page.locator("[data-admin-shell]")).toHaveAttribute("data-shell-state", "ready", {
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

      // 1. Exactly 1 visible language selector with 4 options (en, es, zh, pt), and changing to es translates DOM & gear aria-labels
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

      const simpleBtn = page.locator('[data-admin-mode-btn="simple"]');
      const proBtn = page.locator('[data-admin-mode-btn="pro"]');
      await expect(simpleBtn).toHaveAttribute("aria-label", "Simple");
      await expect(simpleBtn).toHaveAttribute("title", "Simple");
      await expect(proBtn).toHaveAttribute("aria-label", "Advanced");
      await expect(proBtn).toHaveAttribute("title", "Advanced");
      await expect(simpleBtn.locator('svg.ad-mode-icon--simple[viewBox="0 -960 960 960"]')).toBeVisible();
      await expect(proBtn.locator('svg.ad-mode-icon--pro[viewBox="0 -960 960 960"]')).toBeVisible();
      await expect(page.locator('link[href*="fonts.googleapis.com"]')).toHaveCount(0);

      await langSelects.selectOption("es");
      await expect(proBtn).toHaveAttribute("aria-label", "Avanzado");
      await expect(proBtn).toHaveAttribute("title", "Avanzado");
      await expect(page.locator(".ad-desk-recent-title")).toHaveText("Recientes");
      await langSelects.selectOption("en");
      await expect(proBtn).toHaveAttribute("aria-label", "Advanced");
      await expect(proBtn).toHaveAttribute("title", "Advanced");
      await expect(page.locator(".ad-desk-recent-title")).toHaveText("Recent");

      // 2. Exactly 1 visible search bar on /admin/ and zero horizontal overflow
      await expect(page.locator("[data-desk-search-input]")).toHaveCount(1);
      await expect(page.locator("[data-desk-search-input]")).toBeVisible();
      await expect(page.locator(".ad-topbar [data-ad-cmd-trigger]")).toHaveCount(0);

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      expect(overflow).toBeLessThanOrEqual(1);

      // 3. Mode toggle actually hides/shows [data-admin-tier="pro"] (NodeDetails, Advanced settings) and persists across reload
      const advancedSettings = page.locator("#ad-advanced-settings");
      const nodeDetails = page.locator("#ai-advanced-section");
      await expect(page.locator("html")).toHaveAttribute("data-admin-mode", "simple");
      await expect(advancedSettings).toBeHidden();
      await expect(nodeDetails).toBeHidden();

      await proBtn.click();
      await expect(page.locator("html")).toHaveAttribute("data-admin-mode", "pro");
      await expect(advancedSettings).toBeVisible();
      await expect(nodeDetails).toBeVisible();

      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-admin-mode", "pro");
      await expect(advancedSettings).toBeVisible();
      await expect(nodeDetails).toBeVisible();

      await simpleBtn.click();
      await expect(page.locator("html")).toHaveAttribute("data-admin-mode", "simple");
      await expect(advancedSettings).toBeHidden();
      await expect(nodeDetails).toBeHidden();

      // 4. Mobile dock Pages link points to /admin/pages & zero overflow on /admin/publications and /admin/appearance
      if (vp.width <= 640) {
        const dockPages = page.locator('[data-admin-bottom-dock] a[href$="/admin/pages"]');
        await expect(dockPages).toHaveCount(1);
      }

      for (const route of ["/admin/publications", "/admin/appearance"]) {
        await page.goto(route);
        const routeOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        );
        expect(routeOverflow).toBeLessThanOrEqual(1);
      }

      // 5. Navigating to /admin/pages/ in static / 404 mode shows default editable page, zero HTTP 404 error, and zero console errors
      const pageConsoleErrors: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") pageConsoleErrors.push(msg.text());
      });
      await page.route("**/admin/api/pages", (route) =>
        route.fulfill({ status: 404, contentType: "text/plain", body: "Not Found" })
      );
      const pagesRes = await page.goto("/admin/pages/");
      expect(pagesRes?.status()).toBe(200);
      await expect(page.locator("#pm-table")).toBeVisible();
      await expect(page.locator('#pm-tbody a[href="/admin/editor?slug=home"]')).toBeVisible();
      await expect(page.locator("#pm-load-error")).toBeHidden();
      await expect(page.locator("body")).not.toContainText("HTTP 404");
      expect(pageConsoleErrors).toEqual([]);
    });
  }
});
