// functions/pages/[slug].js — Phase 0.5: servir /pages/<slug> desde
// la base al instante. Cubre: hit en la base -> 200 HTML con title,
// contenido renderizado, tokens del skin y canonical; miss -> delega al
// build estatico via context.next(); layout corrupto (tipo de elemento
// desconocido, version mala) -> next() en vez de 500 en una pagina
// publica; error de lectura de la base -> next().

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applySchema } from "../../scripts/setup.mjs";
import { createPageStore } from "../../packages/visual-elements/src/persistence/store-factory";
import { onRequestGet } from "../../functions/pages/[slug].js";
import type { PageLayout } from "../../packages/visual-elements/src/types";

const tmp = mkdtempSync(join(tmpdir(), "portaless-paginas-route-"));
const DB = join(tmp, "portaless.db");
const env = { PORTALESS_SQLITE_PATH: DB, PORTALESS_PUBLIC_URL: "http://x.test" };

beforeAll(async () => {
  await applySchema(DB, { quiet: true });
  const store = await createPageStore(env);
  await store.save({
    version: "0.1",
    slug: "desde-la-base",
    title: "Pagina Desde La Base",
    description: "Descripcion dinamica",
    root: [
      { id: "n1", type: "Heading", props: { text: "Hola runtime", level: "h1", align: "center" } },
      { id: "n2", type: "Paragraph", props: { text: "Contenido servido desde la tabla pages." } },
    ],
  } as unknown as PageLayout);
  await store.save({
    version: "0.1",
    slug: "pagina-con-tema",
    title: "Pagina Con Tema",
    theme: "2pac-dark",
    root: [{ id: "n1", type: "Paragraph", props: { text: "Tema aplicado en runtime." } }],
  } as unknown as PageLayout);
  await store.save({
    version: "0.1",
    slug: "secreto-draft-runtime",
    title: "MARCADOR-BORRADOR-PRIVADO",
    status: "draft",
    root: [{ id: "secret", type: "Paragraph", props: { text: "CUERPO-BORRADOR-PRIVADO" } }],
  } as unknown as PageLayout);
  await store.save({
    version: "0.1",
    slug: "secreto-private-runtime",
    title: "MARCADOR-PRIVADO-PRIVADO",
    status: "private",
    root: [{ id: "secret", type: "Paragraph", props: { text: "CUERPO-PRIVADO-PRIVADO" } }],
  } as unknown as PageLayout);
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function ctx(slug: string, options: { env?: Record<string, unknown>; nextBody?: string } = {}) {
  let nextCalled = 0;
  const context = {
    request: new Request(`http://x.test/pages/${slug}`),
    env: options.env ?? env,
    params: { slug },
    data: {},
    next: async () => {
      nextCalled += 1;
      return new Response(options.nextBody ?? "STATIC-FALLBACK", { status: 404 });
    },
  } as any;
  return { context, nextCalls: () => nextCalled };
}

describe("GET /pages/:slug (runtime dinamico)", () => {
  it("hit en la base: 200 HTML con title, contenido y tokens del skin", async () => {
    const { context } = ctx("desde-la-base");
    const res = await onRequestGet(context);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("<title>Pagina Desde La Base</title>");
    expect(html).toContain("Hola runtime");
    expect(html).toContain("Contenido servido desde la tabla pages.");
    expect(html).toContain('class="ae-page"');
    expect(html).toContain('href="/api/site-skin"');
    expect(html).not.toMatch(/<style\b/i);
    expect(html).toContain('href="/api/core-styles.css"');
    const { onRequestGet: stylesGet } = await import("../../functions/api/core-styles.css.js");
    const stylesheet = await stylesGet();
    expect(stylesheet.headers.get("content-type")).toContain("text/css");
    expect(await stylesheet.text()).toMatch(/--accent:\s*#C5D86D/);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
    const { onRequestGet: schemaGet } = await import("../../functions/api/page-schema.json.js");
    const schema = await schemaGet({ env, request: new Request("http://x.test/api/page-schema.json?slug=desde-la-base") });
    expect(schema.status).toBe(200);
    expect((await schema.json()).name).toBe("Pagina Desde La Base");
    expect(html).toContain('rel="canonical" href="http://x.test/pages/desde-la-base"');
    expect(html).toContain("application/ld+json");
  });

  it("el shell runtime trae el header/footer del ecosistema y el listener de compartir", async () => {
    // Paridad con lo que emite el build estatico (BaseLayout/Header/
    // Footer): la pagina servida desde la base no puede tener otro
    // header ni otro footer que la estatica.
    const { context } = ctx("desde-la-base");
    const html = await (await onRequestGet(context)).text();

    expect(html).toContain(">Publicaciones<");
    expect(html).not.toMatch(/>Blog</);
    expect(html).toContain(">TrustScore<");
    expect(html).toContain(">Explorar<"); // footer i18n: SITE_LANG=es
    expect(html).toContain("Powered by Portaless");
    expect(html).not.toContain("Hecho con");
    expect(html).toContain('/portaless-shell.js');
    expect(html).toContain('/portaless-theme-init.js');
    expect(html).toContain('lang="es"');
    // pagina sin theme: el tag <html> nunca lleva el atributo del tema por
    // pagina. (El string "data-theme-pack" SI aparece en el documento: el shell
    // inlinea global.css, que tiene selectores [data-theme-pack="..."]; lo que
    // se verifica es el atributo, no la subcadena.)
    expect(html).toMatch(/<html lang="es">/);
    expect(html).not.toMatch(/<html[^>]*data-theme-pack/);
  });

  it("pagina con theme: variables inline en <html> y nunca como regla de hoja", async () => {
    const { context } = ctx("pagina-con-tema");
    const html = await (await onRequestGet(context)).text();

    // Estilo inline en la propia etiqueta <html>: gana a cualquier regla
    // de hoja (global.css y su @media oscuro se cargan despues en este
    // shell), sin depender de orden ni de !important.
    expect(html).toMatch(
      /<html lang="es" data-theme-pack="2pac-dark" style="[^"]*--accent:#F05D23[^"]*--bg:#14100C/
    );
    expect(html).not.toContain(":root[data-theme-pack]");
  });

  it("miss en la base: delega al build estatico con next()", async () => {
    const { context, nextCalls } = ctx("no-existe");
    const res = await onRequestGet(context);
    expect(nextCalls()).toBe(1);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("STATIC-FALLBACK");
  });

  it("layout corrupto en DB configurada: 503 no-store, nunca fallback al HTML estatico", async () => {
    // Escritura cruda: los stores validan al guardar (save lanza), este
    // caso simula una fila legacy/hand-crafted con elemento desconocido.
    const { default: Database } = await import("better-sqlite3");
    const db = new Database(DB);
    db.prepare("INSERT OR REPLACE INTO pages (slug, layout_json, updated_at) VALUES (?, ?, datetime('now'))").run(
      "corrupta",
      JSON.stringify({ version: "0.1", slug: "corrupta", title: "Corrupta", root: [{ id: "x", type: "ElementoInventado", props: {} }] })
    );
    db.close();

    const { context, nextCalls } = ctx("corrupta");
    const res = await onRequestGet(context);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(nextCalls()).toBe(0);
    expect(await res.text()).not.toContain("ElementoInventado");

    const store = await createPageStore(env);
    await store.remove("corrupta");
  });

  it.each([
    ["secreto-draft-runtime", "MARCADOR-BORRADOR-PRIVADO", "CUERPO-BORRADOR-PRIVADO"],
    ["secreto-private-runtime", "MARCADOR-PRIVADO-PRIVADO", "CUERPO-PRIVADO-PRIVADO"],
  ])("draft/private %s -> 404 sin contenido y sin fallback estatico", async (slug, titleMarker, bodyMarker) => {
    const { context, nextCalls } = ctx(slug);
    const res = await onRequestGet(context);
    const body = await res.text();
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(body).not.toContain(titleMarker);
    expect(body).not.toContain(bodyMarker);
    expect(nextCalls()).toBe(0); // no servir HTML estatico viejo despues de denegar
  });

  it("slug con traversal no toca la base: next()", async () => {
    const { context, nextCalls } = ctx("../etc");
    const res = await onRequestGet(context);
    expect(nextCalls()).toBe(1);
    expect(await res.text()).toBe("STATIC-FALLBACK");
  });

  it("si la DB configurada falla, 503 no-store sin fallback a una proyeccion vieja", async () => {
    const brokenEnv = { PORTALESS_SQLITE_PATH: join(tmp, "no", "mkdirs", "x.db") };
    const { context, nextCalls } = ctx("cualquiera", { env: brokenEnv });
    const res = await onRequestGet(context);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(nextCalls()).toBe(0);
  });

  it("sin configuracion de DB (deploy estatico) delega al HTML del build", async () => {
    const { context, nextCalls } = ctx("cualquiera", { env: {} });
    const res = await onRequestGet(context);
    expect(res.status).toBe(404);
    expect(nextCalls()).toBe(1);
    expect(await res.text()).toBe("STATIC-FALLBACK");
  });
});
