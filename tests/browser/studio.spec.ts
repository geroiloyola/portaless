import { test, expect } from "@playwright/test";
import { login } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!window.localStorage.getItem("portaless_admin_mode")) {
      window.localStorage.setItem("portaless_admin_mode", "pro");
    }
  });
});

test.describe("Visual Studio v0.6.0 Block C", () => {
  test("inherits theme pack tokens, switches viewports/canvas theme independently, adds 7 blocks, reorders via keyboard & pointer, blocks XSS, and has 0 inline styles/CSP violations", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const text = msg.text();
      if (text.includes("status of 404")) return;
      errors.push(text);
    });
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (e) => {
        (window as unknown as { __cspViolations?: string[] }).__cspViolations =
          (window as unknown as { __cspViolations?: string[] }).__cspViolations || [];
        (window as unknown as { __cspViolations?: string[] }).__cspViolations!.push(
          `${e.violatedDirective}: ${e.blockedURI}`
        );
      });
    });

    await page.setViewportSize({ width: 1366, height: 900 });
    await login(page);
    await page.goto("/admin/editor?slug=studio-test-c&theme=portaless-editorial");

    await expect(page.locator("#editor-root .ad-studio")).toBeVisible({ timeout: 10_000 });

    // 1. Real theme pack token inheritance in light & dark modes
    const canvas = page.locator("[data-ad-canvas]");
    await expect(canvas).toHaveAttribute("data-theme-pack", "portaless-editorial");
    const fontDisplayLight = await canvas.evaluate((el) =>
      getComputedStyle(el).getPropertyValue("--font-display").trim()
    );
    expect(fontDisplayLight).toContain("Fraunces");

    // 2. Independent canvas theme toggle does NOT alter shell data-theme
    const shellThemeBefore = await page.locator("[data-admin-shell]").getAttribute("data-theme");
    await page.locator("[data-canvas-theme-toggle]").click();
    await expect(canvas).toHaveAttribute("data-theme", "dark");
    const fontDisplayDark = await canvas.evaluate((el) =>
      getComputedStyle(el).getPropertyValue("--font-display").trim()
    );
    expect(fontDisplayDark).toContain("Fraunces");
    await expect(page.locator("[data-admin-shell]")).toHaveAttribute("data-theme", shellThemeBefore!);

    // 3. Add all 7 semantic blocks from catalog
    const blockTypes = ["hero", "prose", "cards", "feed", "profile", "cta", "divider"] as const;
    for (const type of blockTypes) {
      await page.locator(`[data-add-block="${type}"]`).click();
    }
    await expect(page.locator('.ad-tree-list [role="option"]')).toHaveCount(7);
    await expect(page.locator(".ad-canvas-block")).toHaveCount(7);

    // 4. Viewport switcher Desktop -> Tablet -> Mobile shrinks canvas & collapses cards to 1 column
    const canvasPage = page.locator(".ad-canvas__page");
    const desktopWidth = (await canvasPage.boundingBox())!.width;

    await page.locator('[data-viewport-choice="tablet"]').click();
    await expect(canvas).toHaveAttribute("data-viewport", "tablet");

    await page.locator('[data-viewport-choice="mobile"]').click();
    await expect(canvas).toHaveAttribute("data-viewport", "mobile");
    // Wait briefly for CSS width transition
    await page.waitForTimeout(260);
    const mobileWidth = (await canvasPage.boundingBox())!.width;
    expect(mobileWidth).toBeLessThan(desktopWidth);
    expect(mobileWidth).toBeLessThanOrEqual(410);

    // Cards block collapses to 1 column in mobile canvas via @container
    const cardsColCount = await page.locator(".pl-cards").first().evaluate((el) => {
      const cols = getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).filter(Boolean);
      return cols.length;
    });
    expect(cardsColCount).toBe(1);

    const overflow = await canvasPage.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    await page.locator('[data-viewport-choice="desktop"]').click();

    // 5. Keyboard reordering (Alt+ArrowDown) moves first block to position 2 and announces via aria-live
    const firstOption = page.locator('.ad-tree-list [role="option"]').first();
    const firstIdBefore = await firstOption.getAttribute("data-block-id");
    await firstOption.click();
    await firstOption.focus();
    await page.keyboard.press("Alt+ArrowDown");

    const secondOptionAfter = page.locator('.ad-tree-list [role="option"]').nth(1);
    await expect(secondOptionAfter).toHaveAttribute("data-block-id", firstIdBefore!);
    await expect(page.locator(".ad-canvas-block").nth(1)).toHaveAttribute("data-block-id", firstIdBefore!);
    await expect(page.locator("[data-studio-live]")).toContainText("posición 2 de 7");

    // 6. Pointer drag on .ad-handle moves block back to position 1
    const secondHandle = page.locator('.ad-tree-list [role="option"]').nth(1).locator(".ad-handle");
    const firstTarget = page.locator('.ad-tree-list [role="option"]').first();
    const handleBox = (await secondHandle.boundingBox())!;
    const targetBox = (await firstTarget.boundingBox())!;
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + 4, { steps: 6 });
    await page.mouse.up();

    await expect(page.locator('.ad-tree-list [role="option"]').first()).toHaveAttribute(
      "data-block-id",
      firstIdBefore!
    );

    // 7. Paste XSS payload into prose block: renders as plain text, zero execution
    await page.locator('.ad-canvas-block[data-block-type="prose"]').first().click();
    const proseInput = page.locator('[data-insp-prose-input="true"]');
    await proseInput.fill("<img src=x onerror=alert(1)>");
    await expect(page.locator(".pl-prose").first()).toContainText("<img src=x onerror=alert(1)>");
    await expect(page.locator(".pl-prose img")).toHaveCount(0);

    // 8. VA6: Desktop Vista previa opens cleanly with Móvil/Tablet/Laptop device frames, closes via "Volver a editar" & Escape, and keeps editor interactive
    await page.locator("#btn-mobile-preview").click();
    const desktopPreview = page.locator("[data-mobile-preview-dialog]");
    await expect(desktopPreview).toBeVisible();
    const deviceFrame = desktopPreview.locator("[data-device-frame]");
    await expect(deviceFrame).toHaveAttribute("data-device-frame", "laptop");
    await desktopPreview.locator('[data-preview-device="tablet"]').click();
    await expect(deviceFrame).toHaveAttribute("data-device-frame", "tablet");
    await desktopPreview.locator('[data-preview-device="mobile"]').click();
    await expect(deviceFrame).toHaveAttribute("data-device-frame", "mobile");
    await expect(desktopPreview.locator("[data-mobile-preview-close]")).toContainText("Volver a editar");
    await desktopPreview.locator("[data-mobile-preview-close]").click();
    await expect(desktopPreview).toBeHidden();

    await page.locator("#btn-mobile-preview").click();
    await expect(desktopPreview).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(desktopPreview).toBeHidden();
    // Editor remains immediately interactive after closing preview (no freeze)
    await proseInput.fill("Editable tras cerrar vista previa v1");
    await expect(page.locator(".pl-prose").first()).toContainText("Editable tras cerrar vista previa v1");

    // 9. APWC 1.0 & versioned lineage v1 -> v2 in PublishDrawer on save
    await page.locator("#btn-publish-drawer").click();
    const drawer = page.locator("[data-publish-drawer]");
    await expect(drawer).toBeVisible();
    await page.locator("#btn-save").click();
    await expect(drawer.locator("[data-drawer-apwc-code]")).toHaveText(/^AW[1-9A-HJ-NP-Za-km-z]{19}$/, {
      timeout: 10_000,
    });
    const codeV1 = (await drawer.locator("[data-drawer-apwc-code]").textContent())!.trim();
    await expect(drawer.locator("[data-drawer-apwc-lineage]")).toHaveText("v1");

    // Edit content again and save -> evolves to v2 with parentApwc === codeV1
    await page.locator("[data-drawer-close]").click();
    await proseInput.fill("Editable tras cerrar vista previa v2");
    await page.locator("#btn-save").click();
    await page.locator("#btn-publish-drawer").click();
    await expect(drawer.locator("[data-drawer-apwc-lineage]")).toContainText(`v2 ← v1 (${codeV1})`, {
      timeout: 10_000,
    });
    const codeV2 = (await drawer.locator("[data-drawer-apwc-code]").textContent())!.trim();
    expect(codeV2).not.toBe(codeV1);
    expect(codeV2).toMatch(/^AW[1-9A-HJ-NP-Za-km-z]{19}$/);

    // 10. Strict CSP assertion: zero [style] attributes anywhere inside #editor-root, zero CSP/console errors
    const inlineStyleCount = await page.evaluate(
      () => document.querySelectorAll("#editor-root [style]").length
    );
    expect(inlineStyleCount).toBe(0);

    const violations = await page.evaluate(
      () => (window as unknown as { __cspViolations?: string[] }).__cspViolations || []
    );
    expect(violations).toEqual([]);
    expect(errors).toEqual([]);
  });
});
