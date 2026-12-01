import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const header = JSON.parse(readFileSync(join(process.cwd(), "src/config/header.json"), "utf8"));

test("search inherits the active pack, supports keyboard filtering and reflows without CSP errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto("/search/");
  await expect(page.locator("html")).toHaveAttribute("data-theme-pack", header.ecosystemTheme || "portaless-nocturno");
  await expect(page.locator("#search-results li").first()).toBeVisible();
  const term = await page.locator(".search-result-title a").first().textContent();
  await page.locator("#search-input").fill(term!.split(" ")[0]);
  await page.locator("#search-input").press("Enter");
  await expect(page.locator("#search-status")).toContainText("resultado");
  await expect(page.locator(".search-highlight").first()).toBeVisible();
  for (const width of [1280, 375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.locator("#search-input").fill("zzzz-no-matches-12345");
  await expect(page.locator("#search-status")).toContainText("Sin resultados");
  expect(await page.locator("script:not([src]), style, [onclick], [oninput]").count()).toBe(0);
  expect(errors).toEqual([]);
});

test("static admin offers the four Fine-Grained PAT steps without probing missing node APIs", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  // Serve actual build artifacts at these two URLs, as GitHub Pages does.
  await page.route("**/admin/", (route) => route.fulfill({ contentType: "text/html", body: readFileSync(join(process.cwd(), "dist/admin/index.html")) }));
  await page.route("**/admin/api/me", (route) => route.fulfill({ contentType: "application/json", body: readFileSync(join(process.cwd(), "dist/admin/api/me")) }));
  await page.goto("/admin/");
  const guide = page.locator("#github-direct-guide");
  await expect(guide).toBeVisible();
  await expect(guide.locator("ol > li")).toHaveCount(4);
  await expect(guide).toContainText("Only select repositories");
  await expect(guide).toContainText("Contents: Read and write");
  await expect(guide).toContainText("nunca se sube al repositorio");
  const link = guide.locator('a[href="https://github.com/settings/personal-access-tokens/new"]');
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await page.setViewportSize({ width: 320, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
