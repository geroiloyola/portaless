// v0.7.6 e2e: 3-Layer Progressive Disclosure "Caja Negra de Trazabilidad"
// with asymmetric human signaling, real lang:es/en propagation, listing badges
// on /explore/ & /blog/, live Web Crypto checksum K verification, strict SVRI honesty,
// CSP A-07, zero [style], and responsive 390x844 & 360x740.
import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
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
    if (rawPath === "/api/votes" || rawPath === "/explore.json") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end('{"items":[],"votes":{}}');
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

test("public LineagePill: lang:es/en, asymmetric Layer 1/2/3, /explore/ & /blog/ badges, live Web Crypto APWC check, CSP A-07 & mobile responsive", async ({ page }) => {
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

  // 2) Isolated starter Astro build with Spanish manual & auto posts + English welcome post
  const stageDir = mkdtempSync(join(tmpdir(), "portaless-lineage-stage-"));
  const outDir = mkdtempSync(join(tmpdir(), "portaless-lineage-starter-"));
  let staticServer: { baseUrl: string; close: () => Promise<void> } | null = null;
  try {
    cpSync(join(process.cwd(), "site-profiles/starter/pages"), join(stageDir, "pages"), { recursive: true });
    cpSync(join(process.cwd(), "site-profiles/starter/posts"), join(stageDir, "posts"), { recursive: true });

    // Spanish manual post (valid APWC with scope ES, version 1)
    writeFileSync(
      join(stageDir, "posts/nota-manual-es.md"),
      [
        "---",
        'title: "Nota manual en español"',
        'description: "Artículo escrito a mano."',
        "lang: es",
        "pubDate: 2026-12-03",
        "provenance:",
        '  type: "manual"',
        '  publisher: "@geroiloyola"',
        "apwc:",
        '  code: "AW1116J6es12GHPBENGDg"',
        '  subjectDid: "did:apw:portaless.local:publications:nota-manual-es:v1"',
        "  version: 1",
        '  contentHash: "sha256:6fe0da841a23457d5f4d8ff2e3e339b2789f8fc145bea32921bc7ff0a06d2106"',
        "---",
        "",
        "Contenido de prueba en español.",
      ].join("\n"),
      "utf8"
    );

    // Spanish auto post (NO extra suffix in Layer 1, NO prominent badge in /explore/ or /blog/)
    writeFileSync(
      join(stageDir, "posts/nota-auto-es.md"),
      [
        "---",
        'title: "Nota automática en español"',
        'description: "Artículo publicado por agente."',
        "lang: es",
        "pubDate: 2026-12-03",
        "provenance:",
        '  type: "auto"',
        '  publisher: "@geroiloyola"',
        '  tool: "Antigravity"',
        "  agents:",
        '    - provider: "Google"',
        '      model: "Gemini 4 Neon Medium"',
        '      role: "autonomous"',
        "apwc:",
        '  code: "AW1116J6es12GHPBENGDg"',
        '  subjectDid: "did:apw:portaless.local:publications:nota-auto-es:v1"',
        "  version: 1",
        '  contentHash: "sha256:6fe0da841a23457d5f4d8ff2e3e339b2789f8fc145bea32921bc7ff0a06d2106"',
        "---",
        "",
        "Contenido automático en español.",
      ].join("\n"),
      "utf8"
    );

    execFileSync(
      process.execPath,
      ["node_modules/astro/bin/astro.mjs", "build", "--outDir", outDir],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PORTALESS_SITE_PROFILE: "starter",
          PORTALESS_STAGE_PROFILE_DIR: stageDir,
        },
        stdio: "pipe",
      }
    );

    staticServer = await startStaticDirServer(outDir);

    // A) Spanish manual post: lang: es -> data-lineage-lang="es", Spanish Layer 1/2/3 & footer
    const esRes = await page.goto(`${staticServer.baseUrl}/blog/nota-manual-es/`);
    expect(esRes?.status()).toBe(200);
    await expect(page.locator("[data-lineage-root]")).toHaveAttribute("data-lineage-lang", "es");
    await expect(page.locator("[data-lineage-toggle]")).toContainText("Publicación manual");
    await expect(page.locator(".lp-svri-dot")).toHaveCount(0);
    await expect(page.locator(".publication-trust-footer .pub-provenance")).toContainText(
      "Declarada por una persona"
    );
    await expect(page.locator(".publication-trust-footer [data-lineage-open-modal]")).toContainText(
      "Ver versiones e historial APWC"
    );
    await page.locator("[data-lineage-toggle]").click();
    await expect(page.locator("[data-lineage-human-line]")).toContainText(
      "Publicado y revisado por @geroiloyola"
    );
    await expect(page.locator("[data-lineage-panel] [data-lineage-open-modal]")).toHaveCount(0);

    // Open Layer 3 from footer trigger and check Español · ES, GUS date, blurred spoilers & no 404 policy link
    await page.locator(".publication-trust-footer [data-lineage-open-modal]").click();
    const esDialog = page.locator("[data-lineage-modal]");
    await expect(esDialog).toBeVisible();
    await expect(esDialog).toContainText("English · EN");
    await esDialog.locator('[role="tab"]').nth(1).click();
    await expect(esDialog.locator("[data-lineage-gus-date]")).toContainText(/^gt-/);
    await expect(esDialog.locator("[data-lineage-policy-missing]")).toBeVisible();
    await expect(esDialog.locator('a[href*="portaless-agent-policy.json"]')).toHaveCount(0);

    // Spoiler fields start blurred (data-revealed="false") and reveal on eye button click
    const firstSpoiler = esDialog.locator("[data-spoiler-value]").first();
    const firstEye = esDialog.locator("[data-spoiler-toggle]").first();
    await expect(firstSpoiler).toHaveAttribute("data-revealed", "false");
    await expect(firstEye).toHaveAttribute("aria-pressed", "false");
    await firstEye.click();
    await expect(firstSpoiler).toHaveAttribute("data-revealed", "true");
    await expect(firstEye).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(esDialog).toBeHidden();

    // B) Spanish auto post: NO suffix in Layer 1, full accountability line in Layer 2
    const autoRes = await page.goto(`${staticServer.baseUrl}/blog/nota-auto-es/`);
    expect(autoRes?.status()).toBe(200);
    await expect(page.locator("[data-lineage-root]")).toHaveAttribute("data-lineage-lang", "es");
    const autoTriggerText = await page.locator("[data-lineage-toggle]").innerText();
    expect(autoTriggerText).toContain("v1");
    expect(autoTriggerText).not.toContain("Publicación manual");
    expect(autoTriggerText).not.toContain("Publicación revisada");
    expect(autoTriggerText).not.toContain("Auto");
    await page.locator("[data-lineage-toggle]").click();
    await expect(page.locator("[data-lineage-human-line]")).toContainText(
      "Instrucciones de @geroiloyola y publicado automáticamente por el agente (Gemini 4 Neon Medium)"
    );
    await expect(page.locator("[data-lineage-human-line]")).toContainText("Antigravity");

    // C) /explore/ & /blog/: manual shows human badge, auto shows NO prominent badge
    const exploreRes = await page.goto(`${staticServer.baseUrl}/explore/`);
    expect(exploreRes?.status()).toBe(200);
    await expect(
      page.locator('a.explore-card[data-explore-key="/blog/nota-manual-es/"] [data-explore-human-badge]')
    ).toHaveText(/Published by hand|Publicado a mano/);
    await expect(
      page.locator('a.explore-card[data-explore-key="/blog/nota-auto-es/"] [data-explore-human-badge]')
    ).toHaveCount(0);

    const blogIndexRes = await page.goto(`${staticServer.baseUrl}/blog/`);
    expect(blogIndexRes?.status()).toBe(200);
    await expect(
      page.locator('.card:has(a[href="./nota-manual-es/"]) [data-blog-human-badge]')
    ).toContainText("Publicado a mano");
    await expect(
      page.locator('.card:has(a[href="./nota-auto-es/"]) [data-blog-human-badge]')
    ).toHaveCount(0);

    // D) English welcome post: full Layer 1 -> Layer 2 -> Layer 3 + Web Crypto check + mobile 390x844 & 360x740
    const res = await page.goto(`${staticServer.baseUrl}/blog/welcome/`);
    expect(res?.status()).toBe(200);
    await expect(page.locator("[data-lineage-root]")).toHaveAttribute("data-lineage-lang", "en");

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
    await expect(page.locator('meta[name="apwc:gus-date"]')).toHaveAttribute("content", /^gt-/);

    const toggleBtn = page.locator("[data-lineage-toggle]");
    await expect(toggleBtn).toBeVisible();
    await expect(toggleBtn).toContainText("v1");
    await expect(toggleBtn).toContainText("Manual Publication");
    await expect(page.locator(".lp-svri-dot")).toHaveCount(0);
    await expect(page.locator("[data-lineage-svri-badge]")).toHaveCount(0);

    await toggleBtn.click();
    await expect(page.locator("[data-lineage-human-line]")).toContainText(
      "Published and reviewed by @portaless in English via GitHub Pages"
    );

    await expect(page.locator("[data-lineage-panel] [data-lineage-open-modal]")).toHaveCount(0);
    const openModalBtn = page.locator(".publication-trust-footer [data-lineage-open-modal]");
    await expect(openModalBtn).toContainText("See versions and APWC history");
    await openModalBtn.click();

    const dialog = page.locator("[data-lineage-modal]");
    await expect(dialog).toBeVisible();

    const tabs = dialog.locator('[role="tab"]');
    await tabs.nth(1).click();
    await expect(dialog.locator("[data-lineage-apwc-code]")).toHaveText("AW1116J6es12GHPBENGDg");
    await expect(dialog.locator("[data-lineage-gus-date]")).toContainText(/^gt-/);

    await dialog.locator("[data-lineage-verify]").click();
    const verifyStatus = dialog.locator("[data-lineage-verify-status]");
    await expect(verifyStatus).toHaveAttribute("data-state", "valid");
    await expect(verifyStatus).toContainText(/Checksum K (valid|válido)/i);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // Zero inline [style] attributes inside LineagePill
    expect(await page.locator("[data-lineage-root] [style]").count()).toBe(0);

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
    rmSync(stageDir, { recursive: true, force: true });
  }

  expect(cspViolations, cspViolations.join("\n")).toEqual([]);
  expect(pageErrors, pageErrors.join("\n")).toEqual([]);
  expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
});
