/**
 * JSON-LD (schema.org BlogPosting) para el blog, con publisher.identifier
 * did:apw cuando el sitio tiene una identidad configurada.
 *
 * Reglas de honestidad y seguridad:
 * - publisher.identifier solo se emite cuando el DID configurado es
 *   did:apw: válido. Es una DECLARACIÓN del sitio (variable de entorno en
 *   build), no una prueba criptográfica; el badge visual (cuando está
 *   activo) explica cómo comprobarla.
 * - Paywall fail-closed (M-20A): para posts con access !== "public" la
 *   descripción es teaser ?? description (metadatos públicos). El cuerpo
 *   completo NUNCA llega a este helper: solo se reciben campos de
 *   frontmatter público.
 * - serializeJsonLd escapa "<" como \u003c para que un string con
 *   "</script>" no pueda romper el bloque <script type="application/ld+json">.
 *
 * Módulo 100 % puro (sin node:fs, sin dependencias).
 */

/** DID did:apw: válido (sin espacios ni caracteres de control). */
export function isApwSiteDid(did: unknown): did is string {
  if (typeof did !== "string") return false;
  const trimmed = did.trim();
  if (trimmed.length === 0 || trimmed.length > 256) return false;
  if (/[\s\u0000-\u001f]/.test(trimmed)) return false;
  return /^did:apw:[^\s]+$/.test(trimmed);
}

/** Lee el DID did:apw configurado en entorno (declaración del sitio, no prueba). */
export function readConfiguredSiteDid(
  env: Record<string, string | undefined>
): string | null {
  const raw = (env.PORTALESS_SITE_DID ?? "").trim();
  return isApwSiteDid(raw) ? raw : null;
}

export interface BlogJsonLdPost {
  title: string;
  description: string;
  teaser?: string | null;
  access?: string | null;
  pubDate?: Date | string | null;
  updatedDate?: Date | string | null;
  url: string;
  inLanguage?: string | null;
  tags?: string[] | null;
}

export interface BlogJsonLdSite {
  name: string;
  url: string;
  did?: string | null;
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

/**
 * Construye el objeto JSON-LD BlogPosting. Devuelve null si faltan los
 * campos mínimos (title o url).
 */
export function buildBlogPostingJsonLd(
  post: BlogJsonLdPost,
  site: BlogJsonLdSite
): Record<string, unknown> | null {
  if (!post.title || !post.url) return null;

  const protectedPost = post.access != null && post.access !== "public";
  const publicDescription = protectedPost
    ? post.teaser ?? post.description
    : post.description;

  const jsonLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: publicDescription,
    url: post.url,
    mainEntityOfPage: post.url,
  };

  const datePublished = toIso(post.pubDate);
  if (datePublished) jsonLd.datePublished = datePublished;
  const dateModified = toIso(post.updatedDate);
  if (dateModified) jsonLd.dateModified = dateModified;
  if (post.inLanguage) jsonLd.inLanguage = post.inLanguage;
  if (post.tags && post.tags.length > 0) jsonLd.keywords = post.tags.join(", ");

  const publisher: Record<string, unknown> = {
    "@type": "Organization",
    name: site.name,
    url: site.url,
  };
  // Declaración del sitio (no prueba criptográfica): solo did:apw: válido.
  if (isApwSiteDid(site.did)) {
    publisher.identifier = site.did;
  }
  jsonLd.publisher = publisher;

  return jsonLd;
}

/** Serializa JSON-LD de forma segura para embeber en <script type="application/ld+json">. */
export function serializeJsonLd(jsonLd: Record<string, unknown>): string {
  return JSON.stringify(jsonLd).replace(/</g, "\\u003c");
}
