import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dist = (rel: string) => readFileSync(join(process.cwd(), "dist", rel));

test("static /admin/appearance/ loads skins, updates live preview via CSSStyleSheet (0 [style]), and commits site-skin.json via GitHub Direct", async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const cspViolations: string[] = [];
  const pageErrors: string[] = [];

  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    if (/Content Security Policy/i.test(msg.text())) cspViolations.push(msg.text());
    consoleErrors.push(msg.text());
  });

  await page.route("**/admin/appearance", (route) =>
    route.fulfill({ contentType: "text/html", body: dist("admin/appearance/index.html") })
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

  let committedSkinPayload: Record<string, unknown> | null = null;
  await page.route("https://api.github.com/repos/geroiloyola/geroiloyola.github.io/contents/**", async (route) => {
    const req = route.request();
    const url = req.url();
    if (req.method() === "GET") {
      if (url.includes("src/config/site-skin.json")) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            sha: "sha_skin_v1",
            content: Buffer.from(JSON.stringify({ skin: "base", tokens: {} }), "utf8").toString("base64"),
          }),
        });
      }
      if (url.includes("src/config/header.json")) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            sha: "sha_header_v1",
            content: Buffer.from(JSON.stringify({ siteTitle: "Test Site" }), "utf8").toString("base64"),
          }),
        });
      }
      return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
    }

    if (req.method() === "PUT" && url.includes("src/config/site-skin.json")) {
      const body = JSON.parse(req.postData() || "{}") as { content?: string };
      if (body.content) {
        committedSkinPayload = JSON.parse(Buffer.from(body.content, "base64").toString("utf8"));
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ content: { sha: "sha_skin_v2" }, commit: { sha: "commit_skin_1" } }),
      });
    }

    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });

  await page.goto("/admin/appearance");
  await page.locator('[data-ag-tab="github"]').click();
  await page.locator("[data-ag-gh-repo-input]").fill("geroiloyola/geroiloyola.github.io");
  await page.locator("[data-ag-gh-branch-input]").fill("main");
  await page.locator("[data-ag-gh-token-input]").fill("ghp_appearance_test");
  await page.locator("[data-ag-gh-submit]").click();

  await expect(page.locator("#ap-root")).toBeVisible();
  await expect(page.locator("#ap-skin")).toHaveValue("base");
  await expect(page.locator("[data-ap-live-preview]")).toBeVisible();

  // Switch skin to "lanzamiento" and customize accent color
  await page.selectOption("#ap-skin", "lanzamiento");
  await page.locator("#ap-accent").evaluate((el, value) => {
    const input = el as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, "#ff00aa");

  // Live preview reflects the new accent immediately via CSSStyleSheet (0 inline [style])
  const liveAccent = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--accent").trim().toLowerCase()
  );
  expect(liveAccent).toBe("#ff00aa");
  expect(await page.locator("[style]").count()).toBe(0);

  // Save commits src/config/site-skin.json via GitHub Direct
  await page.locator("#ap-form .ap-save-btn").click();
  await expect(page.locator("#ap-msg")).toHaveClass(/ap-ok/);
  await expect(page.locator("#ap-msg")).toContainText("src/config/site-skin.json");
  expect(committedSkinPayload).toEqual({
    skin: "lanzamiento",
    tokens: expect.objectContaining({ accent: "#ff00aa" }),
  });

  expect(cspViolations, cspViolations.join("\n")).toEqual([]);
  expect(pageErrors, pageErrors.join("\n")).toEqual([]);
  expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
});
