// Pure publication validation & fail-closed XSS-safe Markdown renderer.
// Lives in src/lib/ so both Astro (src/pages/admin/publications.astro,
// including public-export stage) and Functions (functions/_shared/publications.js)
// share the exact same logic.

export const PUBLICATION_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_PUBLICATION_SLUG_LEN = 96;
export const MAX_PUBLICATION_TITLE_LEN = 160;
export const MAX_PUBLICATION_DESC_LEN = 320;
export const MAX_PUBLICATION_BODY_BYTES = 200 * 1024;
export const MAX_PUBLICATION_FLAIRS = 10;
export const MAX_PUBLICATION_FLAIR_LEN = 32;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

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
    return `<img src="${escapeHtml(safeUrl)}" alt="${alt}" loading="lazy" />`;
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
