// Fase 3 -- redirects de una URL legada, POR FILA del mapa (LEGACY_ROUTES en
// src/lib/routes.ts). Dos capas:
//   estatica : el build Astro emite paginas meta-refresh con canonical
//              (dist/paginas/<slug>/index.html) -- lo unico posible en GitHub
//              Pages.
//   runtime  : 301 real en functions/_middleware.js; el mismo middleware corre
//              en self-host (server/node-runtime.mjs), asi que este test arranca
//              el runtime REAL con una dist plantilla de 404 y pega cada fila.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { applySchema } from "../../scripts/setup.mjs";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSelfHostServer } from "../../server/node-runtime.mjs";
import { loadContentPages } from "../../src/lib/content-pages";
import { LEGACY_ROUTES, resolveLegacyRedirect, ROUTES } from "../../src/lib/routes";

const repo = resolve(__dirname, "../..");

// ---------------------------------------------------------------------------
// Runtime self-host: una fila por cada caso del mapa.
// ---------------------------------------------------------------------------
const cleanup: Array<() => void> = [];
let TEMPLATE: string;
let templateDir: string;
beforeAll(async () => {
  templateDir = mkdtempSync(join(tmpdir(), "portaless-redirects-"));
  TEMPLATE = join(templateDir, "template.db");
  await applySchema(TEMPLATE, { quiet: true });
});
afterAll(() => rmSync(templateDir, { recursive: true, force: true }));

