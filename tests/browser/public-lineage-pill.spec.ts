// v0.7.5 e2e: 3-Layer Progressive Disclosure "Caja Negra de Trazabilidad"
// on real Astro static output (100% CSP A-07, zero [style], live Web Crypto
// checksum K verification, strict SVRI honesty, responsive 390x844 & 360x740).
import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const STRICT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

async function startStaticDirServer(rootDir: string) {
  const absRoot = resolve(rootDir);
  const server = createServer((req, res) => {
    const rawPath = (req.url ?? "/").split("?")[0];
    if (rawPath === "/api/webmentions") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end('{"items":[]}');
      return;
    }
    if (rawPath === "/api/site-skin") {
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
      res.end("");
      return;
    }
    if (rawPath === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }
    const cleanPath = decodeURIComponent(rawPath).replace(/^\/+/, "");
    let candidate = resolve(absRoot, cleanPath);
    if (!candidate.startsWith(absRoot)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    if (existsSync(candidate) && statSync(candidate).isDirectory()) {
      candidate = join(candidate, "index.html");
    }
    if (!existsSync(candidate) || !statSync(candidate).isFile()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ct = MIME[extname(candidate)] ?? "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": ct,
      "Content-Security-Policy": STRICT_CSP,
    });
    res.end(readFileSync(candidate));
  });

  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  };
}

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

  // 1) Demo server post without APWC/SVRI renders cleanly with zero SVRI badges
  const demoRes = await page.goto("/blog/bienvenida/");
  expect(demoRes?.status()).toBe(200);
  await expect(page.locator(".lp-svri-dot")).toHaveCount(0);
  await expect(page.locator("[data-lineage-svri-badge]")).toHaveCount(0);

  // 2) Real starter Astro build in isolated tmpdir with strict A-07 CSP header
  const outDir = mkdtempSync(join(tmpdir(), "portaless-lineage-starter-"));
  let staticServer: { baseUrl: string; close: () => Promise<void> } | null = null;
  try {
    execFileSync(
      process.execPath,
      ["node_modules/astro/bin/astro.mjs", "build", "--outDir", outDir],
      {
        cwd: process.cwd(),
        env: { ...process.env, PORTALESS_SITE_PROFILE: "starter" },
        stdio: "pipe",
      }
    );

    staticServer = await startStaticDirServer(outDir);
    const res = await page.goto(`${staticServer.baseUrl}/blog/welcome/`);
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
  } finally {
    if (staticServer) await staticServer.close();
    rmSync(outDir, { recursive: true, force: true });
  }

  expect(cspViolations, cspViolations.join("\n")).toEqual([]);
  expect(pageErrors, pageErrors.join("\n")).toEqual([]);
  expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
});
