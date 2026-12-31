// Pure publication validation & fail-closed XSS-safe Markdown renderer.
// Lives in src/lib/ so both Astro (src/pages/admin/publications.astro,
// including public-export stage) and Functions (functions/_shared/publications.js)
// share the exact same logic.
import { shortenDid } from "./provenance-core";
import { AGENT_RUNTIME_RE, validGeneratedAt } from "./provenance-policy-core.mjs";
import { buildImageAttributes } from "./media-responsive";

export const PUBLICATION_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_PUBLICATION_SLUG_LEN = 96;
export const MAX_PUBLICATION_TITLE_LEN = 160;
export const MAX_PUBLICATION_DESC_LEN = 320;
export const MAX_PUBLICATION_BODY_BYTES = 200 * 1024;
export const MAX_PUBLICATION_FLAIRS = 10;
export const MAX_PUBLICATION_FLAIR_LEN = 32;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export const REPOST_KINDS = ["repost", "quote", "reply", "reaction"] as const;
export type RepostKind = (typeof REPOST_KINDS)[number];

export interface PublicationRepostOf {
  kind: RepostKind;
  url: string;
  title?: string;
  author?: string;
  origin?: string;
  excerpt?: string;
  did?: string;
}

const DID_RE = /^(?:did:key:[A-Za-z0-9._-]{3,200}|did:(?:apw|web):[A-Za-z0-9._:%-]{3,200})$/;

function isPrivateIpv4Host(host: string): boolean {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const octets = m.slice(1).map(Number);
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateIpv6Host(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host.includes(":")) return false;
  if (host === "::" || host === "::1") return true;
  if (host.startsWith("::ffff:") && isPrivateIpv4Host(host.slice("::ffff:".length))) return true;
  const firstHex = host.split(":")[0];
  if (firstHex) {
    const val = parseInt(firstHex, 16);
    if (!Number.isNaN(val)) {
      if ((val & 0xfe00) === 0xfc00 || (val & 0xffc0) === 0xfe80) return true;
    }
  }
  return false;
}

export function validatePublicRepostUrl(rawUrl: unknown): URL | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return null;
  }
  if (isPrivateIpv4Host(host) || isPrivateIpv6Host(host)) return null;
  return parsed;
}