async function boot() {
  const root = mkdtempSync(join(tmpdir(), "portaless-redirects-run-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));

  // El middleware REAL del repo (con la capa de redirects), en su LUGAR REAL:
  // el runtime hace load() por file y ejecuta el import de TS sin cache; los
  // imports relativos (../packages, ../src) resuelven contra el REPO.
  const functions = join(repo, "functions");

  const dist = join(root, "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "404.html"), "<h1>NOT-FOUND</h1>");
  mkdirSync(join(dist, "pages", "ejemplo-atomic-elements"), { recursive: true });
  writeFileSync(join(dist, "pages", "ejemplo-atomic-elements", "index.html"), "<h1>NEW-OK</h1>");

  const sqlitePath = join(root, "data", "db.sqlite");
  mkdirSync(join(root, "data"), { recursive: true });
  copyFileSync(TEMPLATE, sqlitePath);
  const server = await createSelfHostServer({
    rootDir: root,
    functionsDir: functions,
    staticDir: dist,
    env: { PORTALESS_SQLITE_PATH: sqlitePath },
  });
  await new Promise<void>((ok, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", ok); });
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  cleanup.push(() => server.close());
  return base;
}

// ---------------------------------------------------------------------------
// Cada fila del mapa: runtime 301 con query preservado.
// ---------------------------------------------------------------------------
const REDIRECT_CASES: Array<{ from: string; to: string }> = [
  { from: "/paginas/creator-demo/", to: "/pages/creator-demo/" },
  { from: "/es/paginas/bio/", to: "/es/pages/bio/" },
  { from: "/en/paginas/bio/", to: "/pages/bio/" },
  { from: "/tienda/", to: "/es/shop/" },
  { from: "/tienda/polera/", to: "/shop/polera/" },
  { from: "/en/tienda/", to: "/shop/" },
  { from: "/proyecciones/", to: "/es/projections/" },
  { from: "/en/proyecciones/", to: "/projections/" },
  { from: "/en/beta/", to: "/beta/" },
  { from: "/docs/start-in-10-minutes/", to: "/docs/first-steps/" },
  { from: "/docs/primos-pasos.md", to: "/docs/first-steps.md" },
];

describe("redirects runtime self-host (una fila por cada regla del mapa)", () => {
  let base: string;
  beforeAll(async () => { base = await boot(); });
  afterAll(() => { while (cleanup.length) cleanup.pop()!(); });

  for (const { from, to } of REDIRECT_CASES) {
    it(`301: ${from} -> ${to}`, async () => {
      const res = await fetch(`${base}${from}?ref=auditoria`, { redirect: "manual" });
      expect(res.status, `GET ${from}`).toBe(301);
      const location = new URL(res.headers.get("location")!, base);
      expect(location.pathname).toBe(to);
      expect(location.search, "query preservado").toBe("?ref=auditoria");
    });
  }

  it("las rutas nuevas responden 200 (o el contenido estatico que existe)", async () => {
    const res = await fetch(`${base}/pages/ejemplo-atomic-elements/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("NEW-OK");
  });

  it("una ruta desconocida NO se redirige (sin open redirect)", async () => {
    const res = await fetch(`${base}/paginas/../etc`);
    expect(res.status).toBe(404);
    expect((await res.text())).toContain("NOT-FOUND");
  });
});

// ---------------------------------------------------------------------------
// Build estatico: Astro emite las paginas meta-refresh con canonical por cada
// slug de contenido del build.
// ---------------------------------------------------------------------------
describe("redirects estaticos (dist/): meta-refresh con canonical", () => {
  it("las raices del sistema demo son archivos con URL RELATIVA (fuente en node_modules/@portaless/templates/demo/public/)", () => {
    for (const case_ of [
      { dir: join(repo, "node_modules", "@portaless", "templates", "demo", "public", "tienda"), dest: "../es/shop/" },
      { dir: join(repo, "node_modules", "@portaless", "templates", "demo", "public", "en", "tienda"), dest: "../../shop/" },
      { dir: join(repo, "node_modules", "@portaless", "templates", "demo", "public", "en", "beta"), dest: "../../beta/" },
      { dir: join(repo, "node_modules", "@portaless", "templates", "demo", "public", "proyecciones"), dest: "../es/projections/" },
      { dir: join(repo, "node_modules", "@portaless", "templates", "demo", "public", "en", "proyecciones"), dest: "../../projections/" },
    ]) {
      const src = readFileSync(join(case_.dir, "index.html"), "utf8");
      expect(src.toLowerCase()).toContain("http-equiv=\"refresh\"");
      expect(src, case_.dir).toContain(`url=${case_.dest}`);
    }
  });

  it.skipIf(!existsSync(join(repo, "dist", "paginas")))("cada slug de contenido tiene su redireccion emitida tras el build", () => {
    for (const page of loadContentPages("demo")) {
      const dir = join(repo, "dist", "paginas", page.slug);
      expect(resolveLegacyRedirect(`/paginas/${page.slug}/`)).toBe(`/pages/${page.slug}/`);
      const src = readFileSync(join(dir, "index.html"), "utf8");
      expect(src.toLowerCase()).toContain("http-equiv=\"refresh\"");
      expect(src.toLowerCase()).toContain(`url=${ROUTES.PAGES}/${page.slug}/`);
    }
  });
});

// ---------------------------------------------------------------------------
// v0.10.0 (Fase 1A — E4): Redirect manager DECLARATIVO (src/config/redirects.json,
// userOwnedPaths, carga opcional). Validacion estricta + middleware + guard satélite.
// ---------------------------------------------------------------------------
import {
  normalizeDeclaredRedirects,
  resolveDeclaredRedirect,
  loadDeclaredRedirects,
  resetDeclaredRedirectsCache,
  MAX_REDIRECT_CHAIN_HOPS,
  type DeclaredRedirect,
} from "../../src/lib/redirects-config";

describe("E4 — redirects declarativos: validacion estricta", () => {
  it("acepta rutas relativas seguras con codigo permitido (301 por defecto)", () => {
    const { redirects, problems } = normalizeDeclaredRedirects({
      redirects: [
        { from: "/viejo/", to: "/blog/nuevo/" },
        { from: "/otro", to: "/destino", code: 308 },
      ],
    });
    expect(problems).toEqual([]);
    expect(redirects).toEqual([
      { from: "/viejo", to: "/blog/nuevo/", code: 301 },
      { from: "/otro", to: "/destino", code: 308 },
    ]);
  });

  it("BLOQUEA open redirects hacia protocolos/origenes no relativos", () => {
    const { redirects, problems } = normalizeDeclaredRedirects({
      redirects: [
        { from: "/a", to: "https://evil.com/x" },
        { from: "/b", to: "//evil.com/x" },
        { from: "/c", to: "javascript:alert(1)" },
        { from: "/d", to: "/../fuera" },
        { from: "sin-slash", to: "/ok/" },
      ],
    });
    expect(redirects).toEqual([]);
    expect(problems.length).toBe(5);
  });

  it("rechaza codigos no permitidos y self-redirects", () => {
    const { redirects, problems } = normalizeDeclaredRedirects({
      redirects: [
        { from: "/a", to: "/b", code: 410 },
        { from: "/c", to: "/c/" },
      ],
    });
    expect(redirects).toEqual([]);
    expect(problems.some((p) => p.includes("codigo"))).toBe(true);
    expect(problems.some((p) => p.includes("self-redirect"))).toBe(true);
  });

  it("detecta bucles (A -> B -> A) y elimina las reglas del ciclo", () => {
    const { redirects, problems } = normalizeDeclaredRedirects({
      redirects: [
        { from: "/a", to: "/b" },
        { from: "/b", to: "/a" },
        { from: "/ok", to: "/destino" },
      ],
    });
    expect(redirects).toEqual([{ from: "/ok", to: "/destino", code: 301 }]);
    expect(problems.some((p) => p.includes("bucle"))).toBe(true);
  });

  it(`detecta cadenas de mas de ${MAX_REDIRECT_CHAIN_HOPS} saltos`, () => {
    const long: DeclaredRedirect[] = [];
    for (let i = 0; i <= MAX_REDIRECT_CHAIN_HOPS + 2; i++) long.push({ from: `/p${i}`, to: `/p${i + 1}`, code: 301 });
    const { problems } = normalizeDeclaredRedirects({ redirects: long });
    expect(problems.some((p) => p.includes("cadena demasiado larga"))).toBe(true);
  });

  it("carga opcional: sin archivo (satelite) o JSON invalido => vacio, sin lanzar", async () => {
    resetDeclaredRedirectsCache();
    const prev = process.env.PORTALESS_REDIRECTS_CONFIG;
    process.env.PORTALESS_REDIRECTS_CONFIG = join(templateDir, "no-existe.json");
    try {
      const empty = await loadDeclaredRedirects();
      expect(empty.redirects).toEqual([]);
      expect(empty.problems).toEqual([]);
    } finally {
      if (prev === undefined) delete process.env.PORTALESS_REDIRECTS_CONFIG;
      else process.env.PORTALESS_REDIRECTS_CONFIG = prev;
      resetDeclaredRedirectsCache();
    }
  });

  it("resolveDeclaredRedirect: match exacto y tolerante a trailing slash, query aparte", () => {
    const rules = normalizeDeclaredRedirects({
      redirects: [{ from: "/post-viejo/", to: "/blog/nuevo/", code: 302 }],
    }).redirects;
    expect(resolveDeclaredRedirect("/post-viejo", rules)).toEqual({ to: "/blog/nuevo/", code: 302 });
    expect(resolveDeclaredRedirect("/post-viejo/", rules)).toEqual({ to: "/blog/nuevo/", code: 302 });
    expect(resolveDeclaredRedirect("/otra-cosa", rules)).toBeNull();
  });
});

describe("E4 — redirects declarativos: middleware Modo Nodo (status real)", () => {
  let declaredBase: string;
  let fixtureFile: string;
  beforeAll(async () => {
    fixtureFile = join(templateDir, "declared-redirects.json");
    writeFileSync(
      fixtureFile,
      JSON.stringify({
        redirects: [
          { from: "/post-viejo/", to: "/blog/welcome/", code: 301 },
          { from: "/anuncio-2024/", to: "/blog/welcome/", code: 302 },
        ],
      }),
      "utf8",
    );
    process.env.PORTALESS_REDIRECTS_CONFIG = fixtureFile;
    declaredBase = await boot();
  });
  afterAll(() => {
    delete process.env.PORTALESS_REDIRECTS_CONFIG;
  });

  it("301 declarado con query preservado y location relativo", async () => {
    const res = await fetch(`${declaredBase}/post-viejo/?ref=auditoria`, { redirect: "manual" });
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/blog/welcome/?ref=auditoria");
  });

  it("302 declarado se aplica con su status exacto", async () => {
    const res = await fetch(`${declaredBase}/anuncio-2024/`, { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/blog/welcome/");
  });

  it("sin regla declarada: la ruta sigue su curso (404 del dist plantilla)", async () => {
    const res = await fetch(`${declaredBase}/no-declarado/`);
    expect(res.status).toBe(404);
  });

  it("el mapa fijo legado sigue funcionando junto al declarado", async () => {
    const res = await fetch(`${declaredBase}/paginas/creator-demo/`, { redirect: "manual" });
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/pages/creator-demo/");
  });
});

describe("E4 — guardia satélite: carga opcional del archivo de redirects", () => {
  it("ningun archivo de src/ importa estaticamente (literal) src/config/redirects.json", () => {
    // Solo se permite import.meta.glob (resuelto en build, con fallback);
    // un import estatico literal romperia UNRESOLVED_IMPORT en satélites.
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(astro|ts|mjs|js|tsx)$/.test(entry.name)) {
          const src = readFileSync(full, "utf8").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
          const re = /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)["']([^"']*config\/redirects\.json)["']/;
          const m = src.match(re);
          if (m) offenders.push(`${full}: ${m[1]}`);
        }
      }
    };
    walk(join(repo, "src"));
    walk(join(repo, "functions"));
    expect(offenders, `Imports estaticos literales prohibidos de redirects.json:\n${offenders.join("\n")}`).toEqual([]);
  });

  it("src/config/redirects.json esta registrado como userOwnedPaths del core-manifest", () => {
    const manifest = JSON.parse(readFileSync(join(repo, "core-manifest.json"), "utf8"));
    expect((manifest.userOwnedPaths ?? []).some((p: string) => p === "src/config/redirects.json")).toBe(true);
  });
});
