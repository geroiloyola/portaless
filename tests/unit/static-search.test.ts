import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { PageLayout } from "@portaless/visual-elements/types";
import {
  extractPagePlainText,
  mergeSearchEntries,
  normalizeSearchText,
  searchIndex,
  type SearchEntry,
} from "../../src/lib/static-search";
import { buildSearchIndexItems } from "../../src/lib/search-index";
import type { ContentPage } from "../../src/lib/content-pages";

function makePage(
  slug: string,
  title: string,
  status: "draft" | "published" | "private",
  root: PageLayout["root"] = [],
  flairs: string[] = [],
): ContentPage {
  const layout: PageLayout = {
    slug,
    title,
    description: `${title} description`,
    locale: "es",
    status,
    flairs,
    root,
  };
  const primary = { slug, locale: "es" as const, primary: true, layout };
  return { slug, primary, versions: [primary] };
}

describe("static-search engine", () => {
  it("normalizes accents via NFD so 'guia' matches 'Guía' and 'diseno' matches 'Diseño'", () => {
    expect(normalizeSearchText("Guía de Diseño")).toBe("guia de diseno");

    const entries: SearchEntry[] = [
      {
        id: "1",
        kind: "page",
        title: "Guía de Diseño Editorial",
        description: "Guía de diseño: tipografía y retícula",
        url: "/pages/guia-diseno/",
        flairs: ["Diseño"],
        lang: "es",
        date: "",
        text: "Sistema modular para páginas estáticas.",
      },
      {
        id: "2",
        kind: "publication",
        title: "Notas de arquitectura",
        description: "Resumen técnico",
        url: "/blog/notas/",
        flairs: ["Arquitectura"],
        lang: "es",
        date: "2026-11-01",
        text: "Sin relación con la búsqueda actual.",
      },
    ];

    const res = searchIndex(entries, "guia diseno");
    expect(res).toHaveLength(1);
    expect(res[0].entry.id).toBe("1");
    expect(res[0].ranges.length).toBeGreaterThan(0);
  });

  it("ranks matches by weight: title > flairs > description > text", () => {
    const entries: SearchEntry[] = [
      {
        id: "in-text",
        kind: "publication",
        title: "Otro artículo",
        description: "Sin mención",
        url: "/blog/in-text/",
        flairs: [],
        lang: "en",
        date: "2026-11-01",
        text: "Contiene protocolo al final del cuerpo.",
      },
      {
        id: "in-desc",
        kind: "publication",
        title: "Resumen general",
        description: "Protocolo de confianza local",
        url: "/blog/in-desc/",
        flairs: [],
        lang: "en",
        date: "2026-11-02",
        text: "Texto neutro.",
      },
      {
        id: "in-flair",
        kind: "publication",
        title: "Nota técnica",
        description: "Detalles de implementación",
        url: "/blog/in-flair/",
        flairs: ["Protocolo"],
        lang: "en",
        date: "2026-11-03",
        text: "Texto neutro.",
      },
      {
        id: "in-title",
        kind: "page",
        title: "Protocolo APW",
        description: "Especificación",
        url: "/pages/protocolo-apw/",
        flairs: [],
        lang: "es",
        date: "",
        text: "Texto neutro.",
      },
    ];

    const results = searchIndex(entries, "protocolo");
    expect(results.map((r) => r.entry.id)).toEqual([
      "in-title",
      "in-flair",
      "in-desc",
      "in-text",
    ]);
  });

  it("filters by kind and flair", () => {
    const entries: SearchEntry[] = [
      {
        id: "p1",
        kind: "page",
        title: "Guía",
        description: "",
        url: "/pages/guia/",
        flairs: ["Guides"],
        lang: "es",
        date: "",
        text: "Portaless",
      },
      {
        id: "pub1",
        kind: "publication",
        title: "Guía en publication",
        description: "",
        url: "/blog/guia/",
        flairs: ["Research"],
        lang: "es",
        date: "2026-11-10",
        text: "Portaless",
      },
    ];

    expect(searchIndex(entries, "guia", { kind: "publication" }).map((r) => r.entry.id)).toEqual([
      "pub1",
    ]);
    expect(searchIndex(entries, "guia", { flair: "guides" }).map((r) => r.entry.id)).toEqual([
      "p1",
    ]);
  });

  it("deduplicates and merges dynamic publications with static entries", () => {
    const staticEntries: SearchEntry[] = [
      {
        id: "publication:hello",
        kind: "publication",
        title: "Hello Static",
        description: "Old desc",
        url: "/repo/blog/hello/",
        flairs: ["News"],
        lang: "en",
        date: "2026-11-01",
        text: "Static body",
      },
    ];

    const merged = mergeSearchEntries(
      staticEntries,
      [
        {
          slug: "hello",
          title: "Hello Dynamic",
          description: "Updated desc",
          flairs: ["News", "Live"],
          publishedAt: "2026-11-28T10:00:00Z",
          body: "Updated live body",
        },
        {
          slug: "nuevo-post",
          title: "Nuevo Post",
          description: "Creado en admin",
          flairs: ["Admin"],
          publishedAt: "2026-11-28T12:00:00Z",
          body: "Contenido dinámico",
        },
      ],
      "/repo/",
    );

    expect(merged).toHaveLength(2);
    const existing = merged.find((e) => e.url === "/repo/blog/hello/");
    expect(existing?.title).toBe("Hello Static");
    expect(merged.some((e) => e.url === "/repo/blog/nuevo-post/")).toBe(true);
  });

  it("extracts visible plain text from Hero, Bento FeatureGrid, and Columns", () => {
    const layout: PageLayout = {
      slug: "demo",
      title: "Demo",
      root: [
        {
          id: "hero-1",
          type: "Hero",
          props: {
            title: "Bienvenido a Portaless",
            subtitle: "CMS estático con confianza local",
            ctaHref: "https://example.com/secret-url",
          },
        },
        {
          id: "bento-1",
          type: "FeatureGrid",
          props: {
            layout: "bento",
            items:
              "Bento Card Uno | Descripción uno | span=2\nBento Card Dos | Descripción dos | featured",
          },
        },
        {
          id: "cols-1",
          type: "Columns",
          props: {},
          columnSlots: [
            [
              {
                id: "txt-1",
                type: "Text",
                props: { body: "**Texto en columna** con [enlace](https://example.com)" },
              },
            ],
          ],
        },
      ],
    };

    const plain = extractPagePlainText(layout);
    expect(plain).toContain("Bienvenido a Portaless");
    expect(plain).toContain("CMS estático con confianza local");
    expect(plain).toContain("Bento Card Uno");
    expect(plain).toContain("Bento Card Dos");
    expect(plain).toContain("Texto en columna con enlace");
    expect(plain).not.toContain("span=2");
    expect(plain).not.toContain("https://example.com");
  });

  it("buildSearchIndexItems excludes draft/private pages and draft posts and respects basePath", () => {
    const pages: ContentPage[] = [
      makePage("publica", "Página Pública", "published", [
        { id: "h", type: "Hero", props: { title: "Contenido visible" } },
      ], ["Guides"]),
      makePage("borrador", "Página Borrador", "draft"),
      makePage("privada", "Página Privada", "private"),
    ];

    const posts = [
      {
        id: "post-publico",
        body: "# Hola\nContenido publicado.",
        data: {
          title: "Post Público",
          description: "Resumen",
          pubDate: new Date("2026-11-20T00:00:00Z"),
          draft: false,
          tags: ["Research"],
          lang: "es",
        },
      },
      {
        id: "post-borrador",
        body: "Secreto",
        data: {
          title: "Post Borrador",
          description: "No debe salir",
          pubDate: new Date("2026-11-21T00:00:00Z"),
          draft: true,
        },
      },
    ];

    const entries = buildSearchIndexItems({
      pages,
      posts,
      basePath: "/mi-repo/",
    });

    expect(entries).toHaveLength(2);
    expect(entries.map((e) => e.url)).toEqual([
      "/mi-repo/pages/publica/",
      "/mi-repo/blog/post-publico/",
    ]);
    expect(entries[0].flairs).toEqual(["Guides"]);
    expect(entries[1].flairs).toEqual(["Research"]);
  });

  it("enforces strict CSP A-07 and zero innerHTML in search.astro and ExplorePage.astro", () => {
    const searchAstro = readFileSync(resolve(process.cwd(), "src/pages/search.astro"), "utf8");
    const exploreAstro = readFileSync(
      resolve(process.cwd(), "src/components/ExplorePage.astro"),
      "utf8",
    );

    for (const src of [searchAstro, exploreAstro]) {
      expect(src).not.toMatch(/innerHTML\s*=/);
      expect(src).not.toMatch(/\beval\s*\(/);
      expect(src).not.toMatch(/new\s+Function\s*\(/);
      expect(src).not.toMatch(/<script[^>]*is:inline/);
      expect(src).not.toMatch(/\son(?:click|input|change|submit|load)=/i);
    }
    expect(searchAstro).toContain('role="search"');
    expect(searchAstro).toContain('aria-live="polite"');
    expect(searchAstro).toContain('document.createElement("mark")');
    expect(exploreAstro).toContain('role="search"');
  });
});