function cleanPlainField(raw: unknown, maxLen: number): string {
  return String(raw ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export const PROVENANCE_FRONTMATTER_TYPES = ["manual", "auto", "revisada", "organizacion", "comunidad"] as const;
export type ProvenanceFrontmatterType = (typeof PROVENANCE_FRONTMATTER_TYPES)[number];

/** Provenance declarada en frontmatter (v21): que llave firmo cada cambio. */
export interface PublicationProvenance {
  type: ProvenanceFrontmatterType;
  dids: string[];
  agentName?: string;
  agentRuntime?: string;
  generatedAt?: string;
  display?: boolean;
  reviewedBy?: string;
  head?: string;
}

export function validateProvenanceFrontmatter(
  raw: unknown
): { valid: true; value: PublicationProvenance | null } | { valid: false; error: string } {
  if (raw === null || raw === undefined) {
    return { valid: true, value: null };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, error: "provenance debe ser un objeto o null." };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.agentRuntime !== undefined && (typeof obj.agentRuntime !== "string" || obj.agentRuntime.length > 512 || !AGENT_RUNTIME_RE.test(obj.agentRuntime))) {
    return { valid: false, error: "provenance.agentRuntime debe ser un URN válido, separado del DID." };
  }
  if (obj.generatedAt !== undefined && !validGeneratedAt(obj.generatedAt)) return { valid: false, error: "provenance.generatedAt debe ser ISO-8601 UTC." };
  if (obj.display !== undefined && typeof obj.display !== "boolean") return { valid: false, error: "provenance.display debe ser boolean." };
  const type = typeof obj.type === "string" ? obj.type.trim().toLowerCase() : "";
  if (!(PROVENANCE_FRONTMATTER_TYPES as readonly string[]).includes(type)) {
    return {
      valid: false,
      error: `provenance.type debe ser ${PROVENANCE_FRONTMATTER_TYPES.join(", ")}.`,
    };
  }
  let dids: string[] = [];
  if (obj.dids !== undefined) {
    if (!Array.isArray(obj.dids) || obj.dids.some((d) => typeof d !== "string" || !DID_RE.test(d))) {
      return { valid: false, error: "provenance.dids debe ser un array de DIDs validos (did:key/did:apw/did:web)." };
    }
    dids = obj.dids.slice(0, 20);
  }
  const agentName = obj.agentName !== undefined ? cleanPlainField(obj.agentName, 120) : "";
  const reviewedBy = obj.reviewedBy !== undefined ? cleanPlainField(obj.reviewedBy, 200) : "";
  const head = obj.head !== undefined ? cleanPlainField(obj.head, 80) : "";
  if (head && !/^[0-9a-f]{64}$/i.test(head)) {
    return { valid: false, error: "provenance.head debe ser un SHA-256 hex de 64 caracteres." };
  }
  return {
    valid: true,
    value: {
      type: type as ProvenanceFrontmatterType,
      dids,
      ...(agentName ? { agentName } : {}),
      ...(obj.agentRuntime !== undefined ? { agentRuntime: obj.agentRuntime as string } : {}),
      ...(obj.generatedAt !== undefined ? { generatedAt: obj.generatedAt as string } : {}),
      ...(obj.display !== undefined ? { display: obj.display as boolean } : {}),
      ...(reviewedBy ? { reviewedBy } : {}),
      ...(head ? { head: head.toLowerCase() } : {}),
    },
  };
}

export function validateRepostOf(
  raw: unknown
): { valid: true; value: PublicationRepostOf | null } | { valid: false; error: string } {
  if (raw === null || raw === undefined) {
    return { valid: true, value: null };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, error: "repostOf debe ser un objeto o null." };
  }
  const obj = raw as Record<string, unknown>;
  const kind = typeof obj.kind === "string" ? obj.kind.trim().toLowerCase() : "";
  if (!(REPOST_KINDS as readonly string[]).includes(kind)) {
    return { valid: false, error: "repostOf.kind debe ser repost, quote, reply o reaction." };
  }
  const parsedUrl = validatePublicRepostUrl(obj.url);
  if (!parsedUrl) {
    return { valid: false, error: "repostOf.url debe ser una URL https:// pública válida." };
  }
  const title = obj.title !== undefined ? cleanPlainField(obj.title, 200) : "";
  const author = obj.author !== undefined ? cleanPlainField(obj.author, 120) : "";
  const origin =
    typeof obj.origin === "string" && obj.origin.trim()
      ? cleanPlainField(obj.origin, 120)
      : parsedUrl.hostname.toLowerCase();
  const excerpt = obj.excerpt !== undefined ? cleanPlainField(obj.excerpt, 400) : "";
  let did = "";
  if (obj.did !== undefined && obj.did !== null && String(obj.did).trim() !== "") {
    const rawDid = String(obj.did).trim();
    if (!DID_RE.test(rawDid)) {
      return { valid: false, error: "repostOf.did debe tener formato did:apw:, did:web: o did:key: válido." };
    }
    did = rawDid;
  }

  return {
    valid: true,
    value: {
      kind: kind as RepostKind,
      url: parsedUrl.toString(),
      ...(title ? { title } : {}),
      ...(author ? { author } : {}),
      origin,
      ...(excerpt ? { excerpt } : {}),
      ...(did ? { did } : {}),
    },
  };
}

export function getRepostMicroformatClass(kind: RepostKind | string): string {
  if (kind === "quote") return "u-quotation-of";
  if (kind === "reply") return "u-in-reply-to";
  if (kind === "reaction") return "u-like-of";
  return "u-repost-of";
}

export function getRepostLabel(kind: RepostKind | string): string {
  if (kind === "quote") return "Cita / Opinión";
  if (kind === "reply") return "Respuesta";
  if (kind === "reaction") return "Reacción";
  return "Repost";
}

