import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { login } from "./helpers";

const dist = (rel: string) => readFileSync(join(process.cwd(), "dist", rel));

test.describe("Editorial Desk v0.6.0 Block B", () => {
  test("GitHub Direct empty state shows exact micro-copy, identity-only NodeDetails, em-dash Sin datos, and working CTAs", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const text = msg.text();
      if (text.includes("status of 500")) return;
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

    await page.route("**/admin/", (route) =>
      route.fulfill({ contentType: "text/html", body: dist("admin/index.html") })
    );
    await page.route("**/admin/publications", (route) =>
      route.fulfill({ contentType: "text/html", body: dist("admin/publications/index.html") })
    );
    await page.route("**/admin/editor**", (route) =>
      route.fulfill({ contentType: "text/html", body: dist("admin/editor/index.html") })
    );
    await page.route("**/admin/api/me", (route) =>
      route.fulfill({ contentType: "application/json", body: dist("admin/api/me") })
    );
    await page.route("https://api.github.com/repos/demo/demo.github.io", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          full_name: "demo/demo.github.io",
          default_branch: "main",
          permissions: { pull: true, push: true, admin: true },
        }),
      })
    );
    await page.route("https://api.github.com/repos/demo/demo.github.io/branches/*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ name: "main" }),
      })
    );
    // Return 500 on directory listings to verify null -> "—" ("Sin datos") fallback and empty state
    await page.route("https://api.github.com/repos/demo/demo.github.io/contents/**", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Unavailable" }) })
    );

    await page.goto("/admin/");
    await page.locator('[data-ag-tab="github"]').click();
    await page.locator("[data-ag-gh-repo-input]").fill("demo/demo.github.io");
    await page.locator("[data-ag-gh-token-input]").fill("ghp_desk_test_write");
    await page.locator("[data-ag-gh-submit]").click();

    const desk = page.locator("[data-desk-root]");
    await expect(desk).toHaveAttribute("data-desk-state", "empty", { timeout: 10_000 });

    // Exact empty micro-copy
    await expect(page.locator("[data-desk-empty]")).toBeVisible();
    await expect(page.locator("[data-desk-empty]")).toContainText("Aquí empieza tu archivo.");

    // Unavailable counts render "—" with aria-label="Sin datos" (never fake 0)
    const pubMetric = page.locator("[data-pulse-publications]");
    await expect(pubMetric).toHaveText("—");
    await expect(pubMetric).toHaveAttribute("aria-label", "Sin datos");

    // <details class="ad-node"> in GitHub mode shows Identity only, no server-only risk/permission block
    const nodeDetails = page.locator("details.ad-node");
    await expect(nodeDetails).not.toHaveAttribute("open", "");
    await nodeDetails.locator("summary").click();
    await expect(page.locator("#ai-apw-checklist")).toBeVisible();
    await expect(page.locator("#ai-risk-summary")).toBeHidden();
    await expect(page.locator("#ai-apw-verify-btn")).toBeHidden();

    // Primary CTAs have expected hrefs and navigate cleanly
    await expect(page.locator("[data-desk-cta-new]")).toHaveAttribute("href", "/admin/publications");
    await expect(page.locator("[data-desk-cta-home]")).toHaveAttribute("href", "/admin/editor?slug=home");

    await page.locator("[data-desk-cta-home]").click();
    await expect(page).toHaveURL(/\/admin\/editor\?slug=home/);

    const violations = await page.evaluate(
      () => (window as unknown as { __cspViolations?: string[] }).__cspViolations || []
    );
    expect(violations).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("Node mode remains operable and TrustSeal stays neutral when /admin/api/apw-verification-status fails", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.route("**/admin/api/apw-verification-status", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "fail" }) })
    );

    await login(page);
    await page.goto("/admin/");

    const desk = page.locator("[data-desk-root]");
    await expect(desk).toHaveAttribute("data-desk-state", /ready|empty/, { timeout: 10_000 });

    const seal = page.locator(".ad-sidebar [data-ad-trust-seal]");
    await expect(seal).toHaveAttribute("data-trust-state", "unanchored");

    await page.locator("[data-desk-cta-new]").click();
    await expect(page).toHaveURL(/\/admin\/publications/);

    expect(errors).toEqual([]);
  });
});
