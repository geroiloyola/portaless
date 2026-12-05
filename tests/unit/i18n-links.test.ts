// v0.10.0 (Fase 1A — E1): multi-idioma real de publicaciones.
//   - resolvePostLanguageVariants: vinculo por translationKey, mapa explicito
//     translations, vinculo reciproco, exclusion de drafts/privados/futuros.
//   - postHreflangAlternates: emision exacta de hreflang + x-default.
//   - Round-trip del editor: translationKey/translations sobreviven
//     parseFrontmatterDocument -> serializeFrontmatterDocument.

import { describe, expect, it } from "vitest";
import {
  postHref,
  postHreflangAlternates,
  resolvePostLanguageVariants,
  type PostVariantInput,
} from "../../src/lib/i18n-links";
import {
  parseFrontmatterDocument,
  serializeFrontmatterDocument,
  updateFrontmatterFields,
} from "../../src/lib/admin/frontmatter";

const NOW = new Date("2026-12-05T00:00:00.000Z");

function post(partial: Partial<PostVariantInput> & { slug: string }): PostVariantInput {
  return { lang: "es", ...partial };
}

describe("E1 — i18n-links: resolucion de variantes de idioma", () => {
  it("vincula por translationKey compartido (retrocompatible con lang)", () => {
    const posts = [
      post({ slug: "bienvenida", lang: "es", translationKey: "welcome" }),
      post({ slug: "welcome", lang: "en", translationKey: "welcome" }),
      post({ slug: "otro-post", lang: "en", translationKey: "otra-clave" }),
    ];
    const { variants, other } = resolvePostLanguageVariants(posts, "bienvenida", { siteLang: "es", now: NOW });
    expect(variants).toEqual([
      { lang: "en", slug: "welcome" },
      { lang: "es", slug: "bienvenida" },
    ]);
    expect(other).toEqual({ lang: "en", slug: "welcome" });
  });

  it("vincula por translations explicito (y gana sobre translationKey)", () => {
    const posts = [
      post({ slug: "inicio", lang: "es", translations: { en: "home-en" } }),
      post({ slug: "home-en", lang: "en" }),
      post({ slug: "intruso", lang: "fr", translationKey: "no-deberia" }),
    ];
    const { variants } = resolvePostLanguageVariants(posts, "inicio", { siteLang: "es", now: NOW });
    expect(variants.map((v) => v.slug).sort()).toEqual(["home-en", "inicio"]);
  });

  it("vincula reciproco: otro post me declara en sus translations", () => {
    const posts = [
      post({ slug: "articulo-es", lang: "es" }),
      post({ slug: "articulo-en", lang: "en", translations: { es: "articulo-es" } }),
    ];
    const { variants, other } = resolvePostLanguageVariants(posts, "articulo-es", { siteLang: "es", now: NOW });
    expect(other).toEqual({ lang: "en", slug: "articulo-en" });
    expect(variants.length).toBe(2);
  });

  it("EXCLUYE drafts, privados y publishAt futuros (nunca se anuncian)", () => {
    const posts = [
      post({ slug: "actual", lang: "es", translationKey: "k" }),
      post({ slug: "draft-en", lang: "en", translationKey: "k", draft: true }),
      post({ slug: "privado-en", lang: "en", translationKey: "k", private: true }),
      post({ slug: "futuro-en", lang: "en", translationKey: "k", publishAt: "2027-01-01T00:00:00.000Z" }),
      post({ slug: "pasado-en", lang: "en", translationKey: "k", publishAt: "2020-01-01T00:00:00.000Z" }),
    ];
    const { variants } = resolvePostLanguageVariants(posts, "actual", { siteLang: "es", now: NOW });
    expect(variants.map((v) => v.slug).sort()).toEqual(["actual", "pasado-en"]);
  });

  it("sin traducciones: solo la version actual y other=null", () => {
    const posts = [post({ slug: "solo", lang: "es" })];
    const { variants, other } = resolvePostLanguageVariants(posts, "solo", { siteLang: "es", now: NOW });
    expect(variants).toEqual([{ lang: "es", slug: "solo" }]);
    expect(other).toBeNull();
  });

  it("post inexistente o no publicable: vacio", () => {
    const posts = [post({ slug: "a", draft: true })];
    expect(resolvePostLanguageVariants(posts, "no-existe", { now: NOW }).variants).toEqual([]);
    expect(resolvePostLanguageVariants(posts, "a", { now: NOW }).variants).toEqual([]);
  });
});

describe("E1 — i18n-links: hreflang + x-default", () => {
  const variants = [
    { lang: "en", slug: "welcome" },
    { lang: "es", slug: "bienvenida" },
  ];

  it("emite hreflang por variante + x-default al idioma del sitio, URLs absolutas", () => {
    const alts = postHreflangAlternates(variants, {
      siteUrl: "https://ejemplo.com",
      base: "/",
      siteLang: "es",
    });
    expect(alts).toEqual([
      { hreflang: "en", href: "https://ejemplo.com/blog/welcome/" },
      { hreflang: "es", href: "https://ejemplo.com/blog/bienvenida/" },
      { hreflang: "x-default", href: "https://ejemplo.com/blog/bienvenida/" },
    ]);
  });

  it("sin variante en el idioma del sitio: x-default apunta a la primera", () => {
    const alts = postHreflangAlternates([{ lang: "en", slug: "only-en" }], {
      siteUrl: "https://ejemplo.com",
      base: "/",
      siteLang: "es",
    });
    expect(alts).toEqual([
      { hreflang: "en", href: "https://ejemplo.com/blog/only-en/" },
      { hreflang: "x-default", href: "https://ejemplo.com/blog/only-en/" },
    ]);
  });

  it("respeta BASE_URL y resuelve sin variantes", () => {
    expect(postHref("welcome", "/portaless/")).toBe("/portaless/blog/welcome/");
    expect(postHreflangAlternates([], { siteUrl: "https://x.com", base: "/" })).toEqual([]);
  });
});

describe("E1 — round-trip del editor: translationKey/translations intactos", () => {
  const raw = `---
title: "Post con traducciones"
lang: es
translationKey: "welcome"
translations:
  en: "welcome"
pubDate: 2026-11-25
---

Cuerpo del post.
`;

  it("parse -> serialize preserva los campos de i18n", () => {
    const doc = parseFrontmatterDocument(raw);
    expect(doc.fields.translationKey).toBe("welcome");
    expect(doc.fields.translations).toEqual({ en: "welcome" });
    const out = serializeFrontmatterDocument(doc);
    expect(out).toContain('translationKey: "welcome"');
    expect(out).toContain("translations:");
    expect(out).toContain('en: "welcome"');
    // el cuerpo no se toca
    expect(out).toContain("Cuerpo del post.");
  });

  it("updateFrontmatterFields conserva translationKey/translations al editar otro campo", () => {
    const out = updateFrontmatterFields(raw, { title: "Nuevo titulo" });
    expect(out).toContain('title: "Nuevo titulo"');
    expect(out).toContain('translationKey: "welcome"');
    expect(out).toContain('en: "welcome"');
  });
});
