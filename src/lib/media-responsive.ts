// v0.10.0 (Fase 1A — E3): media esencial, zero-deps.
//
// Helpers PUROS para imagenes responsivas (srcset/sizes/lazy/async), fuentes
// AVIF con <picture> + fallback, y tarjetas de descarga PDF seguras. Los
// consume el build estatico (Astro) y los satelites: nunca importa paquetes
// npm ni servicios de imagen externos; las variantes responsivas siguen la
// convencion de nombres `<base>-<ancho>.<ext>` junto a la imagen original.
//
// Seguridad (CSP A-07): solo URLs http(s) o relativas seguras; se rechazan
// javascript:, data:, vbscript:, file: y "//". Los PDF nunca se incrustan en
// iframes ni visores JS: solo enlaces/tarjetas con rel="noopener noreferrer".

export interface ImageAttributes {
  src: string;
  alt: string;
  loading: "lazy" | "eager";
  decoding: "async" | "sync";
  srcset?: string;
  sizes?: string;
  width?: number;
  height?: number;
}

/** URLs de media permitidas: http(s), relativas y anclas. Nada mas. */
export function isSafeMediaUrl(rawUrl: string): boolean {
  const url = String(rawUrl ?? "").trim().replace(/[\u0000-\u0020\u007f]/g, "");
  if (!url) return false;
  if (url.startsWith("//")) return false;
  if (/^(javascript|data|vbscript|file|blob):/i.test(url)) return false;
  if (/^https?:\/\//i.test(url)) return true;
  if (url.startsWith("/") || url.startsWith("./") || url.startsWith("../") || url.startsWith("#")) return true;
  return false;
}

/** Ruta relativa sin query/hash para derivar variantes de nombre de archivo. */
function splitPath(src: string): { base: string; ext: string } {
  const clean = String(src ?? "").split(/[?#]/)[0];
  const dot = clean.lastIndexOf(".");
  const slash = clean.lastIndexOf("/");
  if (dot <= slash) return { base: clean, ext: "" };
  return { base: clean.slice(0, dot), ext: clean.slice(dot + 1).toLowerCase() };
}

export const DEFAULT_IMAGE_WIDTHS = [480, 800, 1200] as const;
export const DEFAULT_IMAGE_SIZES = "(max-width: 480px) 100vw, (max-width: 800px) 80vw, 1200px";

/**
 * srcset para una imagen LOCAL siguiendo la convencion `<base>-<ancho>.<ext>`:
 *   /uploads/foto.jpg + [480, 800] -> "/uploads/foto-480.jpg 480w, /uploads/foto-800.jpg 800w"
 * Solo incluye variantes locales (una URL remota no puede garantizar que las
 * variantes existan). Devuelve undefined si no hay variantes validas.
 */
export function buildSrcset(src: string, widths: readonly number[] = DEFAULT_IMAGE_WIDTHS): string | undefined {
  if (!isSafeMediaUrl(src) || !src.startsWith("/")) return undefined;
  const { base, ext } = splitPath(src);
  if (!ext) return undefined;
  const entries: string[] = [];
  for (const width of widths) {
    if (!Number.isFinite(width) || width <= 0) continue;
    entries.push(`${base}-${Math.round(width)}.${ext} ${Math.round(width)}w`);
  }
  return entries.length ? entries.join(", ") : undefined;
}

/**
 * Fuente AVIF equivalente para <picture><source type="image/avif">: la misma
 * ruta con extension .avif (solo imagenes locales). undefined si no aplica.
 */
export function avifSourceFor(src: string): string | undefined {
  if (!isSafeMediaUrl(src) || !src.startsWith("/")) return undefined;
  const { base } = splitPath(src);
  return `${base}.avif`;
}

export interface ResponsiveImageInput {
  src: string;
  alt: string;
  widths?: readonly number[];
  sizes?: string | undefined;
  eager?: boolean;
  /** Ancho/alto intrinsecos conocidos (evita layout shift). */
  width?: number;
  height?: number;
}

/**
 * Atributos listos para <img> (o el <img> interno de <picture>): lazy + async
 * por defecto, srcset/sizes solo cuando hay variantes configurables.
 */
export function buildImageAttributes(input: ResponsiveImageInput): ImageAttributes | null {
  if (!input || !isSafeMediaUrl(input.src)) return null;
  const alt = String(input.alt ?? "").trim();
  const srcset = input.widths ? buildSrcset(input.src, input.widths) : undefined;
  const sizes = srcset ? input.sizes ?? DEFAULT_IMAGE_SIZES : undefined;
  return {
    src: input.src,
    alt,
    loading: input.eager ? "eager" : "lazy",
    decoding: "async",
    ...(srcset ? { srcset } : {}),
    ...(sizes ? { sizes } : {}),
    ...(Number.isFinite(input.width) && input.width > 0 ? { width: Math.round(input.width as number) } : {}),
    ...(Number.isFinite(input.height) && input.height > 0 ? { height: Math.round(input.height as number) } : {}),
  };
}

export interface PdfCardData {
  href: string;
  label: string;
  sizeLabel?: string;
  rel: string;
  download: boolean;
}

/** Extensiones de documentos permitidos en tarjetas de descarga. */
export const ALLOWED_DOC_EXTENSIONS = ["pdf"] as const;

/**
 * Tarjeta de descarga PDF accesible y segura: valida la URL (sin esquemas
 * peligrosos) y la extension .pdf; nunca iframes ni visores JS. El enlace
 * lleva rel="noopener noreferrer" y download cuando es local.
 */
export function buildPdfCard(input: { href: string; label?: string; sizeLabel?: string }): PdfCardData | null {
  const raw = String(input?.href ?? "").trim();
  if (!isSafeMediaUrl(raw)) return null;
  const { ext } = splitPath(raw);
  if (!(ALLOWED_DOC_EXTENSIONS as readonly string[]).includes(ext)) return null;
  const isLocal = raw.startsWith("/") || raw.startsWith("./");
  return {
    href: raw,
    label: String(input.label ?? "Documento PDF").trim() || "Documento PDF",
    ...(input.sizeLabel ? { sizeLabel: String(input.sizeLabel).trim() } : {}),
    rel: "noopener noreferrer",
    download: isLocal,
  };
}
