// v22 e2e (Fase 4+5): badge compuesto de provenance + certificacion en
// /blog/[slug], historial enriquecido /blog/[slug]/history (dos secciones),
// bloque trust en /explore.json y ledger /api/trust/ledger.json abierto por
// defecto — con 0 errores de consola y 0 violaciones de CSP (A-07).
// Las aserciones 404 se hacen con page.request (fuera de la pagina) para no
// loguear "Failed to load resource" en la consola.
import { test, expect } from "@playwright/test";
import { login } from "./helpers";

test("trust: badge compuesto en /blog/[slug], history con 2 secciones, explore.json con trust, ledger 200; draft -> 404", async ({ page }) => {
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

  const slug = `trust-e2e-${Date.now().toString(36)}`;
  const draftSlug = `${slug}-draft`;

  const create = await page.evaluate(async ([s, status]) => {
    const res = await fetch("/admin/api/publications", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: s, title: "Post trust e2e", description: "test", body: "Contenido",
        flairs: [], status, lang: "es", pubDate: new Date().toISOString(),
      }),
    });
    return res.status;
  }, [slug, "published"] as [string, string]);
  expect(create).toBe(201);
  const createDraft = await page.evaluate(async ([s]) => {
    const res = await fetch("/admin/api/publications", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: s, title: "Draft trust", description: "", body: "x",
        flairs: [], status: "draft", lang: "es", pubDate: new Date().toISOString(),
      }),
    });
    return res.status;
  }, [draftSlug] as [string]);
  expect(createDraft).toBe(201);

  // Badge de provenance en /blog/[slug]/ (eje 1)
  const post = await page.goto(`/blog/${slug}/`);
  expect(post?.status()).toBe(200);
  await expect(page.locator(".pub-provenance .badge").first()).toContainText(/Declarad[ao] (por un|revisad)|Declared (by a|as reviewed)/i);

  // API de certificacion: 200 en live, fail-closed 404 en draft (via page.request)
  const certLive = await page.request.get(`/api/certification?target=publication:${encodeURIComponent(slug)}`);
  expect(certLive.status()).toBe(200);
  const certBody = await certLive.json();
  expect(typeof certBody.certified).toBe("boolean");
  expect(certBody).not.toHaveProperty("author_id");
  expect(JSON.stringify(certBody)).not.toContain("author_id");
  const certDraft = await page.request.get(`/api/certification?target=publication:${encodeURIComponent(draftSlug)}`);
  expect(certDraft.status()).toBe(404);

  // Historial enriquecido: seccion 1 (provenance) + seccion 2 (atestaciones)
  const history = await page.goto(`/blog/${slug}/history`);
  expect(history?.status()).toBe(200);
  await expect(page.locator(".pub-history .prov-timeline")).toHaveCount(1);
  await expect(page.locator(".pub-history .prov-attestations")).toHaveCount(1);
  const historyDraft = await page.request.get(`/blog/${encodeURIComponent(draftSlug)}/history`);
  expect(historyDraft.status()).toBe(404);

  // /explore.json: bloque trust por item + trustedOrder; sin author_id
  const explore = await page.request.get("/explore.json");
  expect(explore.status()).toBe(200);
  const exploreBody = await explore.json();
  expect(Array.isArray(exploreBody.trustedOrder)).toBe(true);
  const blogKey = `/blog/${slug}/`;
  const item = exploreBody.items?.[blogKey];
  if (item) {
    expect(item.trust).toBeTruthy();
    expect(typeof item.trust.trustScore).toBe("number");
  }
  expect(JSON.stringify(exploreBody)).not.toContain("author_id");
  const exploreTrusted = await page.request.get("/explore.json?sort=trusted");
  const trustedBody = await exploreTrusted.json();
  expect(trustedBody.sort).toBe("trusted");
  expect(trustedBody.order).toEqual(trustedBody.trustedOrder);

  // Ledger de confianza: abierto por defecto (200), fail-closed en drafts
  const ledger = await page.request.get("/api/trust/ledger.json");
  expect(ledger.status()).toBe(200);
  const ledgerBody = await ledger.json();
  expect(ledgerBody.schema).toBe("portaless-trust-ledger/v1");
  const ledgerText = JSON.stringify(ledgerBody);
  expect(ledgerText).not.toContain("author_id");
  expect(ledgerBody.catalog.items.map((c: any) => c.slug)).not.toContain(draftSlug);
  expect(ledgerBody.catalog.items.map((c: any) => c.slug)).toContain(slug);

  expect(cspViolations, cspViolations.join("\n")).toEqual([]);
  expect(pageErrors, pageErrors.join("\n")).toEqual([]);
  expect(consoleErrors, consoleErrors.join("\n")).toEqual([]);
});
