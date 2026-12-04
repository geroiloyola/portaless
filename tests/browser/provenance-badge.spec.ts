// v21 e2e: badge de provenance declarada en /blog/[slug], historial público
// /blog/[slug]/history y API /api/provenance — sin errores de consola ni
// violaciones de CSP (A-07). El server de test siembra identidad del nodo,
// así que el evento queda firmado por la llave del nodo (did:key).
// Las llamadas admin usan fetch dentro de la página (Origin válido + cookie).
import { test, expect } from "@playwright/test";
import { login } from "./helpers";

test("provenance: crear publicación firma evento, badge visible, history 200 y API verificable; draft -> 404", async ({ page }) => {
  const consoleErrors: string[] = [];
  const cspViolations: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    if (/Content Security Policy/i.test(msg.text())) cspViolations.push(msg.text());
    // 404 de recursos estaticos (favicon etc.) no son errores de la pagina
    if (/Failed to load resource.*404/i.test(msg.text()) && /favicon|\.png|\.ico|\.woff/i.test(msg.text())) return;
    consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  await login(page);

  const slug = `prov-e2e-${Date.now().toString(36)}`;
  const draftSlug = `${slug}-draft`;

  const createPublished = await page.evaluate(async (s) => {
    const res = await fetch("/admin/api/publications", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: s, title: "Post provenance e2e", description: "test", body: "Contenido de prueba",
        flairs: [], status: "published", lang: "es", pubDate: new Date().toISOString(),
        provenance: { type: "auto", dids: [], agentRuntime: "urn:apw:agent:provider:harness:model:high", generatedAt: "2026-12-01T12:00:00Z" },
      }),
    });
    return { status: res.status, body: await res.text() };
  }, slug);
  expect(createPublished.status).toBe(201);

  const createDraft = await page.evaluate(async (s) => {
    const res = await fetch("/admin/api/publications", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: s, title: "Draft prov", description: "", body: "x",
        flairs: [], status: "draft", lang: "es", pubDate: new Date().toISOString(),
      }),
    });
    return res.status;
  }, draftSlug);
  expect(createDraft).toBe(201);

  // Badge en /blog/[slug]/
  const post = await page.goto(`/blog/${slug}/`);
  expect(post?.status()).toBe(200);
  await expect(page.locator(".pub-provenance .badge").first()).toContainText(/Declarad[ao] (por un|revisad)|Declared (by a|as reviewed)/i);
  await expect(page.locator("article > footer.publication-trust-footer .pub-provenance")).toBeVisible();
  await expect(page.locator(".pub-header .pub-provenance")).toHaveCount(0);
  await expect(page.locator(`.pub-provenance a[href="/blog/${slug}/history"]`)).toHaveCount(1);

  // Historial público
  const history = await page.goto(`/blog/${slug}/history`);
  expect(history?.status()).toBe(200);
  await expect(page.locator(".pub-history h1")).toContainText("Post provenance e2e");
  await expect(page.locator(".pub-history")).toContainText("Cadena verificada");
  await expect(page.locator(".prov-timeline .prov-event")).toHaveCount(1);
  await expect(page.locator(".prov-timeline")).toContainText("urn:apw:agent:provider:harness:model:high");
  await expect(page.locator(".prov-timeline")).toContainText("2026-12-01T12:00:00Z");

  // API pública verificable offline (fetch anónimo, sin sesión)
  const apiBody = await page.evaluate(async (s) => {
    const res = await fetch(`/api/provenance?target=publication:${encodeURIComponent(s)}`);
    return { status: res.status, body: await res.text() };
  }, slug);
  expect(apiBody.status).toBe(200);
  expect(apiBody.body).not.toContain("author_id");
  const api = JSON.parse(apiBody.body);
  expect(api.chainValid).toBe(true);
  expect(api.events.length).toBeGreaterThan(0);
  expect(api.events[0].signature).toBeTruthy();
  expect(api.head).toMatch(/^[0-9a-f]{64}$/);
  expect(api.events[0].metadata.agentRuntime).toBe("urn:apw:agent:provider:harness:model:high");

  const hiddenBadge = await page.evaluate(async (s) => (await fetch(`/admin/api/publications/${s}`, {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ provenance: { type: "auto", dids: [], display: false } }),
  })).status, slug);
  expect(hiddenBadge).toBe(200);
  await page.goto(`/blog/${slug}/`);
  await expect(page.locator(".publication-trust-footer")).toHaveCount(0);
  expect((await page.request.get(`/blog/${slug}/history`)).status()).toBe(200);
  expect((await page.request.get(`/api/provenance?target=publication:${slug}`)).status()).toBe(200);

  // Draft -> 404 fail-closed en API e history. Se chequea con page.request
  // (fuera de la pagina, comparte cookies del contexto): un fetch in-page a
  // un 404 loguea "Failed to load resource" en la consola de Chromium y
  // romperia el guardrail estricto de consola limpia del final.
  const draftApi = await page.request.get(`/api/provenance?target=publication:${encodeURIComponent(draftSlug)}`);
  expect(draftApi.status()).toBe(404);
  const draftHistory = await page.request.get(`/blog/${encodeURIComponent(draftSlug)}/history`);
  expect(draftHistory.status()).toBe(404);

  expect(cspViolations, cspViolations.join("\n")).toEqual([]);
  expect(pageErrors, pageErrors.join("\n")).toEqual([]);
  expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
});
