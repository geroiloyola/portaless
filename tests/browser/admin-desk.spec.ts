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

  test("v0.7.11 Executive Desk: APWC search (ES/EN, gemini, github pages, AW code, chips), cards without 404s, and struck-through dismissible onboarding", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      errors.push(msg.text());
    });
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (e) => {
        const w = window as unknown as { __cspViolations?: string[] };
        (w.__cspViolations = w.__cspViolations || []).push(`${e.violatedDirective}: ${e.blockedURI}`);
      });
    });

    const awCode = "AW1111111112GHPBESGD1";
    const POSTS: Record<string, string> = {
      "guia-gemini.md": [
        "---",
        "title: Guía práctica con Gemini",
        "pubDate: 2026-11-20",
        "draft: false",
        "lang: es",
        "flairs: [APW, Open Source]",
        "apwc:",
        `  code: ${awCode}`,
        "  subjectDid: did:apw:web:demo.dev:publications:guia-gemini:v2",
        "  version: 2",
        "provenance:",
        "  type: revisada",
        "  agents:",
        "    - provider: Gemini",
        "      model: 4 Neon Medium",
        "      tool: antigravity",
        "---",
        "",
        "Contenido",
      ].join("\n"),
      "nota-auto.md": [
        "---",
        "title: Nota automatizada",
        "pubDate: 2026-11-18",
        "draft: false",
        "lang: en",
        "flairs: [MCP]",
        "apwc:",
        "  code: AW1111111111CFPBENMC1",
        "  subjectDid: did:apw:web:demo.dev:publications:nota-auto:v1",
        "  version: 1",
        "provenance:",
        "  type: auto",
        "  agentName: Claude Sonnet",
        "  agentRuntime: urn:apw:agent:anthropic:mcp:claude-sonnet:high",
        "---",
        "",
        "Body",
      ].join("\n"),
      "borrador-x.md": "---\ntitle: Borrador X\ndraft: true\nlang: es\n---\n\nBorrador\n",
    };

    const PAGES: Record<string, string> = {
      "home.json": JSON.stringify({
        slug: "home",
        title: "Portada principal",
        lang: "es",
        flairs: ["inicio"],
        provenance: { type: "manual" },
      }),
    };

    const REPO = "https://api.github.com/repos/demo/demo.github.io";
    await page.route(/\/admin\/$/, (route) =>
      route.fulfill({ contentType: "text/html", body: dist("admin/index.html") })
    );
    await page.route("**/admin/api/me", (route) =>
      route.fulfill({ contentType: "application/json", body: dist("admin/api/me") })
    );
    await page.route(REPO, (route) =>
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
    await page.route(`${REPO}/branches/*`, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ name: "main" }) })
    );
    await page.route(new RegExp(`${REPO.replace(/\//g, "\\/")}/contents/.*`), (route) => {
      const url = new URL(route.request().url());
      const path = decodeURIComponent(url.pathname.replace(/^\/repos\/demo\/demo\.github\.io\/contents\//, ""));
      if (/^site-profiles\/[^/]+\/posts$/.test(path)) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(
            Object.keys(POSTS).map((name) => ({ type: "file", name, path: `${path}/${name}`, sha: `sha-${name}` }))
          ),
        });
      }
      if (/^site-profiles\/[^/]+\/pages$/.test(path)) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(
            Object.keys(PAGES).map((name) => ({ type: "file", name, path: `${path}/${name}`, sha: `sha-${name}` }))
          ),
        });
      }
      const name = path.split("/").pop() || "";
      const bodyText = POSTS[name] ?? PAGES[name];
      if (bodyText) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            sha: `sha-${name}`,
            encoding: "base64",
            content: Buffer.from(bodyText, "utf8").toString("base64"),
          }),
        });
      }
      return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
    });

    await page.goto("/admin/");
    await page.locator('[data-ag-tab="github"]').click();
    await page.locator("[data-ag-gh-repo-input]").fill("demo/demo.github.io");
    await page.locator("[data-ag-gh-token-input]").fill("ghp_desk_exec_test");
    await page.locator("[data-ag-gh-submit]").click();

    await expect(page.locator("[data-desk-root]")).toHaveAttribute("data-desk-state", "ready", { timeout: 10_000 });

    // Executive cards: totals, authorship/agents, session & static community notice (zero 404s)
    await expect(page.locator("[data-exec-published]")).toHaveText("2");
    await expect(page.locator("[data-exec-pages]")).toHaveText("1");
    await expect(page.locator("[data-exec-drafts]")).toHaveText("1");
    await expect(page.locator("[data-exec-review]")).toHaveText("1");
    await expect(page.locator("[data-exec-human]")).toHaveText("2");
    await expect(page.locator("[data-exec-auto]")).toHaveText("1");
    await expect(page.locator("[data-exec-agents]")).toContainText("Gemini 4 Neon Medium · 1");
    await expect(page.locator("[data-exec-session]")).toContainText("demo/demo.github.io (main)");
    await expect(page.locator("[data-exec-community-static]")).toBeVisible();
    await expect(page.locator("[data-exec-community-static]")).toHaveText(
      "Live metrics available in Node mode"
    );

    // Smart search placeholder in EN (default), then ES
    const searchInput = page.locator("[data-desk-search-input]");
    await expect(searchInput).toHaveAttribute(
      "placeholder",
      "Search your publications or pages by title, DID, agents or APWC"
    );

    // Search by "gemini"
    await searchInput.fill("gemini");
    await expect(page.locator("[data-desk-search-list] .ad-exec-result")).toHaveCount(1);
    await expect(page.locator("[data-desk-search-list]")).toContainText("Guía práctica con Gemini");

    // Search by "github pages"
    await searchInput.fill("github pages");
    await expect(page.locator("[data-desk-search-list] .ad-exec-result")).toHaveCount(1);
    await expect(page.locator("[data-desk-search-list]")).toContainText("Guía práctica con Gemini");

    // Search by exact APWC code
    await searchInput.fill(awCode);
    await expect(page.locator("[data-desk-search-list] .ad-exec-result")).toHaveCount(1);

    // Combine filter chips: Tipo=Publicación + Autoría=Auto + Idioma=EN
    await page.locator("[data-desk-search-clear]").click();
    await page.locator('[data-filter-group="type"][data-filter-value="publication"]').click();
    await page.locator('[data-filter-group="authorship"][data-filter-value="auto"]').click();
    await page.locator('[data-filter-group="lang"][data-filter-value="en"]').click();
    await expect(page.locator("[data-desk-search-list] .ad-exec-result")).toHaveCount(1);
    await expect(page.locator("[data-desk-search-list]")).toContainText("Nota automatizada");
    await page.locator("[data-desk-search-clear]").click();

    // Switch language to ES and verify search placeholder + static notice update live
    await page.locator("[data-portaless-admin-lang]").selectOption("es");
    await expect(searchInput).toHaveAttribute(
      "placeholder",
      "Buscar tus publicaciones o páginas por título, DID, agentes o código APWC"
    );
    await expect(page.locator("[data-exec-community-static]")).toHaveText("Métricas en vivo disponibles en Modo Nodo");

    // Smart onboarding: >=1 published -> completed & struck-through at footer, dismissible persistently
    const onboarding = page.locator("[data-desk-onboarding]");
    await expect(onboarding).toBeVisible();
    await expect(onboarding).toHaveAttribute("data-completed", "true");
    const stepDecoration = await onboarding
      .locator('[data-desk-step="1"]')
      .evaluate((el) => getComputedStyle(el).textDecorationLine);
    expect(stepDecoration).toContain("line-through");

    await page.locator("[data-desk-onboarding-hide]").click();
    await expect(onboarding).toBeHidden();
    await expect(page.locator("[data-desk-onboarding-restore]")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("portaless.admin.onboardingDismissed"))).toBe("1");

    await page.reload();
    await expect(page.locator("[data-desk-root]")).toHaveAttribute("data-desk-state", "ready", { timeout: 10_000 });
    await expect(page.locator("[data-desk-onboarding]")).toBeHidden();
    await expect(page.locator("[data-desk-onboarding-restore]")).toBeVisible();

    // Mobile responsive check at 390x844 and 360x740: zero [style], zero CSP violations, zero horizontal overflow
    for (const vp of [
      { width: 390, height: 844 },
      { width: 360, height: 740 },
    ]) {
      await page.setViewportSize(vp);
      expect(await page.locator("[style]").count()).toBe(0);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    }

    const violations = await page.evaluate(
      () => (window as unknown as { __cspViolations?: string[] }).__cspViolations || []
    );
    expect(violations).toEqual([]);
    expect(errors).toEqual([]);
  });
});
