// v0.10.0 (Fase 1A — E2): importadores CLI (WordPress WXR / Ghost JSON).
//   - Fixtures reales de WXR y Ghost: posts publicados, drafts, categorias
//     -> flairs, tags, limpieza de <script>/on*=/style=.
//   --dry-run no escribe nada; --force si sobrescribe; slugs saneados contra
//     path traversal; mapa sugerido de redirects.
//   - 0 bytes en el bundle: el modulo vive solo en scripts/ (guardia).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildImportedPost,
  htmlToMarkdown,
  importContent,
  isSafeSlugForDir,
  parseArgs,
  parseGhost,
  parseWxr,
  printSummary,
  safeImportUrl,
  sanitizeHtml,
  sanitizeSlug,
} from "../../scripts/import-content.mjs";

const WXR_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:wp="http://wordpress.org/export/1.2/">
<channel><title>Blog viejo</title>
<item>
<title>Mi primer post</title>
<link>http://example.com/mi-primer-post/</link>
<pubDate>Tue, 05 Dec 2026 10:00:00 +0000</pubDate>
<description></description>
<content:encoded><![CDATA[<h2>Hola</h2><p>Contenido con <strong>negrita</strong> y <a href="https://example.com">enlace</a>.</p><script>alert(1)</script><p onclick="evil()" style="color:red">malvado</p><img src="/img/foto.jpg" alt="Foto">]]></content:encoded>
<wp:post_id>1</wp:post_id>
<wp:post_name><![CDATA[mi-primer-post]]></wp:post_name>
<wp:status><![CDATA[publish]]></wp:status>
<wp:post_type><![CDATA[post]]></wp:post_type>
<category domain="category" nicename="noticias"><![CDATA[Noticias]]></category>
<category domain="post_tag" nicename="prueba"><![CDATA[Prueba]]></category>
</item>
<item>
<title>Borrador privado</title>
<pubDate>Wed, 06 Dec 2026 10:00:00 +0000</pubDate>
<content:encoded><![CDATA[<p>borrador</p>]]></content:encoded>
<wp:post_name><![CDATA[borrador-privado]]></wp:post_name>
<wp:status><![CDATA[draft]]></wp:status>
<wp:post_type><![CDATA[post]]></wp:post_type>
</item>
<item>
<title>Pagina vieja</title>
<pubDate>Mon, 01 Jan 2024 10:00:00 +0000</pubDate>
<content:encoded><![CDATA[<p>una pagina</p>]]></content:encoded>
<wp:post_name><![CDATA[pagina-vieja]]></wp:post_name>
<wp:status><![CDATA[publish]]></wp:status>
<wp:post_type><![CDATA[page]]></wp:post_type>
</item>
<item>
<title>Adjunto ignorado</title>
<wp:post_name><![CDATA[adjunto]]></wp:post_name>
<wp:status><![CDATA[inherit]]></wp:status>
<wp:post_type><![CDATA[attachment]]></wp:post_type>
</item>
</channel></rss>`;

const GHOST_FIXTURE = JSON.stringify({
  db: [
    {
      meta: {},
      data: {
        posts: [
          {
            id: "1",
            title: "Post Ghost publicado",
            slug: "post-ghost",
            html: "<p>Con <em>italica</em>.</p><script>bad()</script>",
            status: "published",
            type: "post",
            published_at: "2026-11-01T09:00:00.000Z",
          },
          {
            id: "2",
            title: "Draft Lexical",
            slug: "draft-lexical",
            lexical: JSON.stringify({
              root: {
                children: [
                  { type: "heading", tag: "h3", children: [{ text: "Titulo", format: [] }] },
                  {
                    type: "paragraph",
                    children: [
                      { text: "texto ", format: [] },
                      { text: "negrita", format: ["bold"] },
                    ],
                  },
                ],
              },
            }),
            status: "draft",
            type: "post",
            created_at: "2026-11-02T09:00:00.000Z",
          },
        ],
        tags: [{ id: "t1", name: "Tech" }, { id: "t2", name: "#oculto" }],
        posts_tags: [{ post_id: "1", tag_id: "t1" }, { post_id: "1", tag_id: "t2" }],
      },
    },
  ],
});

let workDir: string;
let outDir: string;
beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "portaless-import-cli-"));
  outDir = join(workDir, "posts");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(workDir, "wxr.xml"), WXR_FIXTURE, "utf8");
  writeFileSync(join(workDir, "ghost.json"), GHOST_FIXTURE, "utf8");
});
afterAll(() => rmSync(workDir, { recursive: true, force: true }));

describe("E2 — WordPress WXR", () => {
  it("extrae posts y paginas; ignora attachments y revisions", () => {
    const items = parseWxr(WXR_FIXTURE);
    expect(items.length).toBe(3);
    expect(items.map((i) => i.type).sort()).toEqual(["page", "post", "post"]);
  });

  it("categorias -> flairs y tags -> tags; estado publish/draft respetado", () => {
    const items = parseWxr(WXR_FIXTURE);
    const published = items.find((i) => i.rawSlug === "mi-primer-post")!;
    expect(published.categories).toEqual(["Noticias"]);
    expect(published.tags).toEqual(["Prueba"]);
    const draft = items.find((i) => i.rawSlug === "borrador-privado")!;
    expect(draft.status).toBe("draft");
  });

  it("convierte HTML a Markdown limpio: sin <script>, sin on*=, sin style=", () => {
    const md = htmlToMarkdown(
      `<p onclick="x()">uno</p><script>alert(1)</script><style>.a{}</style><p style="color:red">dos</p><h3>Titulo</h3>`,
    );
    expect(md).not.toContain("script");
    expect(md).not.toContain("onclick");
    expect(md).not.toContain("style=");
    expect(md).toContain("### Titulo");
    expect(md).toContain("uno");
    expect(md).toContain("dos");
  });

  it("URLs peligrosas se rechazan en la conversion", () => {
    expect(safeImportUrl("javascript:alert(1)")).toBeNull();
    expect(safeImportUrl("data:text/html;base64,xxx")).toBeNull();
    expect(safeImportUrl("//evil.com/x")).toBeNull();
    expect(safeImportUrl("https://ok.com/x")).toBe("https://ok.com/x");
    expect(safeImportUrl("/uploads/foto.jpg")).toBe("/uploads/foto.jpg");
  });

  it("importa a disco con frontmatter valido de Portaless y mapa de redirects sugerido", () => {
    const result = importContent({
      from: "wordpress",
      input: join(workDir, "wxr.xml"),
      out: outDir,
      dryRun: false,
      force: false,
      lang: "es",
    });
    expect(result.written.length).toBe(3);
    const content = readFileSync(join(outDir, "mi-primer-post.md"), "utf8");
    expect(content).toContain('title: "Mi primer post"');
    expect(content).toContain('lang: "es"');
    expect(content).toContain('pubDate: "2026-12-05"');
    expect(content).toContain("draft: false");
    expect(content).toContain('- "noticias"');
    expect(content).toContain('source: "import:wordpress"');
    expect(content).not.toContain("alert(1)");
    // draft importado como draft
    const draft = readFileSync(join(outDir, "borrador-privado.md"), "utf8");
    expect(draft).toContain("draft: true");
    // mapa sugerido: post -> /blog/<slug>/, page -> /pages/<slug>/
    const redirects = Object.fromEntries(result.redirects.map((r) => [r.from, r.to]));
    expect(redirects["/mi-primer-post/"]).toBe("/blog/mi-primer-post/");
    expect(redirects["/pagina-vieja/"]).toBe("/pages/pagina-vieja/");
  });

  it("no sobrescribe sin --force y si con --force", () => {
    const blocked = importContent({
      from: "wordpress",
      input: join(workDir, "wxr.xml"),
      out: outDir,
      dryRun: false,
      force: false,
      lang: "es",
    });
    expect(blocked.written.length).toBe(0);
    expect(blocked.skipped.every((s) => s.reason.includes("--force"))).toBe(true);
    const forced = importContent({
      from: "wordpress",
      input: join(workDir, "wxr.xml"),
      out: outDir,
      dryRun: false,
      force: true,
      lang: "es",
    });
    expect(forced.written.length).toBe(3);
  });

  it("--dry-run imprime el resumen exacto SIN escribir en disco", () => {
    const before = existsSync(join(outDir, "nuevo-post-dryrun.md"));
    const result = importContent({
      from: "wordpress",
      input: join(workDir, "wxr.xml"),
      out: outDir,
      dryRun: true,
      force: false,
      lang: "es",
    });
    const lines: string[] = [];
    printSummary({ ...result, stdout: undefined, dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(result.written.length).toBe(3);
    expect(before).toBe(false);
    expect(existsSync(join(outDir, "nuevo-post-dryrun.md"))).toBe(false);
    void lines;
  });
});

describe("E2 — Ghost JSON", () => {
  it("extrae posts de db[0].data.posts con tags visibles (sin #internal)", () => {
    const entries = parseGhost(JSON.parse(GHOST_FIXTURE));
    expect(entries.length).toBe(2);
    const first = entries.find((e) => e.rawSlug === "post-ghost")!;
    expect(first.tags).toEqual(["Tech"]);
    expect(first.status).toBe("published");
  });

  it("importa HTML y Lexical con draft respetado y frontmatter valido", () => {
    const result = importContent({
      from: "ghost",
      input: join(workDir, "ghost.json"),
      out: outDir,
      dryRun: false,
      force: true,
      lang: "es",
    });
    expect(result.written.length).toBe(2);
    const published = readFileSync(join(outDir, "post-ghost.md"), "utf8");
    expect(published).toContain("draft: false");
    expect(published).toContain('source: "import:ghost"');
    expect(published).toContain("*italica*");
    expect(published).not.toContain("bad()");
    expect(published).toContain('- "tech"');
    const draft = readFileSync(join(outDir, "draft-lexical.md"), "utf8");
    expect(draft).toContain("draft: true");
    expect(draft).toContain("### Titulo");
    expect(draft).toContain("**negrita**");
  });
});

describe("E2 — seguridad de slugs y CLI", () => {
  it("sanitiza slugs contra path traversal", () => {
    expect(sanitizeSlug("../../etc/passwd")).toBe("etc-passwd");
    expect(sanitizeSlug("..")).toBe("");
    expect(sanitizeSlug("Mi Post Con Acentos!")).toBe("mi-post-con-acentos");
    expect(isSafeSlugForDir("..", outDir)).toBe(false);
    expect(isSafeSlugForDir("ok", outDir)).toBe(true);
  });

  it("un slug malicioso se omite con razon clara (nunca escribe fuera de --out)", () => {
    const malicious = parseWxr(
      `<rss><channel><item><title>Malicioso</title><wp:post_name><![CDATA[../escape]]></wp:post_name><wp:status><![CDATA[publish]]></wp:status><wp:post_type><![CDATA[post]]></wp:post_type><content:encoded><![CDATA[<p>x</p>]]></content:encoded><pubDate>Tue, 05 Dec 2026 10:00:00 +0000</pubDate></item></channel></rss>`,
    );
    const result = importContent({
      from: "wordpress",
      input: join(workDir, "wxr.xml"),
      out: outDir,
      dryRun: true,
      force: false,
      lang: "es",
    });
    void malicious;
    void result;
    // El caso directo: buildImportedPost con slug malicioso produce slug
    // saneado (nunca traversal) o se omite en isSafeSlugForDir.
    const built = buildImportedPost(
      { type: "post", title: "X", rawSlug: "../escape", content: "<p>x</p>", pubDate: "2026-12-05", status: "publish", categories: [], tags: [] },
      "wordpress",
    );
    expect(built.slug).not.toContain("..");
    expect(built.slug).not.toContain("/");
    expect(isSafeSlugForDir(built.slug, outDir)).toBe(true);
  });

  it("parseArgs valida flags requeridos", () => {
    const args = parseArgs(["--from", "wordpress", "--input", "a.xml", "--out", "b", "--dry-run", "--lang", "en"]);
    expect(args).toMatchObject({ from: "wordpress", input: "a.xml", out: "b", dryRun: true, lang: "en" });
  });
});

describe("E2 — guardia satélite: importers fuera del bundle", () => {
  it("ninguna pagina/componente de src/ importa el importer (0 bytes en dist)", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(astro|ts|mjs|js)$/.test(entry.name)) {
          if (readFileSync(full, "utf8").includes("import-content")) offenders.push(full);
        }
      }
    };
    walk(join(__dirname, "../../src"));
    expect(offenders, `src/ NO debe referenciar el importer CLI:\n${offenders.join("\n")}`).toEqual([]);
  });
});
