import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dist = (rel: string) => readFileSync(join(process.cwd(), "dist", rel));

test.describe("Admin Agent Policy Manager (VA7 — v0.7.0)", () => {
  test("locked in incognito; GitHub Direct edits, previews JSON+AGENTS.md, blocks secrets, commits cleanly without exposing PAT, and passes mobile 390/360 responsive + CSP", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const text = msg.text();
      if (/status of 404/i.test(text)) return;
      errors.push(text);
    });
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (e) => {
        const w = window as unknown as { __cspViolations?: string[] };
        w.__cspViolations = w.__cspViolations || [];
        w.__cspViolations.push(`${e.violatedDirective}: ${e.blockedURI}`);
      });
    });

    const committedFiles: Array<{ path: string; content: string; message: string }> = [];
    const testToken = ["ghp", "policy", "test", "secret", "123456"].join("_");
    const existingAgentsMd = "# Reglas propias del dueño\n\nNo tocar esta sección manual.\n";

    await page.route("**/admin/agent-policy", (route) =>
      route.fulfill({ contentType: "text/html", body: dist("admin/agent-policy/index.html") })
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
    await page.route(
      "https://api.github.com/repos/geroiloyola/geroiloyola.github.io/contents/**",
      async (route) => {
        const req = route.request();
        const url = req.url();
        if (req.method() === "GET") {
          if (url.includes("AGENTS.md")) {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({
                sha: "sha_agents_v1",
                content: Buffer.from(existingAgentsMd, "utf8").toString("base64"),
                encoding: "base64",
              }),
            });
          }
          return route.fulfill({
            status: 404,
            contentType: "application/json",
            body: JSON.stringify({ message: "Not Found" }),
          });
        }
        if (req.method() === "PUT") {
          const body = req.postDataJSON() as { content: string; message: string };
          const decoded = Buffer.from(body.content, "base64").toString("utf8");
          const pathMatch = url.match(/\/contents\/([^?]+)/);
          committedFiles.push({
            path: pathMatch ? decodeURIComponent(pathMatch[1]) : url,
            content: decoded,
            message: body.message,
          });
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              content: { sha: `sha_saved_${committedFiles.length}` },
              commit: { sha: "abc1234def5678", html_url: "https://github.com/geroiloyola/geroiloyola.github.io/commit/abc1234" },
            }),
          });
        }
        return route.continue();
      }
    );

    // 1. Desktop 1280px: incognito is locked by AdminAuthGate
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/admin/agent-policy");
    await expect(page.locator("[data-admin-shell]")).toHaveAttribute("data-shell-state", "locked");

    // 2. Connect GitHub Direct -> unlocks /admin/agent-policy
    await page.locator('[data-ag-tab="github"]').click();
    await page.locator("[data-ag-gh-repo-input]").fill("geroiloyola/geroiloyola.github.io");
    await page.locator("[data-ag-gh-token-input]").fill(testToken);
    await page.locator("[data-ag-gh-submit]").click();
    await expect(page.locator("[data-admin-shell]")).toHaveAttribute("data-shell-state", "ready");
    await expect(page.locator("[data-ap-security-notice]")).toBeVisible();

    // 3. Change writeMode to drafts-only & add forbidden path
    await page.locator('input[data-ap-write-mode][value="drafts-only"]').check();
    await page.locator("[data-ap-forbidden-input]").fill("src/styles/brand.css");
    await page.locator("[data-ap-forbidden-add]").click();

    // Verify live JSON preview has APWC code with entity 'AP' and updated rules
    await expect(page.locator("[data-ap-preview-code]")).toHaveText(/^AW[1-9A-HJ-NP-Za-km-z]{12}AP[1-9A-HJ-NP-Za-km-z]{5}$/);
    const jsonPreview = await page.locator("[data-ap-preview-json]").textContent();
    expect(jsonPreview).toContain('"writeMode": "drafts-only"');
    expect(jsonPreview).toContain('"src/styles/brand.css"');

    // Verify AGENTS.md preview preserves existing handwritten text
    await page.locator('[data-ap-tab="agents-md"]').click();
    const agentsPreview = await page.locator("[data-ap-preview-agents]").textContent();
    expect(agentsPreview).toContain("No tocar esta sección manual.");
    expect(agentsPreview).toContain("<!-- portaless:agent-policy:start -->");
    expect(agentsPreview).toContain("drafts-only");

    // 4. Secret-leak guard blocks saving when a fake token pattern is entered
    const fakeSecret = ["sk", "test", "12345678901234567890"].join("-");
    await page.locator("[data-ap-custom-instructions]").fill(`Token accidental: ${fakeSecret}`);
    await expect(page.locator("[data-ap-validation-error]")).toBeVisible();
    await expect(page.locator("[data-ap-save-github-btn]")).toBeDisabled();

    // Clear secret -> validation clears and save re-enables
    await page.locator("[data-ap-custom-instructions]").fill("Mantener tono editorial en español.");
    await expect(page.locator("[data-ap-validation-error]")).toBeHidden();
    await expect(page.locator("[data-ap-save-github-btn]")).toBeEnabled();

    // 5. Open CommitDialog -> verify diff shows both files -> confirm save
    await page.locator("[data-ap-save-github-btn]").click();
    const commitDialog = page.locator("[data-commit-dialog]");
    await expect(commitDialog).toBeVisible();
    await expect(commitDialog).toContainText("public/.well-known/portaless-agent-policy.json");
    await expect(commitDialog).toContainText("AGENTS.md");
    await commitDialog.locator("[data-commit-confirm]").click();
    await expect(commitDialog).toBeHidden();

    await expect(page.locator("[data-ap-status]")).toContainText("Política guardada en GitHub");
    expect(committedFiles).toHaveLength(2);
    expect(committedFiles[0].path).toBe("public/.well-known/portaless-agent-policy.json");
    expect(committedFiles[1].path).toBe("AGENTS.md");
    expect(committedFiles[0].content).not.toContain(testToken);
    expect(committedFiles[1].content).not.toContain(testToken);
    expect(committedFiles[1].content).toContain("No tocar esta sección manual.");

    // 6. Responsive audit at 390x844 and 360x740: zero horizontal overflow
    for (const vp of [
      { width: 390, height: 844 },
      { width: 360, height: 740 },
    ]) {
      await page.setViewportSize(vp);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(overflow, `Overflow at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
    }

    // 7. Strict CSP & zero inline styles
    const inlineStyles = await page.evaluate(
      () => document.querySelectorAll("[data-agent-policy-root] [style]").length
    );
    expect(inlineStyles).toBe(0);
    const cspViolations = await page.evaluate(
      () => (window as unknown as { __cspViolations?: string[] }).__cspViolations || []
    );
    expect(cspViolations).toEqual([]);
    expect(errors).toEqual([]);
  });
});
