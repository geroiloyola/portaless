// Barrido del sitio ESTATICO construido con la BASE de produccion
// (PORTALESS_BASE_PATH=/portaless/) en AMBOS perfiles:
//   - demo: todas las paginas demo, docs, ES, beta, shop, projections y redirects
//   - starter: perfil limpio por defecto, sin demo/docs/ES/beta/shop/projections
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseFrontmatterDocument } from "../../src/lib/admin/frontmatter";

const root = resolve(__dirname, "../..");
const BASE = "/portaless/";
const OUT_DEMO = "dist-sweep-demo";
const OUT_STARTER = "dist-sweep-starter";
const distDemo = join(root, OUT_DEMO);
const distStarter = join(root, OUT_STARTER);

const LEGACY = /(^|\/)\/(paginas|tienda|proyecciones)(?=[/"'`)\s.:;,]|$)/;
const SKIP_PREFIXES = ["/.well-known/", "/ap/", "/api/", "/admin", "/images/", "/healthz"];
const EXTERNAL = /^(https?:|mailto:|tel:|#|data:|javascript:|\/\/)/;

interface Page {
  file: string;
  urlPath: string;
  html: string;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry.startsWith(".")) continue;
    const p = join(dir, entry);
    statSync(p).isDirectory() ? walk(p, out) : out.push(p);
  }
  return out;
}

function urlPathOf(distDir: string, file: string): string {
  let rel = "/" + relative(distDir, file).split("\\").join("/");
  if (rel.endsWith("/index.html")) rel = rel.slice(0, -"index.html".length);
  return `${BASE.replace(/\/$/, "")}${rel}`;
}

function resolveAsset(distDir: string, targetPath: string): string | null {
  let local = targetPath.split("#")[0].split("?")[0];
  if (!local.startsWith(BASE.replace(/\/$/, "") + "/") && local !== BASE.replace(/\/$/, "")) return null;
  local = local.slice(BASE.replace(/\/$/, "").length) || "/";
  const candidates = [
    join(distDir, local),
    join(distDir, local, "index.html"),
    join(distDir, `${local}.html`),
  ];
  for (const c of candidates) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

function hrefs(html: string): string[] {
  return [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
}

function metaUrls(html: string): string[] {
  return [...html.matchAll(/http-equiv="refresh"\s+content="0;url=([^"]*)"/gi)].map((m) => m[1]);
}

function loadPages(distDir: string): Page[] {
  return walk(distDir)
    .filter((f) => f.endsWith(".html"))
    .map((file) => ({ file, urlPath: urlPathOf(distDir, file), html: readFileSync(file, "utf8") }));
}

function assertNoInlineScriptsOrHandlers(pages: Page[]): void {
  const inlineScriptOffenders: string[] = [];
  const inlineHandlerOffenders: string[] = [];
  const scriptTagRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  const inlineHandlerRe = /\s+on(click|change|submit|load|error|input|keydown|keyup|focus|blur)\s*=/i;

  for (const page of pages) {
    let m: RegExpExecArray | null;
    scriptTagRe.lastIndex = 0;
    while ((m = scriptTagRe.exec(page.html)) !== null) {
      const attrs = m[1] || "";
      const body = (m[2] || "").trim();
      const hasSrc = /\bsrc\s*=/i.test(attrs);
      const isDataJson = /\btype\s*=\s*["']application\/(ld\+)?json["']/i.test(attrs);
      if (!hasSrc && !isDataJson && body.length > 0) {
        inlineScriptOffenders.push(`${page.urlPath}: ${body.slice(0, 80)}`);
      }
    }
    // Strip JSON/JSON-LD script bodies before checking HTML attributes for inline handlers
    const htmlWithoutDataScripts = page.html.replace(
      /<script\b[^>]*type\s*=\s*["']application\/(ld\+)?json["'][^>]*>[\s\S]*?<\/script>/gi,
      ""
    );
    if (inlineHandlerRe.test(htmlWithoutDataScripts)) {
      inlineHandlerOffenders.push(page.urlPath);
    }
  }

  expect(inlineScriptOffenders, `scripts inline ejecutables encontrados:\n${inlineScriptOffenders.slice(0, 20).join("\n")}`).toEqual([]);
  expect(inlineHandlerOffenders, `handlers inline on*= encontrados:\n${inlineHandlerOffenders.slice(0, 20).join("\n")}`).toEqual([]);
}

function assertCleanLinks(distDir: string, pages: Page[]): void {
  const legacyOffenders: string[] = [];
  const broken: string[] = [];
  const metaOffenders: string[] = [];
  const baseNoSlash = BASE.replace(/\/$/, "");

  for (const page of pages) {
    for (const href of [...hrefs(page.html), ...metaUrls(page.html)]) {
      if (LEGACY.test(href)) legacyOffenders.push(`${page.urlPath} -> ${href}`);
    }
    for (const href of hrefs(page.html)) {
      if (EXTERNAL.test(href)) continue;
      if (!href.startsWith(baseNoSlash)) continue;
      const local = href.slice(baseNoSlash.length) || "/";
      if (SKIP_PREFIXES.some((p) => local.startsWith(p))) continue;
      if (!resolveAsset(distDir, href)) broken.push(`${page.urlPath} -> ${href}`);
    }
    for (const target of metaUrls(page.html)) {
      if (EXTERNAL.test(target)) continue;
      const resolved = new URL(target, `https://x${page.urlPath}`).pathname;
      if (resolved === page.urlPath) metaOffenders.push(`${page.urlPath}: se redirige a si misma (${target})`);
      else if (!resolveAsset(distDir, resolved)) metaOffenders.push(`${page.urlPath} -> ${target} (${resolved} no existe)`);
    }
  }

  expect(legacyOffenders, `rutas legadas servidas:\n${legacyOffenders.slice(0, 20).join("\n")}`).toEqual([]);
  expect([...new Set(broken)], `enlaces internos rotos:\n${broken.slice(0, 20).join("\n")}`).toEqual([]);
  expect(metaOffenders, `meta-refresh relativo mal resuelto:\n${metaOffenders.join("\n")}`).toEqual([]);
  assertNoInlineScriptsOrHandlers(pages);
}

const hasDemoFixtures =
  existsSync(join(root, "docs/first-steps.md")) &&
  existsSync(join(root, "docs/VISION.md"));

let demoPages: Page[] = [];
let starterPages: Page[] = [];

beforeAll(() => {
  if (hasDemoFixtures) {
    execFileSync("npm", ["run", "build"], {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        PORTALESS_BASE_PATH: BASE,
        PORTALESS_OUT_DIR: OUT_DEMO,
        PORTALESS_SITE_PROFILE: "demo",
      },
      stdio: "pipe",
    });
    demoPages = loadPages(distDemo);
  }

  execFileSync("npm", ["run", "build"], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      PORTALESS_BASE_PATH: BASE,
      PORTALESS_OUT_DIR: OUT_STARTER,
      PORTALESS_SITE_PROFILE: "starter",
    },
    stdio: "pipe",
  });
  starterPages = loadPages(distStarter);
}, 180_000);

afterAll(() => {
  rmSync(distDemo, { recursive: true, force: true });
  rmSync(distStarter, { recursive: true, force: true });
});

describe.skipIf(!hasDemoFixtures)("barrido del estatico con base /portaless/ (perfil demo)", () => {
  it("el build demo produjo paginas completas y sin enlaces rotos", () => {
    expect(demoPages.length).toBeGreaterThan(50);
    assertCleanLinks(distDemo, demoPages);
  });

  it("el JSON-LD de las paginas de contenido lleva el base", () => {
    const offenders: string[] = [];
    const baseNoSlash = BASE.replace(/\/$/, "");
    for (const page of demoPages) {
      const m = page.html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
      if (!m) continue;
      const ld = JSON.parse(m[1]);
      const graph = (ld["@graph"] ?? []) as Array<Record<string, unknown>>;
      for (const item of graph) {
        for (const value of [item.url, item["@id"]].filter(Boolean) as string[]) {
          if (!value.startsWith("https://")) continue;
          const p = new URL(value).pathname;
          if (p !== baseNoSlash && !p.startsWith(`${baseNoSlash}/`)) {
            offenders.push(`${page.urlPath}: ${value}`);
          }
        }
      }
    }
    expect([...new Set(offenders)], `JSON-LD sin base:\n${offenders.slice(0, 10).join("\n")}`).toEqual([]);
  });

  it("las tarjetas de Explore apuntan a /portaless/pages/<slug>/ (no a /pages//)", () => {
    for (const p of ["/portaless/explore/", "/portaless/es/explore/"]) {
      const page = demoPages.find((item) => item.urlPath === p);
      expect(page, p).toBeTruthy();
      const cards = hrefs(page!.html).filter((h) => h.includes("/pages/") || h.includes("/paginas"));
      expect(cards.length, p).toBeGreaterThan(0);
      for (const c of cards) {
        expect(c, `${p} -> ${c}`).toMatch(/^\/portaless\/pages\/[a-z0-9-]+\/$/);
      }
    }
  });
});

function listExpectedStarterPosts(nowMs = Date.now()): {
  publishedSlugs: string[];
  excludedSlugs: string[];
} {
  const postsDir = join(root, "site-profiles/starter/posts");
  if (!existsSync(postsDir)) return { publishedSlugs: [], excludedSlugs: [] };

  const publishedSlugs: string[] = [];
  const excludedSlugs: string[] = [];
  for (const file of walk(postsDir)) {
    const name = relative(postsDir, file).split("\\").join("/");
    const baseName = name.split("/").pop() ?? "";
    if (baseName.startsWith("_") || !/\.(md|mdx)$/i.test(baseName)) continue;
    const slug = name.replace(/\.(md|mdx)$/i, "").toLowerCase();
    const { fields } = parseFrontmatterDocument(readFileSync(file, "utf8"));
    const isDraft = fields.draft === true || fields.status === "draft";
    const isPrivate = fields.private === true;
    let isFutureScheduled = false;
    if (fields.publishAt !== undefined && fields.publishAt !== null && String(fields.publishAt).trim() !== "") {
      const ts = Date.parse(String(fields.publishAt));
      isFutureScheduled = !Number.isFinite(ts) || ts > nowMs;
    }
    if (isDraft || isPrivate || isFutureScheduled) {
      excludedSlugs.push(slug);
    } else {
      publishedSlugs.push(slug);
    }
  }
  return {
    publishedSlugs: publishedSlugs.sort(),
    excludedSlugs: excludedSlugs.sort(),
  };
}

function listExpectedStarterPages(nowMs = Date.now()): {
  publishedSlugs: string[];
  excludedSlugs: string[];
} {
  const pagesDir = join(root, "site-profiles/starter/pages");
  if (!existsSync(pagesDir)) return { publishedSlugs: [], excludedSlugs: [] };

  const publishedSlugs: string[] = [];
  const excludedSlugs: string[] = [];
  for (const entry of readdirSync(pagesDir)) {
    if (entry.startsWith("_") || !entry.endsWith(".json")) continue;
    const full = join(pagesDir, entry);
    if (!statSync(full).isFile()) continue;
    const fallbackSlug = entry.slice(0, -".json".length);
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(readFileSync(full, "utf8")) as Record<string, unknown>;
    } catch {
      continue;
    }
    const slug = typeof data.slug === "string" && data.slug.trim() ? data.slug.trim() : fallbackSlug;
    const isDraftOrPrivate =
      data.status === "draft" || data.status === "private" || data.private === true;
    let isFutureScheduled = false;
    if (typeof data.publishAt === "string" && data.publishAt.trim()) {
      const ts = Date.parse(data.publishAt);
      isFutureScheduled = !Number.isFinite(ts) || ts > nowMs;
    }
    if (isDraftOrPrivate || isFutureScheduled) {
      excludedSlugs.push(slug);
    } else {
      publishedSlugs.push(slug);
    }
  }
  return {
    publishedSlugs: publishedSlugs.sort(),
    excludedSlugs: excludedSlugs.sort(),
  };
}

describe("barrido del estatico con base /portaless/ (perfil starter por defecto)", () => {
  it("el build starter emite exactamente los posts y paginas publicados del perfil (fail-closed en borradores), 0 rutas demo y 0 scripts externos", () => {
    const baseNoSlash = BASE.replace(/\/$/, "");
    const nowMs = Date.now();
    expect(starterPages.length).toBeGreaterThan(20);
    assertCleanLinks(distStarter, starterPages);

    for (const forbidden of ["docs", "es", "beta", "projections", "shop", "tienda", "proyecciones", "en", "avatars", "demo-assets"]) {
      expect(existsSync(join(distStarter, forbidden)), `starter no debe emitir ${forbidden}`).toBe(false);
    }

    // Paginas dinamicas bajo /pages/ derivadas de site-profiles/starter/pages/*.json
    const { publishedSlugs: expectedPageSlugs, excludedSlugs: excludedPageSlugs } =
      listExpectedStarterPages(nowMs);
    const expectedPageUrls = expectedPageSlugs
      .map((slug) => `${baseNoSlash}/pages/${slug}/`)
      .sort();
    const starterContentPages = starterPages
      .filter((p) => p.urlPath.startsWith(`${baseNoSlash}/pages/`))
      .map((p) => p.urlPath)
      .sort();
    expect(starterContentPages).toEqual(expectedPageUrls);
    for (const draftSlug of excludedPageSlugs) {
      expect(starterContentPages).not.toContain(`${baseNoSlash}/pages/${draftSlug}/`);
    }

    // Posts dinamicos bajo /blog/ derivados de site-profiles/starter/posts/*.{md,mdx}
    const { publishedSlugs: expectedPostSlugs, excludedSlugs: excludedPostSlugs } =
      listExpectedStarterPosts(nowMs);
    const expectedPostUrls = expectedPostSlugs
      .map((slug) => `${baseNoSlash}/blog/${slug}/`)
      .sort();
    const starterBlogPosts = starterPages
      .filter((p) => p.urlPath.startsWith(`${baseNoSlash}/blog/`) && p.urlPath !== `${baseNoSlash}/blog/`)
      .map((p) => p.urlPath)
      .sort();
    expect(starterBlogPosts).toEqual(expectedPostUrls);
    for (const draftSlug of excludedPostSlugs) {
      expect(starterBlogPosts).not.toContain(`${baseNoSlash}/blog/${draftSlug}/`);
    }

    // Home y paginas starter sin scripts externos (CSP A-07); en core sin imagenes externas en home/starter-guide
    for (const urlPath of [`${baseNoSlash}/`, ...expectedPageUrls]) {
      const page = starterPages.find((p) => p.urlPath === urlPath);
      expect(page, urlPath).toBeTruthy();
      expect(page!.html).not.toMatch(/<script[^>]+src="https?:\/\//i);
      if (hasDemoFixtures && (urlPath === `${baseNoSlash}/` || urlPath === `${baseNoSlash}/pages/starter-guide/`)) {
        expect(page!.html).not.toMatch(/<img[^>]+src="https?:\/\//i);
      }
    }

    // /explore/ en starter usa "Pages" (no "Demo Pages") y enlaza a las paginas publicadas
    const explore = starterPages.find((p) => p.urlPath === `${baseNoSlash}/explore/`);
    expect(explore).toBeTruthy();
    for (const pageUrl of expectedPageUrls) {
      expect(explore!.html).toContain(pageUrl);
    }
    expect(explore!.html).not.toContain("Demo Pages");

    const sitemap = readFileSync(join(distStarter, "sitemap.xml"), "utf8");
    for (const postUrl of expectedPostUrls) {
      expect(sitemap).toContain(postUrl);
    }
    for (const pageUrl of expectedPageUrls) {
      expect(sitemap).toContain(pageUrl);
    }
    for (const draftSlug of excludedPostSlugs) {
      expect(sitemap).not.toContain(`${baseNoSlash}/blog/${draftSlug}/`);
    }
    expect(sitemap).not.toContain("/docs/");
    expect(sitemap).not.toContain("/es/");
    expect(sitemap).not.toContain("/beta/");
    expect(sitemap).not.toContain("/projections/");
    expect(sitemap).not.toContain("/shop/");

    const llms = readFileSync(join(distStarter, "llms.txt"), "utf8");
    for (const postSlug of expectedPostSlugs) {
      expect(llms).toContain(`${baseNoSlash}/blog/${postSlug}.md`);
    }
    for (const draftSlug of excludedPostSlugs) {
      expect(llms).not.toContain(`${baseNoSlash}/blog/${draftSlug}.md`);
    }
    expect(llms).not.toContain("/docs/");

    // Opcionalidad estricta (ENABLE_PROVENANCE_BADGE=false por defecto):
    // 0 nodos de SiteIdentityBadge ni rotulos de pubDate en posts/paginas de starter y demo.
    const verifyRoutes = [`${baseNoSlash}/verify-identity/`, `${baseNoSlash}/como-comprobarlo/`];
    for (const vRoute of verifyRoutes) {
      const vPage = starterPages.find((p) => p.urlPath === vRoute);
      expect(vPage, `starter debe emitir ${vRoute}`).toBeTruthy();
      expect(vPage!.html).toContain("data-verify-identity-page");
      expect(vPage!.html).not.toMatch(/<script[^>]+src="https?:\/\//i);
    }

    for (const list of [starterPages, demoPages]) {
      for (const p of list) {
        if (verifyRoutes.includes(p.urlPath)) continue;
        expect(p.html, `${p.urlPath} no debe inyectar sib-root con flag off`).not.toContain('class="sib-root"');
        expect(p.html, `${p.urlPath} no debe inyectar data-declared-pubdate-label con flag off`).not.toContain(
          "data-declared-pubdate-label"
        );
      }
    }
  });
});
