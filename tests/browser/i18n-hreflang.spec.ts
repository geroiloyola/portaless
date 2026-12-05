// v0.10.0 (Fase 1A — E1): hreflang real en paginas y publicaciones con
// traduccion. Verifica <link rel="alternate" hreflang> (es/en/x-default)
// con URLs absolutas canonicas, el selector de idioma accesible del header
// (>= 44px), 0 atributos [style], 0 inline scripts y 0 violaciones de CSP
// (A-07) en las rutas con traduccion del perfil demo.
import { test, expect } from "@playwright/test";

function collectPageHealth(page: import("@playwright/test").Page) {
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
  return { consoleErrors, cspViolations, pageErrors };
}

function expectStrictCspA07() {
  // A-07 sobre la superficie de esta spec: 0 inline scripts en la pagina,
  // 0 atributos [style] y 0 handlers on* dentro del header (shell + selector
  // de idioma). Los bloques Visual Elements del contenido declaran valores
  // dinamicos por instancia (Spacer.height, Hero.bgColor) que el contrato de
  // diseño permite; aqui se vigila el chrome, no el contenido del usuario.
  return `
    (() => {
      const inline = [...document.querySelectorAll("script:not([src])")]
        .filter((s) => !(s.getAttribute("type") || "").includes("application/ld+json"));
      const header = document.querySelector("header.site-header");
      const styleAttrs = header ? header.querySelectorAll("[style]").length : 0;
      const inlineHandlers = header
        ? [...header.querySelectorAll("*")].filter((el) =>
            [...el.attributes].some((a) => /^on[a-z]+$/i.test(a.name)),
          ).length
        : 0;
      return { inline: inline.length, styleAttrs, inlineHandlers };
    })()
  `;
}

test("hreflang: home demo declara es + x-default con URLs absolutas y selector accesible", async ({ page }) => {
  const health = collectPageHealth(page);
  await page.goto("/");
  const alts = await page.locator('link[rel="alternate"][hreflang]').evaluateAll((nodes) =>
    nodes.map((n) => ({ hreflang: n.getAttribute("hreflang"), href: n.getAttribute("href") })),
  );
  const byLang = Object.fromEntries(alts.map((a) => [a.hreflang, a.href]));
  expect(byLang["es"]).toBeTruthy();
  expect(byLang["es"]).toMatch(/^https?:\/\//);
  if (byLang["en"]) expect(byLang["en"]).toMatch(/^https?:\/\//);
  // x-default presente y apuntando a una URL absoluta
  expect(byLang["x-default"]).toMatch(/^https?:\/\//);

  // Selector de idioma del header (dentro del popover "..."): abrirlo y
  // verificar el enlace con hreflang y target >= 44px.
  const moreBtn = page.locator("header.site-header [data-header-more-toggle]");
  await moreBtn.click();
  await expect(moreBtn).toHaveAttribute("aria-expanded", "true");
  const langSwitch = page.locator("header.site-header [data-header-popover] .header-lang").first();
  await expect(langSwitch).toBeVisible();
  const box = await langSwitch.boundingBox();
  expect(box, "selector de idioma >= 44px").toBeTruthy();
  expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44);

  const csp = await page.evaluate(expectStrictCspA07());
  expect(csp.inline).toBe(0);
  expect(csp.styleAttrs).toBe(0);
  expect(csp.inlineHandlers).toBe(0);
  expect(health.cspViolations).toEqual([]);
  expect(health.pageErrors).toEqual([]);
});

test("hreflang: pagina de contenido con traduccion emite ambas variantes + x-default", async ({ page }) => {
  const health = collectPageHealth(page);
  // Demo: ejemplo-atomic-elements.json (es) + ejemplo-atomic-elements.en.json
  await page.goto("/pages/ejemplo-atomic-elements/");
  const alts = await page.locator('link[rel="alternate"][hreflang]').evaluateAll((nodes) =>
    nodes.map((n) => ({ hreflang: n.getAttribute("hreflang"), href: n.getAttribute("href") })),
  );
  const langs = alts.map((a) => a.hreflang).sort();
  expect(langs).toContain("es");
  expect(langs).toContain("en");
  expect(langs).toContain("x-default");
  for (const alt of alts) expect(alt.href).toMatch(/^https?:\/\//);

  // El selector del header lleva a la traduccion (misma pagina, otro idioma)
  const moreBtn = page.locator("header.site-header [data-header-more-toggle]");
  await moreBtn.click();
  await expect(moreBtn).toHaveAttribute("aria-expanded", "true");
  const langSwitch = page.locator("header.site-header [data-header-popover] .header-lang").first();
  await expect(langSwitch).toBeVisible();
  const box = await langSwitch.boundingBox();
  expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44);

  const csp = await page.evaluate(expectStrictCspA07());
  expect(csp.inline).toBe(0);
  expect(csp.styleAttrs).toBe(0);
  expect(csp.inlineHandlers).toBe(0);
  expect(health.cspViolations).toEqual([]);
  expect(health.pageErrors).toEqual([]);
});

test("hreflang: sin overflow movil en la ruta con selector de idioma", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/pages/ejemplo-atomic-elements/");
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
