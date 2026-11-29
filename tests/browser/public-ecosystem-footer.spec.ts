// El boton "Compartir" de la bio es client-side (listener delegado en
// BaseLayout): los tests unitarios solo prueban el HTML emitido, aqui se
// verifica que al hacer clic realmente copie la URL y avise. De paso,
// los contratos visibles del nuevo ecosistema: header sin "Blog" y el
// footer TrustScore · Explore · Powered by Portaless.
import { test, expect } from "@playwright/test";

const BIO_URL = "/pages/creator-demo/";

test("el boton compartir copia la URL al portapapeles y avisa", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(BIO_URL);

  await page.locator("header.site-header [data-header-more-toggle]").click();
  const share = page.locator("header.site-header [data-portaless-share]");
  await expect(share).toBeVisible();
  await expect(share).toHaveAttribute("aria-label", "Compartir este enlace");
  await expect(page.locator("[data-portaless-share]")).toHaveCount(1);

  await share.click();

  await expect(page.getByRole("status")).toHaveText("Enlace copiado");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("/pages/creator-demo/");
});

test("header dice Publicaciones (nunca Blog) y trae el indice si hay posts", async ({ page }) => {
  await page.goto(BIO_URL);

  await page.locator("header.site-header [data-header-menu-toggle]").click();
  const postsLink = page.getByRole("navigation").getByRole("link", { name: "Publicaciones" });
  await expect(postsLink).toHaveAttribute("href", /\/blog\/$/);
  await expect(page.getByRole("navigation").getByText("Blog", { exact: true })).toHaveCount(0);

  // Atomic Icons Responsive: una bio sin video ni productos lleva SOLO
  // el compartir en el popover del header (nunca volumen ni carrito).
  await page.locator("header.site-header [data-header-more-toggle]").click();
  await expect(page.locator("header.site-header [data-portaless-share]")).toBeVisible();
  await expect(page.locator("header.site-header [data-portaless-volume]")).toHaveCount(0);
  await expect(page.locator("header.site-header a.header-icon-btn[href='/shop/']")).toHaveCount(0);
});

test("el selector de idioma es un control accionable, alineado a la derecha (en el home)", async ({ page }) => {
  // El switcher vive donde hay una version REAL en el otro locale: el home.
  await page.goto("/");

  await page.locator("header.site-header [data-header-more-toggle]").click();
  // Vive en el grupo derecho del header, dentro del popover "...".
  const lang = page.locator("header.site-header .header-right a.header-lang");
  await expect(lang).toBeVisible();
  await expect(lang).toHaveAttribute("hreflang", "es");
  await expect(lang).toHaveAttribute("href", /\/es\/$/);

  await expect(lang.locator(".header-popover-ico svg")).toHaveCount(1);
  await expect(lang.locator(".header-popover-txt")).toHaveText("Español");

  // El grupo derecho arranca a la derecha de la marca/titulo en .header-left.
  const brandBox = await page.locator("header.site-header .brand.nav-home").boundingBox();
  const langBox = await lang.boundingBox();
  expect(langBox!.x).toBeGreaterThan(brandBox!.x);
});

test("en una pagina no localizada: sin switcher, con el aviso de idioma honesto (sin link a otro sitio)", async ({ page }) => {
  // La bio no tiene version en otro idioma: en vez de un icono que lleva al
  // home a ciegas, va el aviso (patron Airbnb). No enlaza a otro sitio: la
  // traduccion real de una pagina es su version en el otro locale.
  await page.goto(BIO_URL);

  await expect(page.locator("header.site-header .header-right a.header-lang")).toHaveCount(0);
  const notice = page.locator("header.site-header .header-lang-notice");
  await expect(notice).toBeVisible();
  await expect(notice.locator(".header-lang-notice-txt")).toHaveText(
    "Esta página solo está disponible en un idioma."
  );
  // Sin CTA: no hay una version de ESTA pagina en otro idioma que ofrecer.
  await expect(notice.locator(".header-lang-notice-link")).toHaveCount(0);
  // No promete traduccion automatica.
  await expect(notice).not.toContainText("Traducir");
  await expect(notice).not.toContainText("Translate");
});

test("una pagina con traduccion: el switcher lleva a la MISMA pagina en el otro idioma", async ({ page }) => {
  // La primaria (espanol) vive en /pages/ejemplo-atomic-elements/ y su ingles
  // en /en/pages/... -- el idioma de autoria es la ruta principal, sin prefijo.
  await page.goto("/pages/ejemplo-atomic-elements/");

  await page.locator("header.site-header [data-header-more-toggle]").click();
  const pill = page.locator("header.site-header .header-right a.header-lang");
  await expect(pill).toHaveAttribute("href", /\/en\/pages\/ejemplo-atomic-elements\/$/);
  await expect(pill).toHaveAttribute("hreflang", "en");
  // Sin aviso: hay traduccion real.
  await expect(page.locator("header.site-header .header-lang-notice")).toHaveCount(0);

  // Y la version en ingles vuelve a la espanola.
  await page.goto("/en/pages/ejemplo-atomic-elements/");
  await page.locator("header.site-header [data-header-more-toggle]").click();
  await expect(page.locator("header.site-header .header-right a.header-lang")).toHaveAttribute(
    "href",
    /\/pages\/ejemplo-atomic-elements\/$/
  );
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
});

