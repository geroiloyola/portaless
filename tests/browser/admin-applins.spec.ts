import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { login } from "./helpers";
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
            applinCount: 3,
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

      // Built-in repository and catalog items rendered (v2.4.2: 8 items, 5 oficiales)
      await expect(page.locator("#plg-repos-list article")).toHaveCount(1);
      await expect(page.locator("#plg-known-list article")).toHaveCount(8);

      // 2. Category filter works (tools: forms, reading-badge, provenance-audit, ecom-offer, provenance-badge)
      await page.locator('[data-plg-category="tools"]').click();
      await expect(page.locator("#plg-known-list article")).toHaveCount(5);
      await page.locator('[data-plg-category="all"]').click();
      await expect(page.locator("#plg-known-list article")).toHaveCount(8);

      // 2b. v2.4.1: en GitHub Direct mode no hay sesion de servidor (cookie),
      // asi que las APIs /admin/api/* responden 401 y la seccion de instalados
      // degrada en silencio (diseno $0): sin articulos, sin aviso, sin botones.
      await expect(page.locator("#plg-installed-heading")).toHaveText("Installed Applins");
      await expect(page.locator("#plg-installed-list article")).toHaveCount(0);
      await expect(page.locator("#plg-installed-list p")).toHaveCount(0);
      await expect(page.locator("#plg-installer-notice")).toBeHidden();
      await expect(page.locator("#plg-known-list button", { hasText: "Install" })).toHaveCount(0);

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

  test("node mode: la seccion de instalados refleja el registro real via GET /admin/api/plugins/list", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      consoleErrors.push(err.message);
    });

    // Sesion de nodo REAL (cookie portaless_session) antes de cargar la pagina:
    // el init del controlador ya corre autenticado contra el servidor real.
    await login(page);
    await page.goto("/admin/plugins/");
    await expect(page.locator("[data-admin-shell]")).toHaveAttribute("data-shell-state", "ready", {
      timeout: 10_000,
    });

    // Fixture fresca: el PluginRegistryStore siembra hello-plugin +
    // commerce-plugin (demo) cuando el registro esta vacio (store-factory.ts),
    // asi que el endpoint real devuelve exactamente esos 2.
    await expect(page.locator("#plg-installed-heading")).toHaveText("Installed Applins");
    await expect(page.locator("#plg-installed-list article")).toHaveCount(2);
    await expect(page.locator("#plg-installed-list")).toContainText("Hello Plugin (demo)");
    await expect(page.locator("#plg-installed-list")).toContainText("Commerce Plugin");
    // Las capabilities sembradas como strings ("network:fetch") también se mappan.
    await expect(
      page.locator("#plg-installed-list .plg-cap-chip", { hasText: "network:fetch" })
    ).toHaveCount(2);
    // installerEnabled=false en la fixture -> aviso discreto visible, sin botones Instalar.
    await expect(page.locator("#plg-installer-notice")).toBeVisible();
    await expect(page.locator("#plg-known-list button", { hasText: "Install" })).toHaveCount(0);
    // El catalogo built-in sigue renderizando con sesion de nodo (v2.4.2: 8 items).
    await expect(page.locator("#plg-known-list article")).toHaveCount(8);

    expect(consoleErrors).toEqual([]);
  });
});
