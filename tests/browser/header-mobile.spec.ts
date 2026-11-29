// Contrato Gemini-style: (=) + marca/titulo a la izquierda; 1 accion principal + "..." a la derecha.
import { test, expect } from "@playwright/test";

const HOME_URL = "/";
const RUNTIME_URL = "/pages/creator-demo/";

test("movil: una sola fila con (=) + marca a la izquierda y 1 accion + ... a la derecha", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(HOME_URL);

  const left = page.locator("header.site-header .header-left");
  const menuBtn = left.locator("[data-header-menu-toggle]");
  const brandHome = left.locator("a.brand.nav-home");
  await expect(menuBtn).toBeVisible();
  await expect(brandHome).toHaveAttribute("href", "/");
  await expect(brandHome).toHaveAccessibleName(/Portaless|Inicio/i);

  const utilities = page.locator("header.site-header .header-right");
  await expect(utilities).toBeVisible();
  await expect(utilities.locator(".header-primary-action")).toHaveCount(1);
  const moreBtn = utilities.locator("[data-header-more-toggle]");
  await expect(moreBtn).toBeVisible();
  await expect(page.locator("header.site-header .header-trust")).toHaveCount(0);
  await expect(page.locator("footer.site-footer a[href='/trust/']")).toBeVisible();

  const row = page.locator("header.site-header .site-header-row");
  const rowGeometry = await row.evaluate((element) => {
    const leftBox = element.querySelector(".header-left")!.getBoundingClientRect();
    const actionsBox = element.querySelector(".header-right")!.getBoundingClientRect();
    return { leftBox, actionsBox, documentWidth: document.documentElement.scrollWidth };
  });
  expect(Math.round(rowGeometry.leftBox.top)).toBe(Math.round(rowGeometry.actionsBox.top));
  expect(rowGeometry.leftBox.right).toBeLessThanOrEqual(rowGeometry.actionsBox.left + 1);
  expect(rowGeometry.documentWidth).toBeLessThanOrEqual(390);

  // Abrir popover (...) muestra idioma y Compartir con icono + etiqueta.
  await moreBtn.click();
  await expect(moreBtn).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("header.site-header [data-header-popover] .header-lang")).toBeVisible();
  await expect(page.locator("header.site-header [data-header-popover] [data-portaless-share]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(moreBtn).toHaveAttribute("aria-expanded", "false");

  // Abrir menu (=) muestra Publicaciones/Explorar y navega de verdad.
  await menuBtn.click();
  await expect(menuBtn).toHaveAttribute("aria-expanded", "true");
  for (const href of ["/blog/", "/explore/"]) {
    const link = page.locator(`header.site-header a.nav-link[href='${href}']`);
    await expect(link).toBeVisible();
    await expect(link.locator(".nav-ico svg")).toBeVisible();
    await expect(link.locator(".nav-txt")).toBeVisible();
  }
  await page.locator("header.site-header a.nav-link[href='/explore/']").click();
  await expect(page).toHaveURL(/\/explore\/$/);
});

test("320px: controles del header caben en un renglón sin targets menores de 44px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto(HOME_URL);
  const row = page.locator("header.site-header .site-header-row");
  const controls = page.locator(
    "header.site-header [data-header-menu-toggle], header.site-header a.brand.nav-home, header.site-header .header-right .header-primary-action, header.site-header .header-right [data-header-more-toggle]"
  );
  const boxes = await controls.evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y, right: rect.right, width: rect.width, height: rect.height };
    })
  );
  expect(boxes.length).toBeGreaterThanOrEqual(4);
  expect(new Set(boxes.map((box) => Math.round(box.y))).size).toBe(1);
  for (const box of boxes) {
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  expect(await row.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("movil: el shell runtime emite el mismo header Gemini-style", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(RUNTIME_URL);

  const menuBtn = page.locator("header.site-header [data-header-menu-toggle]");
  await expect(menuBtn).toBeVisible();
  await expect(page.locator("header.site-header .header-left a.brand.nav-home")).toHaveAttribute("href", "/");
  await menuBtn.click();
  await expect(page.locator("header.site-header a.nav-link[href='/explore/'] .nav-ico svg")).toBeVisible();
  await expect(page.locator("header.site-header a.nav-link[href='/explore/'] .nav-txt")).toBeVisible();

  await page.locator("header.site-header [data-header-more-toggle]").click();
  await expect(page.locator("header.site-header [data-portaless-share]")).toBeVisible();
  await expect(page.locator("header.site-header .header-trust")).toHaveCount(0);
  await expect(page.locator("footer.site-footer a[href='/trust/']")).toBeVisible();
  expect(await page.locator("header.site-header nav.site-nav .header-right").count()).toBe(0);
});

test("desktop: el header unificado abre (=) con enlaces de texto e icono", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(HOME_URL);

  await page.locator("header.site-header [data-header-menu-toggle]").click();
  const explore = page.locator("header.site-header a.nav-link[href='/explore/']");
  await expect(explore).toBeVisible();
  await expect(explore.locator(".nav-txt")).toBeVisible();
});
