import { test, expect, type Page } from "@playwright/test";
import { login } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!window.localStorage.getItem("portaless_admin_mode")) {
      window.localStorage.setItem("portaless_admin_mode", "pro");
    }
  });
});

const VIEWPORTS = [
  { name: "390x844", width: 390, height: 844 },
  { name: "360x740", width: 360, height: 740 },
] as const;

async function attachErrorTracking(page: Page) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      const w = window as unknown as { __cspViolations?: string[] };
      w.__cspViolations = w.__cspViolations || [];
      w.__cspViolations.push(`${e.violatedDirective}: ${e.blockedURI}`);
    });
  });
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (/Failed to load resource: the server responded with a status of (401|404)/i.test(text)) {
      return;
    }
    consoleErrors.push(text);
  });
  return {
    async assertClean() {
      const cspViolations = await page.evaluate(
        () => (window as unknown as { __cspViolations?: string[] }).__cspViolations || []
      );
      expect(cspViolations).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
    },
  };
}

async function assertNoHorizontalOverflow(page: Page, contextLabel: string) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `Horizontal overflow on ${contextLabel}: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`
  ).toBeLessThanOrEqual(metrics.innerWidth + 1);
}

test.describe("Admin Mobile Quick Editor & Responsive Audit (v0.6.2)", () => {
  test("editor mobile quick mode at 390x844: notice, touchable cards, edit dialog, live preview dialog, add/reorder blocks & CSP", async ({
    page,
  }) => {
    const tracker = await attachErrorTracking(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page);

    await page.goto("/admin/editor?slug=home");

    // 1. Mobile quick editor visible; desktop 3-pane layout hidden
    const notice = page.locator("[data-mobile-quick-notice]");
    await expect(notice).toBeVisible({ timeout: 10_000 });
    await expect(notice).toContainText("Modo móvil");
    await expect(page.locator(".ad-studio-pane--canvas")).toBeHidden();
    await expect(page.locator(".ad-studio-pane--structure")).toBeHidden();
    await expect(page.locator(".ad-studio-pane--inspector")).toBeHidden();

    const cards = page.locator("[data-mobile-block-list] .ad-mobile-card");
    const initialCount = await cards.count();
    expect(initialCount).toBeGreaterThanOrEqual(2);

    // Verify touch targets >= 44x44 on card buttons
    const editBtnBox = await cards.first().locator("[data-mobile-edit-btn]").boundingBox({ timeout: 8_000 });
    expect(editBtnBox).not.toBeNull();
    expect(editBtnBox!.height).toBeGreaterThanOrEqual(44);
    expect(editBtnBox!.width).toBeGreaterThanOrEqual(44);

    // 2. Tap first card -> opens fullscreen edit <dialog>, modify title, click Listo -> updates summary & marks dirty
    await cards.first().locator("[data-mobile-card-tap]").click({ timeout: 8_000 });
    const editDialog = page.locator("[data-mobile-edit-dialog]");
    await expect(editDialog).toBeVisible({ timeout: 8_000 });
    const textInputs = editDialog.locator("input[type='text']");
    const titleInput = (await textInputs.count()) > 1 ? textInputs.nth(1) : textInputs.first();
    await titleInput.fill("Título editado desde móvil", { timeout: 8_000 });
    await editDialog.locator("[data-mobile-edit-done]").click({ timeout: 8_000 });
    await expect(editDialog).toBeHidden({ timeout: 8_000 });

    await expect(cards.first().locator(".ad-mobile-card__summary")).toContainText(
      "Título editado desde móvil",
      { timeout: 8_000 }
    );
    await expect(page.locator("body")).toHaveAttribute("data-editor-state", "dirty", { timeout: 8_000 });

    // 3. Click Vista previa -> opens live preview <dialog> with device frame, theme canvas & no overflow
    await page.locator("#btn-mobile-preview").click({ timeout: 8_000 });
    const previewDialog = page.locator("[data-mobile-preview-dialog]");
    await expect(previewDialog).toBeVisible({ timeout: 8_000 });
    await expect(previewDialog.locator("[data-device-frame='mobile']")).toBeVisible({ timeout: 8_000 });
    await expect(previewDialog.locator(".ad-canvas[data-viewport='mobile']")).toBeVisible({ timeout: 8_000 });
    await previewDialog.locator("[data-preview-device='tablet']").click({ timeout: 8_000 });
    await expect(previewDialog.locator("[data-device-frame='tablet']")).toBeVisible({ timeout: 8_000 });
    await previewDialog.locator("[data-preview-device='mobile']").click({ timeout: 8_000 });
    const previewOverflow = await previewDialog.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(previewOverflow.scrollWidth).toBeLessThanOrEqual(previewOverflow.clientWidth + 1);
    await previewDialog.locator("[data-mobile-preview-theme]").click({ timeout: 8_000 });
    await expect(previewDialog.locator(".ad-canvas")).toHaveAttribute("data-theme", "dark", { timeout: 8_000 });
    await expect(previewDialog.locator("[data-mobile-preview-close]")).toContainText("Volver a editar");
    await previewDialog.locator("[data-mobile-preview-close]").click({ timeout: 8_000 });
    await expect(previewDialog).toBeHidden({ timeout: 8_000 });

    // Re-open and close with Escape -> editor remains immediately interactive
    await page.locator("#btn-mobile-preview").click({ timeout: 8_000 });
    await expect(previewDialog).toBeVisible({ timeout: 8_000 });
    await page.keyboard.press("Escape");
    await expect(previewDialog).toBeHidden({ timeout: 8_000 });

    // 4. Click + Añadir bloque -> add CTA block -> close edit dialog -> reorder with Subir/Bajar
    await page.locator("[data-mobile-add-block-btn]").click({ timeout: 8_000 });
    const catalogDialog = page.locator("[data-mobile-catalog-dialog]");
    await expect(catalogDialog).toBeVisible({ timeout: 8_000 });
    await catalogDialog.locator("[data-mobile-add-type='cta']").click({ timeout: 8_000 });
    await expect(editDialog).toBeVisible({ timeout: 8_000 });
    await editDialog.locator("[data-mobile-edit-done]").click({ timeout: 8_000 });

    await expect(cards).toHaveCount(initialCount + 1, { timeout: 8_000 });
    const secondBlockIdBefore = await cards.nth(1).getAttribute("data-block-id");
    await cards.nth(1).locator("[data-mobile-move-up]").click({ timeout: 8_000 });
    const firstBlockIdAfter = await cards.nth(0).getAttribute("data-block-id");
    expect(firstBlockIdAfter).toBe(secondBlockIdBefore);

    // 5. Open PublishDrawer on mobile -> readable & no horizontal overflow
    await page.locator("#btn-publish-drawer").click({ timeout: 8_000 });
    const drawer = page.locator("[data-publish-drawer]");
    await expect(drawer).toBeVisible({ timeout: 8_000 });
    await assertNoHorizontalOverflow(page, "/admin/editor PublishDrawer 390x844");
    await drawer.locator("[data-drawer-close]").click({ timeout: 8_000 });

    // 6. Strict CSP & zero inline styles inside #editor-root
    const inlineStyleCount = await page.evaluate(
      () => document.querySelectorAll("#editor-root [style]").length
    );
    expect(inlineStyleCount).toBe(0);
    await assertNoHorizontalOverflow(page, "/admin/editor 390x844");
    await tracker.assertClean();
  });

  for (const vp of VIEWPORTS) {
    test(`zero horizontal overflow across all 7 admin pages at ${vp.name} (auth + incognito gate)`, async ({
      page,
    }) => {
      const tracker = await attachErrorTracking(page);
      await page.setViewportSize({ width: vp.width, height: vp.height });

      // Incognito AdminAuthGate on /admin/
      await page.goto("/admin/");
      await assertNoHorizontalOverflow(page, `/admin/ incognito ${vp.name}`);

      // Authenticate as Node admin and sweep all 7 migrated pages
      await login(page);
      const routes = [
        "/admin/",
        "/admin/editor?slug=home",
        "/admin/publications",
        "/admin/pages",
        "/admin/appearance",
        "/admin/plugins",
        "/admin/updates",
      ];

      for (const route of routes) {
        await page.goto(route);
        await page.waitForLoadState("networkidle").catch(() => {});
        await assertNoHorizontalOverflow(page, `${route} ${vp.name}`);
      }

      // Verify PublishDrawer opens cleanly on /admin/publications at this mobile viewport
      await page.goto("/admin/publications");
      await page.locator("#pub-drawer-toggle").click();
      await expect(page.locator("[data-publish-drawer]")).toBeVisible();
      await assertNoHorizontalOverflow(page, `/admin/publications PublishDrawer ${vp.name}`);
      await page.locator("[data-publish-drawer] [data-drawer-close]").click();

      await tracker.assertClean();
    });
  }
});