test("beta es bilingue: el switcher lleva a la MISMA pagina en el otro idioma", async ({ page }) => {
  await page.goto("/es/beta/");
  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  await expect(page.locator("h1")).toContainText("Sitios verificables");
  await page.locator("header.site-header [data-header-more-toggle]").click();
  await expect(page.locator("header.site-header .header-right a.header-lang")).toHaveAttribute(
    "href",
    /\/beta\/$/
  );

  await page.goto("/beta/");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator("h1")).toContainText("Verifiable sites");
  await page.locator("header.site-header [data-header-more-toggle]").click();
  await expect(page.locator("header.site-header .header-right a.header-lang")).toHaveAttribute(
    "href",
    /\/es\/beta\/$/
  );
});

test("proyecciones es bilingue: el switcher lleva a la MISMA pagina en el otro idioma", async ({ page }) => {
  await page.goto("/es/projections/");
  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  await expect(page.locator("h1")).toContainText("Un canon, cinco proyecciones");
  await page.locator("header.site-header [data-header-more-toggle]").click();
  await expect(page.locator("header.site-header .header-right a.header-lang")).toHaveAttribute(
    "href",
    /\/projections\/$/
  );

  await page.goto("/projections/");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator("h1")).toContainText("One canon, five projections");
  await page.locator("header.site-header [data-header-more-toggle]").click();
  await expect(page.locator("header.site-header .header-right a.header-lang")).toHaveAttribute(
    "href",
    /\/es\/projections\/$/
  );
});

test("Atomic Icons Responsive: el control de video acompaña al contenido, no al header", async ({ page }) => {
  await page.goto("/pages/lanzamiento/");

  await expect(page.locator("header.site-header [data-portaless-volume]")).toHaveCount(0);
  await expect(page.locator("main [data-portaless-volume]")).toBeVisible();
  await page.locator("header.site-header [data-header-more-toggle]").click();
  await expect(page.locator("header.site-header [data-portaless-share]")).toBeVisible();
});

test("Atomic Icons Responsive: enlace de shop acompaña al contenido, no al header", async ({ page }) => {
  await page.goto("/pages/link-in-bio/");

  const cart = page.locator("main a.page-context-action[href='/shop/']");
  await expect(cart).toBeVisible();
  await expect(cart).toHaveAttribute("aria-label", "Ir a la tienda");
  await page.locator("header.site-header [data-header-more-toggle]").click();
  await expect(page.locator("header.site-header [data-portaless-share]")).toBeVisible();
});

test("Atomic Icons Responsive: enlace de mapa acompaña al contenido, no al header", async ({ page }) => {
  await page.goto("/pages/ejemplo-atomic-elements/");

  const dir = page.locator("main a.page-context-action[href='#ae-map']");
  await expect(dir).toBeVisible();
  await expect(dir).toHaveAttribute("aria-label", "Cómo llegar");
  await page.locator("header.site-header [data-header-more-toggle]").click();
  await expect(page.locator("header.site-header [data-portaless-share]")).toBeVisible();
});

test("footer del ecosistema: TrustScore · Explore · Powered by Portaless", async ({ page }) => {
  await page.goto(BIO_URL);

  const footer = page.locator("footer.site-footer");
  await expect(footer.getByRole("link", { name: "TrustScore" })).toHaveAttribute("href", /\/trust\/$/);
  // El footer esta i18n: en una pagina es el label es "Explorar" (igual que el
  // header), en una en es "Explore". El href es el contrato estable.
  await expect(footer.getByRole("link", { name: /^(Explore|Explorar)$/ })).toHaveAttribute("href", /\/explore\/$/);
  await expect(footer.getByRole("link", { name: "Powered by Portaless" })).toHaveAttribute("href", /github\.com/);
  await expect(footer).toContainText("Open Source, Modular, Agent-Ready & Zero-Hosting");
});

test("el TrustScore queda en el footer y el header respeta el inventario móvil", async ({ page }) => {
  await page.goto(BIO_URL);

  await expect(page.locator("header.site-header .header-trust")).toHaveCount(0);
  await expect(page.locator("footer.site-footer a[href='/trust/']")).toBeVisible();
  await page.locator("header.site-header [data-header-more-toggle]").click();
  await expect(page.locator("header.site-header [data-portaless-share]")).toBeVisible();
});

test("Explore existe y lista paginas publicadas (sin links rotos)", async ({ page }) => {
  await page.goto("/explore/");

  await expect(page.getByRole("heading", { level: 1, name: "Explore" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Nora Vega/ })).toBeVisible();
  // Explore esta localizado (/explore/ en, /es/explore/ es): el label del
  // TrustScore cambia con el locale, asi que el test no fija uno solo.
  await expect(
    page.getByRole("link", { name: /TrustScore (de este sitio|of this site)/ })
  ).toBeVisible();
});

// Fase 12 (§2): la superficie publica /trust/default no muestra valores
// fabricados. El resumen son conteos reales del snapshot o "Sin datos".
test("/trust/default renderiza el resumen real y no contiene '92'", async ({ page }) => {
  await page.goto("/trust/default");

  await expect(page.getByRole("heading", { level: 1, name: "Site Trust Score" })).toBeVisible();
  await expect(page.locator(".st-source-section").first()).toBeVisible();

  const body = await page.locator("body").innerText();
  expect(body).not.toContain("92");
  expect(body).not.toContain("32K+");
  expect(body).not.toContain("Sin disputas");
  expect(body).not.toContain("canónica");
});