/**
 * v21: badge semántico de provenance declarada (qué llave firmó cada cambio).
 * Texto siempre "provenance declarada y verificable por llave" — nunca
 * "detector de IA" ni garantía de veracidad. Todo escapado, sin inline JS/CSS.
 */
/**
 * Modelo estructurado del badge de provenance (sin HTML): compartido por
 * renderProvenanceBadgeHtml (string, tests legacy) y por los componentes
 * Astro que renderizan el marcado directamente (sin set:html, CSP A-07).
 */
export interface ProvenanceBadgeModel {
  label: string;
  /** DID completo para el atributo title (null si no hay). */
  didTitle: string | null;
  historyHref: string | null;
  historyLabel: string;
}

export function provenanceBadgeModel(
  prov: {
    status?: string | null;
    lastActorDid?: string | null;
    agentName?: string | null;
    reviewerDid?: string | null;
    agentDid?: string | null;
  } | null | undefined,
  opts: { historyHref?: string | null; lang?: string } = {}
): ProvenanceBadgeModel | null {
  if (!prov || !prov.status) return null;
  const lang = opts.lang === "en" ? "en" : "es";
  const status = String(prov.status);
  const did = prov.lastActorDid ? shortenDid(prov.lastActorDid) : "";
  let label: string;
  if (status === "auto") {
    label = `${lang === "en" ? "Declared by an agent" : "Declarada por un agente"}${prov.agentName ? ` · ${prov.agentName}` : ""}${did ? ` · ${did}` : ""}`;
  } else if (status === "revisada" || status === "mixed") {
    const reviewer = prov.reviewerDid ? shortenDid(prov.reviewerDid) : "";
    const agent = prov.agentDid ? shortenDid(prov.agentDid) : "";
    const detail = reviewer || agent ? ` · human:${reviewer} · auto:${agent}` : "";
    label = `${lang === "en" ? "Declared as reviewed" : "Declarada revisada"}${detail}`;
  } else if (status === "organizacion") {
    label = `${lang === "en" ? "Declared by an organization" : "Declarada por una organización"}${did ? ` · ${did}` : ""}`;
  } else if (status === "comunidad") {
    label = `${lang === "en" ? "Declared by the community" : "Declarada por la comunidad"}${did ? ` · ${did}` : ""}`;
  } else {
    label = `${lang === "en" ? "Declared by a person" : "Declarada por una persona"}${did ? ` · ${did}` : ""}`;
  }
  return {
    label,
    didTitle: prov.lastActorDid ? String(prov.lastActorDid) : null,
    historyHref: opts.historyHref ?? null,
    historyLabel: lang === "en" ? "history" : "historial",
  };
}

export function renderProvenanceBadgeHtml(
  prov: {
    status?: string | null;
    lastActorDid?: string | null;
    agentName?: string | null;
    reviewerDid?: string | null;
    agentDid?: string | null;
  } | null | undefined,
  opts: { historyHref?: string | null; lang?: "es" | "en" } = {}
): string {
  const model = provenanceBadgeModel(prov, opts);
  if (!model) return "";
  const didTitle = model.didTitle ? ` title="${escapeHtml(model.didTitle)}"` : "";
  const historyLink = model.historyHref
    ? ` <a href="${escapeHtml(model.historyHref)}">${model.historyLabel}</a>`
    : "";
  return `<p class="pub-provenance"><span class="badge"${didTitle}>${escapeHtml(model.label)}</span>${historyLink}</p>`;
}

/**
 * Badge de certificacion comunitaria (v22, eje ortogonal a provenance).
 * Regla honesta: solo cuando certified === true se muestra "Certificada ·
 * X.X/10 · N DIDs" (nivel de revision comunitaria verificable, jamas un
 * oraculo de verdad); si no, solo el conteo crudo de emisores (N atestaciones).
 * CSP A-07: HTML escapado, sin inline JS/CSS.
 */
/**
 * Modelo estructurado del badge de certificación comunitaria (sin HTML).
 */
