import { test, expect, type Page } from "@playwright/test";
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

const FAKE_PAT = "github_pat_11TESTBLOCKD0000000000_FAKE_FOR_PLAYWRIGHT";
const REPO = "owner/demo-site";
const BRANCH = "main";
const PROFILE = "starter";

function toB64(text: string): string {
  return Buffer.from(text, "utf8").toString("base64");
}

function fromB64(b64: string): string {
  return Buffer.from(b64, "base64").toString("utf8");
}

const INITIAL_POST_MD = [
  "---",
  'title: "Nota inicial"',
  'description: "Resumen original"',
  "pubDate: 2026-12-01",
  "draft: true",
  'flairs: ["apw"]',
  "lang: es",
  "provenance:",
  '  type: "manual"',
  "  display: true",
  "---",
  "",
  "Contenido original de la nota.",
].join("\n");

async function setupStaticGitHubHost(page: Page) {
  await page.addInitScript(
    ({ repo, branch, profile, token }) => {
      sessionStorage.setItem(
        "portaless.github_direct_session",
        JSON.stringify({ repo, branch, profile, token })
      );
      document.addEventListener("securitypolicyviolation", (e) => {
        const w = window as unknown as { __cspViolations?: string[] };
        w.__cspViolations = w.__cspViolations || [];
        w.__cspViolations.push(`${e.violatedDirective}: ${e.blockedURI}`);
      });
    },
    { repo: REPO, branch: BRANCH, profile: PROFILE, token: FAKE_PAT }
  );

  await page.route("**/admin/publications", (route) =>
    route.fulfill({ contentType: "text/html", body: dist("admin/publications/index.html") })
  );
  await page.route("**/admin/api/me", (route) =>
    route.fulfill({ contentType: "application/json", body: dist("admin/api/me") })
  );
  await page.route(`https://api.github.com/repos/${REPO}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        full_name: REPO,
        permissions: { pull: true, push: true, admin: true },
      }),
    })
  );
}

test.describe("Block D — Publish Drawer, State Machine, Diff, Conflict & Offline Recovery", () => {
  test("publications: dirty/undo-to-clean, 3-way nav guard, provenance, CommitDialog + patch, 409 conflict -> slug-copia, zero token leaks & CSP", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await setupStaticGitHubHost(page);

    const commits: Array<{ path: string; message: string; content: string; sha?: string }> = [];
    let simulateConflictOnce = true;

    await page.route("https://api.github.com/**", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const method = req.method();

      if (url.pathname === `/repos/${REPO}`) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            full_name: REPO,
            permissions: { pull: true, push: true, admin: true },
          }),
        });
        return;
      }

      if (url.pathname === `/repos/${REPO}/branches/${BRANCH}`) {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ name: BRANCH }) });
        return;
      }

      if (url.pathname === `/repos/${REPO}/contents/site-profiles/${PROFILE}/posts` && method === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify([
            {
              type: "file",
              name: "nota-inicial.md",
              path: `site-profiles/${PROFILE}/posts/nota-inicial.md`,
              sha: "sha-initial-1",
            },
          ]),
        });
        return;
      }

      if (url.pathname === `/repos/${REPO}/contents/site-profiles/${PROFILE}/posts/nota-inicial.md` && method === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            sha: simulateConflictOnce ? "sha-initial-1" : "sha-remote-2",
            content: toB64(
              simulateConflictOnce
                ? INITIAL_POST_MD
                : INITIAL_POST_MD.replace("Contenido original de la nota.", "Editado remotamente en GitHub.")
            ),
            encoding: "base64",
          }),
        });
        return;
      }

      if (url.pathname.startsWith(`/repos/${REPO}/contents/site-profiles/${PROFILE}/posts/`) && method === "PUT") {
        const body = JSON.parse(req.postData() || "{}") as {
          message: string;
          content: string;
          sha?: string;
        };
        const filePath = url.pathname.replace(`/repos/${REPO}/contents/`, "");

        if (filePath.endsWith("/nota-inicial.md") && simulateConflictOnce) {
          simulateConflictOnce = false;
          await route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({ message: "sha does not match" }),
          });
          return;
        }

        commits.push({
          path: filePath,
          message: body.message,
          content: fromB64(body.content),
          sha: body.sha,
        });
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            content: { sha: `sha-new-${commits.length}` },
            commit: {
              sha: `abcdef${commits.length}1234567890`,
              html_url: `https://github.com/${REPO}/commit/abcdef${commits.length}`,
            },
          }),
        });
        return;
      }

      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ message: "Not Found" }) });
    });

    await page.goto("/admin/publications");

    // Select the mocked post from the list
    const postBtn = page.locator("#pub-list button", { hasText: "Nota inicial" });
    await expect(postBtn).toBeVisible({ timeout: 10_000 });
    await postBtn.click();

    await expect(page.locator("body")).toHaveAttribute("data-editor-state", "clean");

    // 1. Edit -> dirty, undo back -> clean
    const bodyArea = page.locator("#pub-body");
    await bodyArea.fill("Contenido modificado localmente.");
    await expect(page.locator("body")).toHaveAttribute("data-editor-state", "dirty");

    await bodyArea.fill("Contenido original de la nota.");
    await expect(page.locator("body")).toHaveAttribute("data-editor-state", "clean");

    // 2. Make dirty again & test 3-way sidebar navigation guard dialog
    await bodyArea.fill("Contenido editado para publicar.");
    await expect(page.locator("body")).toHaveAttribute("data-editor-state", "dirty");

    const sidebarLink = page.locator('aside a[href="/admin/pages"]').first();
    await sidebarLink.click();
    const unsavedDialog = page.locator("[data-unsaved-dialog]");
    await expect(unsavedDialog).toBeVisible();
    await unsavedDialog.locator("[data-unsaved-stay]").click();
    await expect(unsavedDialog).toBeHidden();
    expect(page.url()).toContain("/admin/publications");

    // 3. Open PublishDrawer (toggle button), verify honest GitHub publishAt copy & provenance controls
    await page.locator("#pub-drawer-toggle").click();
    const drawer = page.locator("[data-publish-drawer]");
    await expect(drawer).toBeVisible();
    await expect(drawer.locator("[data-drawer-schedule-note]")).toContainText("GitHub Pages");

    // Switch provenance to "auto" -> publishing without confirmation must be blocked
    await drawer.locator("[data-prov-type]").selectOption("auto");
    await page.locator("#pub-toggle-publish").click();
    await expect(drawer.locator("[data-prov-auto-confirm-box]")).toBeVisible();
    expect(commits.length).toBe(0);

    // Mark as reviewed -> transitions to "revisada" + shows reviewedAt
    await drawer.locator("[data-prov-mark-reviewed]").click();
    await expect(drawer.locator("[data-prov-type]")).toHaveValue("revisada");
    await expect(drawer.locator("[data-prov-reviewed-at]")).toBeVisible();

    // Opt-out display: false without losing provenance metadata
    await drawer.locator("[data-prov-display]").uncheck();
    const fmPreview = await drawer.locator("[data-drawer-frontmatter-preview]").textContent();
    expect(fmPreview).toContain('type: "revisada"');
    expect(fmPreview).toContain("display: false");
    expect(fmPreview).not.toContain("provenanceDisplay:");

    // 4. Trigger Publish -> CommitDialog opens with trailer, Myers diff, and patch download
    await page.locator("#pub-toggle-publish").click();
    const commitDialog = page.locator("[data-commit-dialog]");
    await expect(commitDialog).toBeVisible();
    const commitMsgVal = await commitDialog.locator("[data-commit-message]").inputValue();
    expect(commitMsgVal).toContain("Portaless-Provenance: revisada");
    expect(await commitDialog.locator(".ad-diff__line").count()).toBeGreaterThan(0);

    // Download patch
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      commitDialog.locator("[data-commit-patch]").click(),
    ]);
    expect(download.suggestedFilename()).toContain(".patch");

    // Confirm commit -> first PUT returns 409 -> ConflictDialog opens -> choose "Guardar el mío como copia"
    await commitDialog.locator("[data-commit-confirm]").click();
    const conflictDialog = page.locator("[data-conflict-dialog]");
    await expect(conflictDialog).toBeVisible();
    await expect(conflictDialog.locator("[data-conflict-copy]")).toContainText("nota-inicial-copia");
    await conflictDialog.locator("[data-conflict-copy]").click();

    await expect(conflictDialog).toBeHidden();
    expect(commits.length).toBe(1);
    expect(commits[0].path).toBe(`site-profiles/${PROFILE}/posts/nota-inicial-copia.md`);
    expect(commits[0].message).toContain("Portaless-Provenance: revisada");
    expect(commits[0].content).toContain("provenance:");
    expect(commits[0].content).toContain('type: "revisada"');
    expect(commits[0].content).toContain("display: false");
    expect(commits[0].content).not.toContain("provenanceDisplay:");

    // 5. Security & strict CSP A-07 checks
    const audit = await page.evaluate((secretPat) => {
      const lsDump = Object.keys(localStorage)
        .map((k) => `${k}=${localStorage.getItem(k)}`)
        .join("\n");
      const domText = document.documentElement.innerHTML;
      const w = window as unknown as { __cspViolations?: string[] };
      return {
        hasPatInLocalStorage: lsDump.includes("github_pat_") || lsDump.includes(secretPat),
        hasPatInDom: domText.includes(secretPat),
        inlineStyleCount: document.querySelectorAll("[style]").length,
        inlineOnclickCount: document.querySelectorAll("[onclick]").length,
        cspViolations: w.__cspViolations || [],
      };
    }, FAKE_PAT);
    expect(audit.hasPatInLocalStorage).toBe(false);
    expect(audit.hasPatInDom).toBe(false);
    expect(audit.inlineStyleCount).toBe(0);
    expect(audit.inlineOnclickCount).toBe(0);
    expect(audit.cspViolations).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("offline banner, local draft recovery on reload, save button width stability & honest Node publishAt copy", async ({
    page,
    context,
  }) => {
    await setupStaticGitHubHost(page);

    await page.route("https://api.github.com/**", async (route) => {
      const url = new URL(route.request().url());
      const method = route.request().method();
      if (url.pathname === `/repos/${REPO}`) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            full_name: REPO,
            permissions: { pull: true, push: true, admin: true },
          }),
        });
        return;
      }
      if (url.pathname === `/repos/${REPO}/branches/${BRANCH}`) {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ name: BRANCH }) });
        return;
      }
      if (url.pathname === `/repos/${REPO}/contents/site-profiles/${PROFILE}/posts` && method === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify([
            {
              type: "file",
              name: "nota-inicial.md",
              path: `site-profiles/${PROFILE}/posts/nota-inicial.md`,
              sha: "sha-initial-1",
            },
          ]),
        });
        return;
      }
      if (url.pathname === `/repos/${REPO}/contents/site-profiles/${PROFILE}/posts/nota-inicial.md` && method === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ sha: "sha-initial-1", content: toB64(INITIAL_POST_MD), encoding: "base64" }),
        });
        return;
      }
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ message: "Not Found" }) });
    });

    await page.goto("/admin/publications");
    const postBtn = page.locator("#pub-list button", { hasText: "Nota inicial" });
    await expect(postBtn).toBeVisible({ timeout: 10_000 });
    await postBtn.click();

    // Check SaveStatus button width stability between idle and saving
    const saveBtn = page.locator("#pub-save-primary");
    const widthIdle = await saveBtn.evaluate((el) => el.getBoundingClientRect().width);
    await saveBtn.evaluate((el) => {
      el.setAttribute("data-state", "saving");
    });
    const widthSaving = await saveBtn.evaluate((el) => el.getBoundingClientRect().width);
    expect(Math.abs(widthSaving - widthIdle)).toBeLessThanOrEqual(1);
    await saveBtn.evaluate((el) => {
      el.setAttribute("data-state", "idle");
    });

    // Go offline, edit, attempt save -> offline banner + local draft saved
    await context.setOffline(true);
    await page.locator("#pub-body").fill("Trabajo guardado sin conexión.");
    await page.locator("#pub-save-draft").click();

    await expect(page.locator("[data-offline-banner]")).toBeVisible();
    await expect(page.locator("[data-offline-banner]")).toContainText("Sin conexión");
    await expect(page.locator("body")).toHaveAttribute("data-editor-state", "offline");

    // Go back online -> offline banner hides
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.locator("[data-offline-banner]")).toBeHidden();

    // Reload and select post -> draft recovery banner appears
    await page.reload();
    const postBtnReload = page.locator("#pub-list button", { hasText: "Nota inicial" });
    await expect(postBtnReload).toBeVisible({ timeout: 10_000 });
    await postBtnReload.click();

    const recoveryBanner = page.locator("[data-draft-recovery-banner]");
    await expect(recoveryBanner).toBeVisible();
    await recoveryBanner.locator("[data-draft-recover]").click();
    await expect(page.locator("#pub-body")).toHaveValue("Trabajo guardado sin conexión.");
    await expect(recoveryBanner).toBeHidden();
  });

  test("Node mode shows honest publishAt server copy in PublishDrawer", async ({ page }) => {
    await login(page);
    await page.goto("/admin/publications");
    await page.locator("#pub-drawer-toggle").click();
    const drawer = page.locator("[data-publish-drawer]");
    await expect(drawer).toBeVisible();
    await expect(drawer.locator("[data-drawer-schedule-note]")).toContainText("Nodo activo");
  });

  test("v0.7.1 regression: changing draft:true post to Publicada via PublishDrawer + clicking Publicar commits draft:false (and reverse cycle commits draft:true)", async ({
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

    await setupStaticGitHubHost(page);

    let remoteMd = [
      "---",
      'title: "Post borrador real"',
      'description: "Resumen"',
      "pubDate: 2026-12-01",
      "draft: true",
      'flairs: ["apw"]',
      "lang: es",
      "provenance:",
      '  type: "revisada"',
      '  agentRuntime: "urn:apw:agent:anthropic:claude-code:opus:high"',
      '  generatedAt: "2026-12-01T10:00:00Z"',
      "  display: true",
      "---",
      "",
      "Cuerpo inicial del borrador.",
    ].join("\n");
    let remoteSha = "sha-draft-1";
    const committedBodies: string[] = [];

    await page.route("https://api.github.com/**", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const method = req.method();

      if (url.pathname === `/repos/${REPO}`) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ full_name: REPO, permissions: { pull: true, push: true, admin: true } }),
        });
      }
      if (url.pathname === `/repos/${REPO}/contents/site-profiles/${PROFILE}/posts` && method === "GET") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify([
            {
              type: "file",
              name: "post-borrador-real.md",
              path: `site-profiles/${PROFILE}/posts/post-borrador-real.md`,
              sha: remoteSha,
            },
          ]),
        });
      }
      if (
        url.pathname === `/repos/${REPO}/contents/site-profiles/${PROFILE}/posts/post-borrador-real.md` &&
        method === "GET"
      ) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ sha: remoteSha, content: toB64(remoteMd), encoding: "base64" }),
        });
      }
      if (
        url.pathname === `/repos/${REPO}/contents/site-profiles/${PROFILE}/posts/post-borrador-real.md` &&
        method === "PUT"
      ) {
        const body = JSON.parse(req.postData() || "{}") as { content: string };
        const decoded = fromB64(body.content);
        committedBodies.push(decoded);
        remoteMd = decoded;
        remoteSha = `sha-saved-${committedBodies.length}`;
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            content: { sha: remoteSha },
            commit: { sha: `commit000${committedBodies.length}`, html_url: "https://github.com/owner/demo-site/commit/1" },
          }),
        });
      }
      return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
    });

    await page.goto("/admin/publications");
    const postBtn = page.locator("#pub-list button", { hasText: "Post borrador real" });
    await expect(postBtn).toBeVisible({ timeout: 10_000 });
    await postBtn.click();

    // 1. Both main form and PublishDrawer initialize to draft
    await expect(page.locator("#pub-status")).toHaveValue("draft");
    await page.locator("#pub-drawer-toggle").click();
    const drawer = page.locator("[data-publish-drawer]");
    await expect(drawer).toBeVisible();
    await expect(drawer.locator("[data-drawer-status]")).toHaveValue("draft");

    // 2. Switch status to Publicada via PublishDrawer + switch provenance to manual
    await drawer.locator("[data-drawer-status]").selectOption("published");
    await expect(page.locator("#pub-status")).toHaveValue("published");
    await drawer.locator("[data-prov-type]").selectOption("manual");
    await expect(drawer.locator("[data-drawer-frontmatter-preview]")).toContainText("draft: false");
    await drawer.locator("[data-drawer-close]").click();

    // 3. Click #pub-toggle-publish ("Publicar") -> confirm CommitDialog -> MUST write draft: false (NEVER draft: true)
    await page.locator("#pub-toggle-publish").click();
    const commitDialog = page.locator("[data-commit-dialog]");
    await expect(commitDialog).toBeVisible();
    await commitDialog.locator("[data-commit-confirm]").click();
    await expect(commitDialog).toBeHidden();
    await expect(page.locator("#pub-feedback")).toContainText("Saved to GitHub", { timeout: 10_000 });

    expect(committedBodies).toHaveLength(1);
    expect(committedBodies[0]).toMatch(/^draft:\s*false$/m);
    expect(committedBodies[0]).not.toMatch(/^draft:\s*true$/m);
    expect(committedBodies[0]).not.toContain("agentRuntime");
    expect(committedBodies[0]).toMatch(/code:\s*"AW[1-9A-HJ-NP-Za-km-z]{19}"/);

    // 4. Reverse cycle: Publicada -> Borrador via #pub-status -> click #pub-toggle-publish -> commits draft: true
    await page.locator("#pub-status").selectOption("draft");
    await expect(drawer.locator("[data-drawer-status]")).toHaveValue("draft");
    await page.locator("#pub-toggle-publish").click();
    await expect(commitDialog).toBeVisible();
    await commitDialog.locator("[data-commit-confirm]").click();
    await expect(commitDialog).toBeHidden();
    await expect(page.locator("#pub-feedback")).toContainText("Saved to GitHub", { timeout: 10_000 });

    expect(committedBodies).toHaveLength(2);
    expect(committedBodies[1]).toMatch(/^draft:\s*true$/m);
    expect(committedBodies[1]).not.toMatch(/^draft:\s*false$/m);

    // 5. Strict CSP & zero console/page errors
    const cspViolations = await page.evaluate(
      () => (window as unknown as { __cspViolations?: string[] }).__cspViolations || []
    );
    expect(cspViolations).toEqual([]);
    expect(errors).toEqual([]);
  });
});
