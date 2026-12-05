// v0.10.0 (Fase 1A — E1): multi-idioma real para PUBLICACIONES.
//
// Vinculo entre traducciones de un post declarado en el frontmatter:
//   - `translationKey: "mi-clave"` compartido por todas las versiones, y/o
//   - `translations: { es: "slug-es", en: "slug-en" }` explicito (mapa
//     lang -> slug de la version en ese idioma).
// Ambos son retrocompatibles con `lang: es | en` y entre si: si un post
// declara `translations`, ese mapa manda; si no, agrupa por `translationKey`.
//
// Este modulo es PURO y zero-deps (lo consume el build estatico y los
// satelites): nunca importa astro:content ni paquetes npm. La publicacion
// (draft/private/publishAt futuro) se filtra aqui para que un borrador
// nunca aparezca como traducciones publicada de otra version.

export type PostLang = string;

/** Entrada minima que el helper necesita de cada post de la coleccion. */
export interface PostVariantInput {
  slug: string;
  lang?: PostLang;
  translationKey?: string;
  translations?: Record<string, string>;
  draft?: boolean;
  private?: boolean;
  publishAt?: Date | string | number | null;
}

/** Una version de idioma publicable de la misma publicacion. */
export interface PostLanguageVariant {
  slug: string;
  lang: PostLang;
}

/** Resultado de resolver las variantes publicables de un post. */
export interface PostLanguageAlternates {
  /** Variantes publicables (incluida la actual), ordenadas por lang. */
  variants: PostLanguageVariant[];
  /** La version en OTRO idioma para el selector (null si no hay). */
  other: PostLanguageVariant | null;
}

function isPublishableNow(post: PostVariantInput, now: Date): boolean {
  if (!post || typeof post.slug !== "string" || !post.slug.trim()) return false;
  if (post.draft === true || post.private === true) return false;
  if (post.publishAt !== undefined && post.publishAt !== null) {
    const ts = post.publishAt instanceof Date
      ? post.publishAt.getTime()
      : new Date(post.publishAt).getTime();
    if (Number.isFinite(ts) && ts > now.getTime()) return false;
  }
  return true;
}

function normalizeLang(raw: unknown, fallback: PostLang): PostLang {
  const lang = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return /^[a-z]{2,3}(-[a-z0-9-]+)?$/i.test(lang) ? lang : fallback;
}

function collectExplicitTranslations(
  post: PostVariantInput,
  fallbackLang: PostLang,
): Map<PostLang, string> {
  const map = new Map<PostLang, string>();
  const translations = post.translations;
  if (translations && typeof translations === "object") {
    for (const [rawLang, rawSlug] of Object.entries(translations)) {
      if (typeof rawSlug !== "string" || !rawSlug.trim()) continue;
      const lang = normalizeLang(rawLang, "");
      if (!lang) continue;
      map.set(lang, rawSlug.trim());
    }
  }
  if (!map.has(fallbackLang)) map.set(fallbackLang, post.slug);
  return map;
}

/**
 * Resuelve las versiones de idioma PUBLICABLES de un post (incluida la
 * actual). Solo considera posts publicables ahora (excluye drafts, privados
 * y publishAt futuros) para que un borrador nunca se anuncie como traduccion.
 *
 * Reglas de vincululo (retrocompatibles):
 *   1. `translations` explicito del post actual (mapa lang -> slug).
 *   2. Posts que apuntan al actual via su propio `translations`.
 *   3. Posts que comparten `translationKey` con el actual.
 */