export interface CertificationBadgeModel {
  className: string;
  label: string;
  /** Texto del atributo title (null si no aplica). */
  title: string | null;
}

export function certificationBadgeModel(
  cert: { certified?: boolean; scoreOutOf10?: number; distinctIssuers?: number } | null | undefined,
  opts: { lang?: string } = {}
): CertificationBadgeModel | null {
  if (!cert) return null;
  const lang = opts.lang === "en" ? "en" : "es";
  const n = Math.max(0, Math.trunc(Number(cert.distinctIssuers ?? 0)));
  if (cert.certified === true) {
    const score = (Number(cert.scoreOutOf10 ?? 0)).toFixed(1);
    const label = lang === "en" ? `Certified · ${score}/10 · ${n} DIDs` : `Certificada · ${score}/10 · ${n} DIDs`;
    const title =
      lang === "en"
        ? `Community review level, verifiable offline: ${n} distinct DIDs with reputation signed ${score}/10. Not a truth guarantee.`
        : `Nivel de revisión comunitaria verificable offline: ${n} DIDs distintos con reputación firmaron ${score}/10. No es una garantía de veracidad.`;
    return { className: "badge badge-certified", label, title };
  }
  if (n > 0) {
    const label = lang === "en" ? `${n} attestations` : `${n} atestaciones`;
    return { className: "badge", label, title: null };
  }
  return null;
}

export function renderCertificationBadgeHtml(
  cert: { certified?: boolean; scoreOutOf10?: number; distinctIssuers?: number } | null | undefined,
  opts: { lang?: "es" | "en" } = {}
): string {
  const model = certificationBadgeModel(cert, opts);
  if (!model) return "";
  const title = model.title ? ` title="${escapeHtml(model.title)}"` : "";
  return `<span class="${model.className}"${title}>${escapeHtml(model.label)}</span>`;
}

