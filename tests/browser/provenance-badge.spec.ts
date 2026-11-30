// v21 e2e: badge de provenance declarada en /blog/[slug], historial público
// /blog/[slug]/history y API /api/provenance — sin errores de consola ni
// violaciones de CSP (A-07). El server de test siembra identidad del nodo,
// así que el evento queda firmado por la llave del nodo (did:key).
import { test, expect } from "@playwright/test";
import { login } from "./helpers";

test("provenance: crear publicación firma evento, badge visible, history 200 y API verificable; draft -> 404", async ({ page, request }) => {
  const consoleErrors: string[] = [];
  const cspViolations: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => consoleErrors.push(String(err)));
  page.on("console", (msg) => {
    if (/Content Security Policy/i.test(msg.text())) cspViolations.push(msg.text());
  });

  await login(page);

  // Crear publicación publicada vía API admin (el hook firma el evento).
  const slug = `prov-e2e-${Date.now().toString(36)}`;
  const create = await request.post("/admin/api/publications", {
    data: {
      slug,
      title: "Post provenance e2e",
      description: "test",
      body: "Contenido de prueba",
      flairs: [],
      status: "published",
      lang: "es",
      pubDate: new Date().toISOString(),
    },
  });
  expect(create.status()).toBe(201);

  // Badge en /blog/[slug]/
  const post = await page.goto(`/blog/${slug}/`);
  expect(post?.status()).toBe(200);
  await expect(page.locator(".pub-provenance .badge").first()).toContainText(/Provenance declarada: (manual|publish)/i);
  await expect(page.locator(`.pub-provenance a[href="/blog/${slug}/history"]`)).toHaveCount(1);

  // Historial público
  const history = await page.goto(`/blog/${slug}/history`);
  expect(history?.status()).toBe(200);
  await expect(page.locator(".pub-history h1")).toContainText("Post provenance e2e");
  await expect(page.locator(".pub-history")).toContainText("Cadena verificada");
  await expect(page.locator(".prov-timeline .prov-event")).toHaveCount(1);

  // API pública verificable offline
  const api = await request.get(`/api/provenance?target=publication:${slug}`);
  expect(api.status()).toBe(200);
  const apiBody = await api.json();
  expect(apiBody.chainValid).toBe(true);
  expect(apiBody.events.length).toBeGreaterThan(0);
  expect(apiBody.events[0].signature).toBeTruthy();
  expect(JSON.stringify(apiBody)).not.toContain("author_id");

  // Draft -> 404 fail-closed en API e history
  const draftSlug = `${slug}-draft`;
  const draftCreate = await request.post("/admin/api/publications", {
    data: {
      slug: draftSlug, title: "Draft prov", description: "", body: "x", flairs: [], status: "draft", lang: "es", pubDate: new Date().toISOString(),
    },
  });
  expect(draftCreate.status()).toBe(201);
  expect((await request.get(`/api/provenance?target=publication:${draftSlug}`)).status()).toBe(404);
  const draftHistory = await page.goto(`/blog/${draftSlug}/history`);
  expect(draftHistory?.status()).toBe(404);

  expect(cspViolations).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
