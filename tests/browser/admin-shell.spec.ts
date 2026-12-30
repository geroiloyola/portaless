import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { login } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!window.localStorage.getItem("portaless_admin_mode")) {
      window.localStorage.setItem("portaless_admin_mode", "pro");
    }
  });
});

const dist = (rel: string) => readFileSync(join(process.cwd(), "dist", rel));

test.describe("AdminShell v0.6.0 Block A", () => {
  test("locked state hides sidebar/topbar; GitHub Direct unlocks shell, groups node-only tools, and persists rail/theme", async ({
    page,
  }) => {
    const errors: string[] = [];
    const cspViolations: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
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

    await page.setViewportSize({ width: 1280, height: 800 });

    await page.route("**/admin/", (route) =>
      route.fulfill({ contentType: "text/html", body: dist("admin/index.html") })
    );
    await page.route("**/admin/publications", (route) =>
      route.fulfill({ contentType: "text/html", body: dist("admin/publications/index.html") })
    );
    await page.route("**/admin/editorial**", (route) =>
      route.fulfill({ contentType: "text/html", body: dist("admin/editorial/index.html") })
    );
    await page.route("**/admin/api/me", (route) =>
      route.fulfill({ contentType: "application/json", body: dist("admin/api/me") })
    );
    await page.route("https://api.github.com/repos/geroiloyola/geroiloyola.github.io", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          full_name: "geroiloyola/geroiloyola.github.io",
          default_branch: "main",
          permissions: { pull: true, push: true, admin: true },
        }),
      })
    );
    await page.route("https://api.github.com/repos/geroiloyola/geroiloyola.github.io/branches/*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ name: "main" }),
      })
    );
    await page.route("https://api.github.com/repos/geroiloyola/geroiloyola.github.io/contents/**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) })
    );

    // 1. Locked state hides sidebar & topbar completely; public Header/Footer are NOT rendered (VA1)
    await page.goto("/admin/");
    await expect(page.locator("header.site-header")).toHaveCount(0);
    await expect(page.locator("footer.site-footer")).toHaveCount(0);
    await expect(page.locator("[data-admin-shell]")).toHaveAttribute("data-shell-state", "locked");
    await expect(page.locator(".ad-sidebar")).toBeHidden();
    await expect(page.locator(".ad-topbar")).toBeHidden();

    // 2. Connect GitHub Direct -> unlocks shell, updates ConnectionPill above TrustSeal in sidebar footer (VA3)
    await page.locator('[data-ag-tab="github"]').click();
    await page.locator("[data-ag-gh-repo-input]").fill("geroiloyola/geroiloyola.github.io");
    await page.locator("[data-ag-gh-token-input]").fill("ghp_shell_test_write");
    await page.locator("[data-ag-gh-submit]").click();

    await expect(page.locator("[data-admin-shell]")).toHaveAttribute("data-shell-state", "ready");
    await expect(page.locator(".ad-sidebar")).toBeVisible();
    await expect(page.locator(".ad-topbar")).toBeVisible();
    const connPill = page.locator(".ad-sidebar .ad-sidebar-footer [data-ad-connection-pill]");
    const trustSeal = page.locator(".ad-sidebar .ad-sidebar-footer [data-ad-trust-seal]");
    await expect(connPill).toContainText("GitHub · geroiloyola.github.io");
    await expect(trustSeal).toBeVisible();
    const connBox = await connPill.boundingBox();
    const sealBox = await trustSeal.boundingBox();
    expect(connBox).not.toBeNull();
    expect(sealBox).not.toBeNull();
    expect(connBox!.y).toBeLessThan(sealBox!.y);
    await expect(page.locator(".ad-sidebar .ad-sidebar-footer [data-ad-account]")).toBeVisible();
    await expect(page.locator(".ad-sidebar .ad-sidebar-footer [data-ad-theme-toggle]")).toBeVisible();
    await expect(page.locator(".ad-topbar [data-ad-connection-pill]")).toHaveCount(0);
    await expect(page.locator(".ad-sidebar [data-ad-node-only-group]")).toBeVisible();
    await expect(page.locator(".ad-sidebar [data-ad-node-only-group]")).not.toHaveAttribute("open", "");

    // VA4: Single search bar on /admin/ (ExecutiveSearch, no duplicate topbar search)
    await expect(page.locator("[data-desk-search-input]")).toBeVisible();
    await expect(page.locator(".ad-topbar [data-ad-cmd-trigger]")).toHaveCount(0);

    // VA5: "View site" link has target="_blank" and rel containing noopener
    const viewSite = page.locator("[data-ad-view-site]");
    await expect(viewSite).toContainText("View site");
    await expect(viewSite).toHaveAttribute("target", "_blank");
    const rel = await viewSite.getAttribute("rel");
    expect(rel).toContain("noopener");

    // VA2: Mobile hamburger button is strictly hidden on desktop (>=1024px)
    await expect(page.locator("[data-ad-mobile-menu-open]")).toBeHidden();

    // 3. Desktop rail toggle persists across reload and keeps icons centered with zero overflow
    await page.locator("[data-ad-nav-toggle]").click();
    await expect(page.locator("[data-admin-shell]")).toHaveAttribute("data-nav", "rail");
    const railOverflow = await page.locator(".ad-sidebar").evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(railOverflow).toBeLessThanOrEqual(1);
    await page.reload();
    await expect(page.locator("[data-admin-shell]")).toHaveAttribute("data-nav", "rail");

    // 4. Theme toggle in sidebar footer persists across reload
    const beforeTheme = await page.locator("[data-admin-shell]").getAttribute("data-theme");
    await page.locator(".ad-sidebar [data-ad-theme-toggle]").click();
    const afterTheme = await page.locator("[data-admin-shell]").getAttribute("data-theme");
    expect(afterTheme).not.toBe(beforeTheme);
    await page.reload();
    await expect(page.locator("[data-admin-shell]")).toHaveAttribute("data-theme", afterTheme!);

    // 5. Command palette Ctrl+K -> type "pub" -> Enter navigates to Publicaciones (/admin/editorial?view=published)
    await page.keyboard.press("Control+k");
    await expect(page.locator("[data-ad-cmd-dialog]")).toBeVisible();
    await page.locator("[data-ad-cmd-input]").fill("pub");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/admin\/(publications|editorial)/);

    const violations = await page.evaluate(
      () => (window as unknown as { __cspViolations?: string[] }).__cspViolations || []
    );
    cspViolations.push(...violations);
    expect(cspViolations).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("Node mode unlocks full nav and Mobile 390px drawer opens/closes cleanly even if rail was stored (VA2/VA3)", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      try {
        localStorage.setItem("portaless:admin:nav", "rail");
      } catch {}
    });
    await login(page);

    await expect(page.locator("header.site-header")).toHaveCount(0);
    await expect(page.locator("[data-admin-shell]")).toHaveAttribute("data-shell-state", "ready");
    await expect(page.locator(".ad-sidebar [data-ad-node-only-group]")).toBeHidden();

    // Zero horizontal overflow at 390px
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(0);

    // Touch target >= 44x44 on mobile menu button
    const menuBtn = page.locator("[data-ad-mobile-menu-open]");
    await expect(menuBtn).toBeVisible();
    const box = await menuBtn.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);

    // Open drawer, verify nav labels & footer controls are visible even when data-nav="rail" (VA2/VA3)
    await menuBtn.click();
    const drawer = page.locator("[data-ad-mobile-drawer]");
    await expect(drawer).toBeVisible();
    await expect(drawer.locator(".ad-nav-label").first()).toBeVisible();
    await expect(drawer.locator("[data-ad-connection-pill]")).toContainText("Nodo privado");
    await expect(drawer.locator("[data-ad-account]")).toBeVisible();
    await expect(drawer.locator("[data-ad-theme-toggle]")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(menuBtn).toBeFocused();

    expect(errors).toEqual([]);
  });
});