export function renderRepostAttributionHtml(repostOf: PublicationRepostOf | null | undefined): string {
  if (!repostOf || !repostOf.url) return "";
  const label = escapeHtml(getRepostLabel(repostOf.kind));
  const mfClass = escapeHtml(getRepostMicroformatClass(repostOf.kind));
  let origin = repostOf.origin || "";
  if (!origin) {
    try {
      origin = new URL(repostOf.url).hostname;
    } catch {
      origin = "";
    }
  }
  const titleText = escapeHtml(repostOf.title || repostOf.url);
  const authorText = repostOf.author ? ` · ${escapeHtml(repostOf.author)}` : "";
  const originBadge = origin ? `<span class="badge">${escapeHtml(origin)}</span>` : "";
  const didBadge = repostOf.did ? ` <span class="badge" title="${escapeHtml(repostOf.did)}">DID</span>` : "";
  const excerptHtml = repostOf.excerpt
    ? `<blockquote class="pub-repost-excerpt">${escapeHtml(repostOf.excerpt)}</blockquote>`
    : "";

  return [
    `<aside class="pub-repost-card" aria-label="${label}">`,
    `  <p class="pub-repost-meta"><span class="badge">${label}</span> ${originBadge}${didBadge}${authorText}</p>`,
    `  <p class="pub-repost-link"><a class="${mfClass}" rel="noopener noreferrer" target="_blank" href="${escapeHtml(repostOf.url)}">${titleText}</a></p>`,
    excerptHtml ? `  ${excerptHtml}` : "",
    `</aside>`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function slugifyTitle(title: string): string {
  if (typeof title !== "string") return "publication";
  const slug = title
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_PUBLICATION_SLUG_LEN)
    .replace(/-+$/g, "");
  return slug || "publication";
}

export function validateFlairs(rawFlairs: unknown): { valid: true; flairs: string[] } | { valid: false; error: string } {
  if (rawFlairs === undefined) return { valid: true, flairs: [] };
  if (!Array.isArray(rawFlairs)) {
    return { valid: false, error: "flairs debe ser un arreglo de strings." };
  }
  if (rawFlairs.length > MAX_PUBLICATION_FLAIRS) {
    return { valid: false, error: `flairs no puede superar ${MAX_PUBLICATION_FLAIRS} elementos.` };
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawFlairs) {
    if (typeof item !== "string") {
      return { valid: false, error: "Cada flair debe ser un string." };
    }
    const trimmed = item.trim();
    if (trimmed.length < 1 || trimmed.length > MAX_PUBLICATION_FLAIR_LEN) {
      return { valid: false, error: `Cada flair debe tener entre 1 y ${MAX_PUBLICATION_FLAIR_LEN} caracteres.` };
    }
    if (trimmed.includes("<") || trimmed.includes(">") || CONTROL_CHAR_RE.test(trimmed)) {
      return { valid: false, error: "Los flairs no pueden contener <, > ni caracteres de control." };
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return { valid: true, flairs: out };
}

export interface PublicationValidationOptions {
  partial?: boolean;
  fixedSlug?: string;
  defaultLang?: "es" | "en";
}

export function validatePublicationInput(
  input: Record<string, unknown>,
  options: PublicationValidationOptions = {}
): { valid: true; value: Record<string, unknown> } | { valid: false; error: string } {
  const { partial = false, fixedSlug, defaultLang = "es" } = options;
  if (!input || typeof input !== "object") {
    return { valid: false, error: "El cuerpo debe ser un objeto JSON válido." };
  }

  let title: string | undefined;
  if (input.title !== undefined || !partial) {
    if (typeof input.title !== "string" || !input.title.trim()) {
      return { valid: false, error: "title es obligatorio y debe ser un texto no vacío." };
    }
    title = input.title.trim();
    if (title.length > MAX_PUBLICATION_TITLE_LEN) {
      return { valid: false, error: `title no puede superar ${MAX_PUBLICATION_TITLE_LEN} caracteres.` };
    }
  }

  let slug = fixedSlug;
  if (!slug) {
    if (typeof input.slug === "string" && input.slug.trim()) {
      slug = input.slug.trim().toLowerCase();
    } else if (!partial && title) {
      slug = slugifyTitle(title);
    }
  }
  if (slug !== undefined) {
    if (
      typeof slug !== "string" ||
      slug.length < 1 ||
      slug.length > MAX_PUBLICATION_SLUG_LEN ||
      !PUBLICATION_SLUG_RE.test(slug)
    ) {
      return {
        valid: false,
        error: `slug debe ser kebab-case válido (a-z, 0-9, guiones) de 1 a ${MAX_PUBLICATION_SLUG_LEN} caracteres.`,
      };
    }
  } else if (!partial) {
    return { valid: false, error: "slug es obligatorio." };
  }

  let description: string | undefined;
  if (input.description !== undefined || !partial) {
    const rawDesc = input.description ?? "";
    if (typeof rawDesc !== "string") {
      return { valid: false, error: "description debe ser texto." };
    }
    description = rawDesc.trim();
    if (description.length > MAX_PUBLICATION_DESC_LEN) {
      return { valid: false, error: `description no puede superar ${MAX_PUBLICATION_DESC_LEN} caracteres.` };
    }
  }

  let body: string | undefined;
  if (input.body !== undefined || !partial) {
    const rawBody = input.body ?? "";
    if (typeof rawBody !== "string") {
      return { valid: false, error: "body debe ser texto Markdown." };
    }
    const byteLen = new TextEncoder().encode(rawBody).length;
    if (byteLen > MAX_PUBLICATION_BODY_BYTES) {
      return { valid: false, error: "body supera el límite de 200 KiB." };
    }
    body = rawBody;
  }

  let flairs: string[] | undefined;
  if (input.flairs !== undefined || !partial) {
    const flairsCheck = validateFlairs(input.flairs);
    if (!flairsCheck.valid) return { valid: false, error: flairsCheck.error };
    flairs = flairsCheck.flairs;
  }

  let status: "draft" | "published" | undefined;
  if (input.status !== undefined || !partial) {
    const rawStatus = input.status ?? "draft";
    if (rawStatus !== "draft" && rawStatus !== "published") {
      return { valid: false, error: 'status debe ser "draft" o "published".' };
    }
    status = rawStatus;
  }

  let lang: "es" | "en" | undefined;
  if (input.lang !== undefined || !partial) {
    const rawLang = typeof input.lang === "string" && input.lang.trim() ? input.lang.trim().toLowerCase() : defaultLang;
    if (rawLang !== "es" && rawLang !== "en") {
      return { valid: false, error: 'lang debe ser "es" o "en".' };
    }
    lang = rawLang;
  }

  let pubDate: string | undefined;
  if (input.pubDate !== undefined) {
    if (typeof input.pubDate !== "string" || !Number.isFinite(Date.parse(input.pubDate))) {
      return { valid: false, error: "pubDate debe ser una fecha ISO-8601 válida." };
    }
    pubDate = new Date(input.pubDate).toISOString();
  } else if (!partial) {
    pubDate = new Date().toISOString();
  }

  let publishAt: string | null | undefined;
  if (input.publishAt !== undefined) {
    if (input.publishAt === null || (typeof input.publishAt === "string" && !input.publishAt.trim())) {
      publishAt = null;
    } else if (typeof input.publishAt === "string" && Number.isFinite(Date.parse(input.publishAt))) {
      publishAt = new Date(input.publishAt).toISOString();
    } else {
      return { valid: false, error: "publishAt debe ser una fecha ISO-8601 válida o null." };
    }
  } else if (!partial) {
    publishAt = null;
  }

  let repostOf: PublicationRepostOf | null | undefined;
  if (input.repostOf !== undefined) {
    const repostCheck = validateRepostOf(input.repostOf);
    if (!repostCheck.valid) return { valid: false, error: repostCheck.error };
    repostOf = repostCheck.value;
  } else if (!partial) {
    repostOf = null;
  }

  let provenance: PublicationProvenance | null | undefined;
  if (input.provenance !== undefined) {
    const provCheck = validateProvenanceFrontmatter(input.provenance);
    if (!provCheck.valid) return { valid: false, error: provCheck.error };
    provenance = provCheck.value;
  } else if (!partial) {
    provenance = null;
  }

  return {
    valid: true,
    value: {
      ...(slug !== undefined ? { slug } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(body !== undefined ? { body } : {}),
      ...(flairs !== undefined ? { flairs } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(lang !== undefined ? { lang } : {}),
      ...(pubDate !== undefined ? { pubDate } : {}),
      ...(publishAt !== undefined ? { publishAt } : {}),
      ...(repostOf !== undefined ? { repostOf } : {}),
      ...(provenance !== undefined ? { provenance } : {}),
    },
  };
}

export interface SchedulablePublication {
  status?: string;
  draft?: boolean;
  publishAt?: string | Date | null;
}

export function isPublicationLive(
  pub: SchedulablePublication | null | undefined,
  now: Date = new Date()
): boolean {
  if (!pub || typeof pub !== "object") return false;
  if (pub.draft === true) return false;
  if (pub.status !== undefined && pub.status !== "published") return false;
  if (pub.publishAt === undefined || pub.publishAt === null || pub.publishAt === "") {
    return true;
  }
  const ts = pub.publishAt instanceof Date ? pub.publishAt.getTime() : Date.parse(String(pub.publishAt));
  if (!Number.isFinite(ts)) return false;
  return ts <= now.getTime();
}

export function getPublicationDisplayStatus(
  pub: SchedulablePublication | null | undefined,
  now: Date = new Date()
): "draft" | "scheduled" | "published" {
  if (!pub || typeof pub !== "object") return "draft";
  if (pub.draft === true) return "draft";
  if (pub.status !== undefined && pub.status !== "published") return "draft";
  return isPublicationLive(pub, now) ? "published" : "scheduled";
}

export function escapeHtml(str: unknown): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function sanitizeMarkdownUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== "string") return null;
  const unescaped = rawUrl
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();

  if (!unescaped) return null;
  const normalized = unescaped.replace(/[\u0000-\u0020\u007f]+/g, "");
  if (!normalized) return null;
  if (normalized.startsWith("//")) return null;

  if (
    normalized.startsWith("/") ||
    normalized.startsWith("./") ||
    normalized.startsWith("../") ||
    normalized.startsWith("#")
  ) {
    return unescaped;
  }

  if (/^https?:\/\//i.test(normalized)) {
    return unescaped;
  }

  return null;
}

function renderInlineMarkdown(escapedLine: string): string {
  const codeSpans: string[] = [];
  let text = escapedLine.replace(/`([^`]+)`/g, (_m, code: string) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt: string, rawUrl: string) => {
    const safeUrl = sanitizeMarkdownUrl(rawUrl);
    if (!safeUrl) return escapeHtml(alt);
    // v0.10.0 (E3): atributos de media unificados (lazy + async) via el
    // helper zero-deps; sin srcset automatico aqui porque las variantes
    // responsivas deben existir en disco (convencion `<base>-<w>.<ext>`)
    // y el markdown no puede verificarlo.
    const attrs = buildImageAttributes({ src: safeUrl, alt });
    if (!attrs) return escapeHtml(alt);
    return `<img src="${escapeHtml(attrs.src)}" alt="${escapeHtml(attrs.alt)}" loading="${attrs.loading}" decoding="${attrs.decoding}" />`;
  });

  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, rawUrl: string) => {
    const safeUrl = sanitizeMarkdownUrl(rawUrl);
    if (!safeUrl) return label;
    const isExternal = /^https?:\/\//i.test(safeUrl);
    const rel = isExternal ? ' target="_blank" rel="noopener noreferrer"' : "";
    return `<a href="${escapeHtml(safeUrl)}"${rel}>${label}</a>`;
  });

  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx: string) => codeSpans[Number(idx)] ?? "");
  return text;
}

export function renderSafeMarkdown(markdown: string): string {
  if (typeof markdown !== "string" || !markdown.trim()) return "";
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const html: string[] = [];
  let inCodeBlock = false;
  let codeLines: string[] = [];
  let listMode: "ul" | "ol" | null = null;
  let paragraphLines: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    const content = paragraphLines.map((l) => renderInlineMarkdown(escapeHtml(l))).join("<br />");
    html.push(`<p>${content}</p>`);
    paragraphLines = [];
  };

  const flushList = () => {
    if (!listMode) return;
    html.push(listMode === "ul" ? "</ul>" : "</ol>");
    listMode = null;
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      flushParagraph();
      flushList();
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLines = [];
      } else {
        html.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        inCodeBlock = false;
        codeLines = [];
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      flushParagraph();
      flushList();
      html.push("<hr />");
      continue;
    }

    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      flushParagraph();
      flushList();
      const level = headingMatch[1].length;
      html.push(`<h${level}>${renderInlineMarkdown(escapeHtml(headingMatch[2].trim()))}</h${level}>`);
      continue;
    }

    const quoteMatch = line.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      flushParagraph();
      flushList();
      html.push(`<blockquote><p>${renderInlineMarkdown(escapeHtml(quoteMatch[1]))}</p></blockquote>`);
      continue;
    }

    const ulMatch = line.match(/^[-*]\s+(.+)$/);
    if (ulMatch) {
      flushParagraph();
      if (listMode !== "ul") {
        flushList();
        listMode = "ul";
        html.push("<ul>");
      }
      html.push(`<li>${renderInlineMarkdown(escapeHtml(ulMatch[1]))}</li>`);
      continue;
    }

    const olMatch = line.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      flushParagraph();
      if (listMode !== "ol") {
        flushList();
        listMode = "ol";
        html.push("<ol>");
      }
      html.push(`<li>${renderInlineMarkdown(escapeHtml(olMatch[1]))}</li>`);
      continue;
    }

    flushList();
    paragraphLines.push(line);
  }

  if (inCodeBlock) {
    html.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
  }
  flushParagraph();
  flushList();
  return html.join("\n");
}
