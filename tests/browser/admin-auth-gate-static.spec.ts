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

test("static /admin/ and /admin/publications stay locked without session, enforce permissions.push === true, and share connected GitHub state", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (text.includes("status of 401") && ghResponseMode === "401") return;
    if (text.includes("status of 404") && ghBranchMode === "missing") return;
    errors.push(text);
  });

  await page.route("**/admin/", (route) =>
    route.fulfill({ contentType: "text/html", body: dist("admin/index.html") })
  );
  await page.route("**/admin/publications", (route) =>
    route.fulfill({ contentType: "text/html", body: dist("admin/publications/index.html") })
  );
  await page.route("**/admin/api/me", (route) =>
    route.fulfill({ contentType: "application/json", body: dist("admin/api/me") })
  );

  let ghResponseMode: "401" | "readonly" | "write" = "401";
  let ghBranchMode: "missing" | "exists" = "exists";
  await page.route("https://api.github.com/repos/geroiloyola/geroiloyola.github.io", (route) => {
    if (ghResponseMode === "401") {
      return route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ message: "Bad credentials" }) });
    }
    if (ghResponseMode === "readonly") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          full_name: "geroiloyola/geroiloyola.github.io",
          default_branch: "main",
          permissions: { pull: true, push: false, admin: false },
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        full_name: "geroiloyola/geroiloyola.github.io",
        default_branch: "main",
        permissions: { pull: true, push: true, admin: true },
      }),
    });
  });
  await page.route("https://api.github.com/repos/geroiloyola/geroiloyola.github.io/branches/*", (route) => {
    const url = route.request().url();
    if (url.endsWith("/branches/main")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ name: "main" }),
      });
    }
    return route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ message: "Branch not found" }),
    });
  });
  await page.route("https://api.github.com/repos/geroiloyola/geroiloyola.github.io/contents/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) })
  );

  // 1. Clean visit to /admin/ (no cookies, no PAT): dashboard, "Cerrar sesión", and GitHub session bar MUST NOT be visible.
  await page.goto("/admin/");
  await expect(page.locator("[data-ag-gate-panel]")).toBeVisible();
  await expect(page.locator("[data-ag-workspace]")).toBeHidden();
  await expect(page.locator("[data-admin-logout]")).toBeHidden();
  await expect(page.locator("[data-ag-session-bar]")).toBeHidden();
  await expect(page.locator("[data-ag-disconnect-btn]")).toBeHidden();

  // 3 access modes present
  await expect(page.locator('[data-ag-tab="github"]')).toBeVisible();
  await expect(page.locator('[data-ag-tab="cloudflare"]')).toBeVisible();
  await expect(page.locator('[data-ag-tab="node"]')).toBeVisible();

  // Cloudflare & Private Node reject static deployment cleanly
  await page.locator('[data-ag-tab="cloudflare"]').click();
  await page.locator('[data-ag-probe="cloudflare"]').click();
  await expect(page.locator("[data-ag-error]")).toBeVisible();
  await expect(page.locator("[data-ag-workspace]")).toBeHidden();

  await page.locator('[data-ag-tab="node"]').click();
  await page.locator('[data-ag-probe="node"]').click();
  await expect(page.locator("[data-ag-error]")).toBeVisible();
  await expect(page.locator("[data-ag-workspace]")).toBeHidden();

  // Back to GitHub tab: 401 token -> rejected, stays locked
  await page.locator('[data-ag-tab="github"]').click();
  await page.locator("[data-ag-gh-repo-input]").fill("geroiloyola/geroiloyola.github.io");
  await page.locator("[data-ag-gh-token-input]").fill("ghp_invalid_401");
  await page.locator("[data-ag-gh-submit]").click();
  await expect(page.locator("[data-ag-error]")).toContainText("401");
  await expect(page.locator("[data-ag-workspace]")).toBeHidden();
  await expect(page.locator("[data-ag-disconnect-btn]")).toBeHidden();

  // Read-only token (permissions.push: false) -> rejected, stays locked
  ghResponseMode = "readonly";
  await page.locator("[data-ag-gh-token-input]").fill("ghp_readonly");
  await page.locator("[data-ag-gh-submit]").click();
  await expect(page.locator("[data-ag-error]")).toContainText("permissions.push");
  await expect(page.locator("[data-ag-workspace]")).toBeHidden();

  // Valid write PAT + nonexistent branch "geroiloyola" -> fail-closed 404, suggests "main", does NOT persist session
  ghResponseMode = "write";
  ghBranchMode = "missing";
  await page.locator("[data-ag-gh-branch-input]").fill("geroiloyola");
  await page.locator("[data-ag-gh-token-input]").fill("ghp_valid_write");
  await page.locator("[data-ag-gh-submit]").click();
  await expect(page.locator("[data-ag-error]")).toContainText("geroiloyola");
  await expect(page.locator("[data-ag-error]")).toContainText("main");
  await expect(page.locator("[data-ag-workspace]")).toBeHidden();
  await expect(page.locator("[data-ag-session-bar]")).toBeHidden();
  const persistedOnMissingBranch = await page.evaluate(() =>
    sessionStorage.getItem("portaless.github_direct")
  );
  expect(persistedOnMissingBranch).toBeNull();

  // Valid write token + existing branch "main" -> unlocks dashboard, hides "Cerrar sesión", shows GitHub badge + "Desconectar token"
  ghBranchMode = "exists";
  await page.locator("[data-ag-gh-branch-input]").fill("main");
  await page.locator("[data-ag-gh-token-input]").fill("ghp_valid_write");
  await page.locator("[data-ag-gh-submit]").click();
  await expect(page.locator("[data-ag-workspace]")).toBeVisible();
  await expect(page.locator("[data-ag-gate-panel]")).toBeHidden();
  await expect(page.locator("[data-admin-logout]")).toBeHidden();
  await expect(page.locator("[data-ag-session-bar]")).toContainText(
    "Conectado vía GitHub (geroiloyola/geroiloyola.github.io)"
  );
  await expect(page.locator("[data-ag-disconnect-btn]")).toBeVisible();

  // Clean GitHub Direct Editorial Desk: desk root visible, sidebar node-only tools collapsed in details
  await expect(page.locator("[data-desk-root]")).toBeVisible();
  await expect(page.locator(".ad-sidebar [data-ad-node-only-group]")).toBeVisible();
  await expect(page.locator(".ad-sidebar [data-ad-node-only-group]")).not.toHaveAttribute("open", "");
  await expect(page.locator("#ai-risk-summary")).toBeHidden();

  // /admin/wizard/step-1-intent with active GitHub Direct session shows "Sesión ya vinculada"
  await page.route("**/admin/wizard/step-1-intent", (route) =>
    route.fulfill({ contentType: "text/html", body: dist("admin/wizard/step-1-intent/index.html") })
  );
  await page.goto("/admin/wizard/step-1-intent");
  await expect(page.locator("[data-wiz-linked-banner]")).toBeVisible();
  await expect(page.locator("[data-wiz-linked-banner]")).toContainText("Sesión ya vinculada");
  await expect(page.locator("[data-wiz-linked-banner]")).toContainText(
    "GitHub Pages · geroiloyola/geroiloyola.github.io (rama main)"
  );
  await expect(page.locator('[data-wiz-linked-banner] a[href="/admin/"]')).toBeVisible();

  // Shared connected state on /admin/publications
  await page.goto("/admin/publications");
  await expect(page.locator("[data-ag-workspace]")).toBeVisible();
  await expect(page.locator("[data-ag-session-bar]")).toContainText(
    "Conectado vía GitHub (geroiloyola/geroiloyola.github.io)"
  );

  // Disconnecting token immediately re-locks /admin/publications and hides session bar
  await page.locator("[data-ag-disconnect-btn]").click();
  await expect(page.locator("[data-ag-workspace]")).toBeHidden();
  await expect(page.locator("[data-ag-session-bar]")).toBeHidden();
  await expect(page.locator("[data-ag-disconnect-btn]")).toBeHidden();
  await expect(page.locator("[data-ag-gate-panel]")).toBeVisible();

  // CSP A-07 & zero console/page errors
  expect(await page.locator("script:not([src]), [onclick], [oninput]").count()).toBe(0);
  expect(errors).toEqual([]);
});

