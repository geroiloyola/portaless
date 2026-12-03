// v0.7.5 e2e: 3-Layer Progressive Disclosure "Caja Negra de Trazabilidad"
// on public /blog/welcome/ (real Astro static output, 100% CSP A-07, zero [style],
// live Web Crypto checksum K verification, strict SVRI honesty, responsive 390x844 & 360x740).
import { test, expect } from "@playwright/test";

test("public LineagePill: 3-layer progressive disclosure, live Web Crypto APWC check, strict SVRI honesty, CSP A-07 & mobile responsive", async ({ page }) => {
  const consoleErrors: string[] = [];
  const cspViolations: string[] = [];
  const pageErrors: string[] = [];

  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    if (/Content Security Policy/i.test(msg.text())) cspViolations.push(msg.text());
    if (/Failed to load resource.*404/i.test(msg.text()) && /favicon|\.png|\.ico|\.woff/i.test(msg.text())) return;
    consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  const res = await page.goto("/blog/welcome/");
  expect(res?.status()).toBe(200);

  // Machine-readable <head> meta tags
  await expect(page.locator('meta[name="apwc:code"]')).toHaveAttribute("content", "AW1116J6es12GHPBENGDg");
  await expect(page.locator('meta[name="apwc:subject-did"]')).toHaveAttribute(
    "content",
    "did:apw:portaless.local:publications:welcome:v1"
  );
  await expect(page.locator('meta[name="apwc:content-hash"]')).toHaveAttribute(
    "content",
    /^sha256:[0-9a-f]{64}$/
  );

  // Layer 1: discrete date + v1, NO SVRI dot or shield (strict honesty)
  const toggleBtn = page.locator("[data-lineage-toggle]");
  await expect(toggleBtn).toBeVisible();
  await expect(toggleBtn).toContainText("v1");
  await expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".lp-svri-dot")).toHaveCount(0);
  await expect(page.locator("[data-lineage-svri-badge]")).toHaveCount(0);
  await expect(page.locator("[data-lineage-integrity-alert]").first()).toBeHidden();

  // Layer 2: click date -> expands human-readable line + modal button
  const panel = page.locator("[data-lineage-panel]");
  await expect(panel).toBeHidden();
  await toggleBtn.click();
  await expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
  await expect(panel).toBeVisible();
  await expect(page.locator("[data-lineage-human-line]")).toContainText("@portaless");
  await expect(page.locator("[data-lineage-human-line]")).toContainText("Manual");
  await expect(page.locator("[data-lineage-human-line]")).toContainText("GitHub Pages");

  // Layer 3: click "View lineage & APWC code" -> opens native <dialog>
  const openModalBtn = page.locator("[data-lineage-open-modal]");
  await expect(openModalBtn).toBeVisible();
  await openModalBtn.click();

  const dialog = page.locator("[data-lineage-modal]");
  await expect(dialog).toBeVisible();

  // Tab 1: Readable summary
  const tabs = dialog.locator('[role="tab"]');
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(dialog).toContainText("GitHub Pages");
  await expect(dialog).toContainText("GitHub Direct");

  // Switch to Tab 2: Forensics & Agents
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(dialog.locator("[data-lineage-apwc-code]")).toHaveText("AW1116J6es12GHPBENGDg");
  await expect(dialog.locator('a[href$="/.well-known/portaless-agent-policy.json"]')).toBeVisible();

  // Live Web Crypto checksum K verification
  const verifyBtn = dialog.locator("[data-lineage-verify]");
  await verifyBtn.click();
  const verifyStatus = dialog.locator("[data-lineage-verify-status]");
  await expect(verifyStatus).toHaveAttribute("data-state", "valid");
  await expect(verifyStatus).toContainText(/Checksum K (valid|válido)/i);

  // Close with Escape
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Zero inline [style] attributes inside LineagePill
  const inlineStylesCount = await page.locator("[data-lineage-root] [style]").count();
  expect(inlineStylesCount).toBe(0);

  // Mobile responsive checks (390x844 and 360x740): zero horizontal overflow
  for (const vp of [
    { width: 390, height: 844 },
    { width: 360, height: 740 },
  ]) {
    await page.setViewportSize(vp);
    const overflowClosed = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflowClosed, `overflow closed at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(0);

    await openModalBtn.click();
    await expect(dialog).toBeVisible();
    const overflowOpen = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflowOpen, `overflow open modal at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }

  expect(cspViolations, cspViolations.join("\n")).toEqual([]);
  expect(pageErrors, pageErrors.join("\n")).toEqual([]);
  expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
});
