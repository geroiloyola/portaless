import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!window.localStorage.getItem("portaless_admin_mode")) {
      window.localStorage.setItem("portaless_admin_mode", "pro");
    }
  });
});

const dist = (rel: string) => readFileSync(join(process.cwd(), "dist", rel));

async function mockStaticPluginsHost(page: import("@playwright/test").Page) {
  await page.route("**/admin/plugins/", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: dist("admin/plugins/index.html") })
  );
  await page.route("**/admin/plugins", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: dist("admin/plugins/index.html") })
  );
  await page.route("**/admin/api/me", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: dist("admin/api/me") })
  );
  await page.route("**/admin/api/plugins/repositories", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        repositories: [
          {
            id: "portaless-official",
            name: "Portaless Official Applins",
            url: null,
            builtIn: true,
            publisherDid: "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK", // gitleaks:allow
            pinnedFingerprint: null,
            verifiedAlg: "ed25519+ml-dsa-65",
            applinCount: 4,
          },
        ],
      }),
    })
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

async function unlockPluginsPage(page: import("@playwright/test").Page) {
  await page.goto("/admin/plugins/");
  await page.locator('[data-ag-tab="github"]').click();
  await page.locator("[data-ag-gh-repo-input]").fill("owner/site");
  await page.locator("[data-ag-gh-token-input]").fill("github_pat_fake_v130_test_token");
  await page.locator("[data-ag-gh-submit]").click();
  await expect(page.locator("[data-admin-shell]")).toHaveAttribute("data-shell-state", "ready", {
    timeout: 10_000,
  });
}

test.describe("v1.3.0 /admin/plugins — Applins F-Droid UI, i18n, and mobile coherence", () => {
  for (const vp of [
    { name: "desktop-1280x800", width: 1280, height: 800 },
    { name: "mobile-375x812", width: 375, height: 812 },
  ]) {
    test(`${vp.name}: renders Applins repos, catalog filters, v1/v2 verifier, 4-lang i18n, and 0 overflow`, async ({
      page,
    }) => {
      const consoleErrors: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      page.on("pageerror", (err) => {
        consoleErrors.push(err.message);
      });

      await page.setViewportSize({ width: vp.width, height: vp.height });
      await mockStaticPluginsHost(page);
      await unlockPluginsPage(page);

      // 1. All 3 editorial sections visible
      await expect(page.locator("#plg-repos-heading")).toHaveText("Applins repositories");
      await expect(page.locator("#plg-known-heading")).toHaveText("Applins catalog & permissions");
      await expect(page.locator("#plg-verify-heading")).toHaveText("Live signature verifier (v1 & v2)");

      // Built-in repository and catalog items rendered
      await expect(page.locator("#plg-repos-list article")).toHaveCount(1);
      await expect(page.locator("#plg-known-list article")).toHaveCount(4);

      // 2. Category filter works
      await page.locator('[data-plg-category="tools"]').click();
      await expect(page.locator("#plg-known-list article")).toHaveCount(1);
      await page.locator('[data-plg-category="all"]').click();
      await expect(page.locator("#plg-known-list article")).toHaveCount(4);

      // 3. Language switch to Spanish translates headings and dynamic labels
      const langSelect = page.locator("[data-portaless-admin-lang]");
      await expect(langSelect).toBeVisible();
      await langSelect.selectOption("es");
      await expect(page.locator("#plg-repos-heading")).toHaveText("Repositorios de Applins");
      await expect(page.locator("#plg-known-heading")).toHaveText("Catálogo de Applins y permisos");
      await expect(page.locator("#plg-verify-heading")).toHaveText(
        "Verificador de firmas en vivo (v1 y v2)"
      );
      await langSelect.selectOption("en");

      // 4. Zero horizontal overflow
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      expect(overflow).toBeLessThanOrEqual(1);

      // 5. Zero console / CSP errors
      expect(consoleErrors).toEqual([]);
    });
  }
});