export function resolvePostLanguageVariants(
  posts: readonly PostVariantInput[],
  currentSlug: string,
  options: { siteLang?: PostLang; now?: Date } = {},
): PostLanguageAlternates {
  const siteLang = normalizeLang(options.siteLang, "es");
  const now = options.now instanceof Date ? options.now : new Date();
  const empty: PostLanguageAlternates = { variants: [], other: null };

  if (typeof currentSlug !== "string" || !currentSlug.trim()) return empty;
  const current = posts.find((p) => p.slug === currentSlug);
  if (!current || !isPublishableNow(current, now)) return empty;

  const currentLang = normalizeLang(current.lang, siteLang);
  const bySlug = new Map<string, { post: PostVariantInput; lang: PostLang }>();
  for (const post of posts) {
    if (!isPublishableNow(post, now)) continue;
    const lang = normalizeLang(post.lang, siteLang);
    bySlug.set(post.slug, { post, lang });
  }

  const linked = new Map<PostLang, string>();
  // 1) Mapa explicito del post actual (incluye la version actual en su lang).
  for (const [lang, slug] of collectExplicitTranslations(current, currentLang)) {
    if (bySlug.has(slug)) linked.set(lang, slug);
  }
  // La version actual siempre esta presente en su propio idioma.
  linked.set(currentLang, currentSlug);

  // 2) Posts que apuntan al actual via sus `translations`: si otro post P
  // declara al actual como una de sus traducciones, P es una version de la
  // misma publicacion y se registra bajo el IDIOMA PROPIO de P.
  for (const { post, lang } of bySlug.values()) {
    if (post.slug === currentSlug) continue;
    const translations = post.translations;
    if (!translations || typeof translations !== "object") continue;
    const pointsToCurrent = Object.values(translations).some(
      (value) => typeof value === "string" && value === currentSlug,
    );
    if (!pointsToCurrent) continue;
    if (!linked.has(lang)) linked.set(lang, post.slug);
  }

  // 3) Mismo translationKey (solo idiomas que no esten ya resueltos).
  const key = typeof current.translationKey === "string" ? current.translationKey.trim() : "";
  if (key) {
    for (const { post, lang } of bySlug.values()) {
      if (post.slug === currentSlug) continue;
      if (post.translationKey !== key) continue;
      if (!linked.has(lang)) linked.set(lang, post.slug);
    }
  }

  const variants: PostLanguageVariant[] = [...linked.entries()]
    .map(([lang, slug]) => ({ lang, slug }))
    .sort((a, b) => a.lang.localeCompare(b.lang));
  const other = variants.find((v) => v.slug !== currentSlug) ?? null;
  return { variants, other };
}

/** Atributo hreflang de una variante (lang normalizado, x-default aparte). */
export function hreflangCode(lang: PostLang): string {
  return normalizeLang(lang, "es");
}

export interface HreflangAlternate {
  hreflang: string;
  href: string;
}

export interface PostHreflangOptions {
  /** Origin absoluto del sitio (Astro.site), SIN slash final. */
  siteUrl: string;
  /** BASE_URL de Astro (default "/"). */
  base?: string;
  /** Idioma por defecto del sitio: define x-default. */
  siteLang?: PostLang;
}

/** Ruta base-relativa de una publicacion: /blog/<slug>/. */
export function postHref(slug: string, base = "/"): string {
  const b = String(base ?? "/").replace(/\/+$/, "");
  const safe = String(slug ?? "").replace(/^\/+/, "");
  return `${b}/blog/${safe}/`.replace(/([^:])\/{2,}/g, "$1/");
}

/**
 * Emite los <link rel="alternate" hreflang=...> de un post: una entrada por
 * variante publicable + x-default (la version en el idioma del sitio; si no
 * existe, la primera variante). URLs absolutas (siteUrl + BASE_URL).
 */
export function postHreflangAlternates(
  variants: readonly PostLanguageVariant[],
  options: PostHreflangOptions,
): HreflangAlternate[] {
  const siteUrl = String(options.siteUrl ?? "").replace(/\/+$/, "");
  const base = options.base ?? "/";
  const siteLang = normalizeLang(options.siteLang, "es");
  if (!variants.length) return [];

  const out: HreflangAlternate[] = variants.map((v) => ({
    hreflang: hreflangCode(v.lang),
    href: `${siteUrl}${postHref(v.slug, base)}`,
  }));
  const preferred =
    variants.find((v) => hreflangCode(v.lang) === siteLang) ?? variants[0];
  out.push({
    hreflang: "x-default",
    href: `${siteUrl}${postHref(preferred.slug, base)}`,
  });
  return out;
}