test("static /admin/editor is locked in incognito without session and emits zero console errors", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  await page.route("**/admin/editor", (route) =>
    route.fulfill({ contentType: "text/html", body: dist("admin/editor/index.html") })
  );
  await page.route("**/admin/api/me", (route) =>
    route.fulfill({ contentType: "application/json", body: dist("admin/api/me") })
  );

  await page.goto("/admin/editor");
  await expect(page.locator("[data-ag-gate-panel]")).toBeVisible();
  await expect(page.locator("[data-ag-workspace]")).toBeHidden();
  await expect(page.locator("[data-ag-session-bar]")).toBeHidden();
  await expect(page.locator("[data-ag-disconnect-btn]")).toBeHidden();
  expect(await page.locator("script:not([src]), [onclick], [oninput]").count()).toBe(0);
  expect(errors).toEqual([]);
});

test("static /admin/wizard/step-2-infrastructure supports GitHub Pages selection and PAT write verification without errors", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  await page.route("**/admin/wizard/step-2-infrastructure", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: dist("admin/wizard/step-2-infrastructure/index.html"),
    })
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

  await page.goto("/admin/wizard/step-2-infrastructure");
  await expect(page.locator("[data-wiz-linked-banner]")).toBeHidden();
  await expect(page.locator("#wiz-gh-select-btn")).toBeVisible();
  await page.locator("#wiz-gh-select-btn").click();
  await expect(page.locator("#wiz-gh-static-panel")).toBeVisible();

  await page.locator("#wiz-gh-repo").fill("geroiloyola/geroiloyola.github.io");
  await page.locator("#wiz-gh-token").fill("ghp_wizard_valid");
  await page.locator("#wiz-gh-connect-btn").click();

  await expect(page.locator("#gh-status")).toContainText("Conectado vía GitHub (geroiloyola/geroiloyola.github.io)");
  await expect(page.locator("#wiz-gh-disconnect-btn")).toBeVisible();
  await expect(page.locator("#wiz-gh-static-next")).toBeVisible();
  expect(errors).toEqual([]);
});
