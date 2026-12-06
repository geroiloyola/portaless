import type { HeaderPrimaryAction } from "./atomic-responsive-icons";
import { normalizePublicLocales, type PublicLocaleEntry } from "./public-locales";

export interface HeaderNavLink {
  label: string;
  href: string;
  pinned?: boolean;
}

/**
 * Configuracion editable del header publico, tema del ecosistema y buscador
 * de /explore/. Vive en un JSON versionado (src/config/header.json) protegido
 * en userOwnedPaths de core-manifest.json: funciona igual en GitHub Pages
 * estatico y en nodos D1/SQLite, sin migraciones de esquema.
 */
export interface HeaderConfig {
  siteTitle: string;
  siteHandle: string;
  siteSummary: string;
  headerPrimaryAction: HeaderPrimaryAction;
  exploreSearchEnabled: boolean;
  exploreSearchPlaceholderName: string;
  exploreShowNetwork: boolean;
  ecosystemTheme: string;
  navLinks: HeaderNavLink[];
  navLinksEn: HeaderNavLink[];
  publicLocales: PublicLocaleEntry[];
}

export const DEFAULT_HEADER_CONFIG: HeaderConfig = {
  siteTitle: "Portaless",
  siteHandle: "",
  siteSummary: "",
  headerPrimaryAction: "theme",
  exploreSearchEnabled: true,
  exploreSearchPlaceholderName: "",
  exploreShowNetwork: false,
  ecosystemTheme: "",
  navLinks: [],
  navLinksEn: [],
  publicLocales: [],
};

export const MAX_HEADER_NAV_LINKS = 10;

const ACTIONS: readonly HeaderPrimaryAction[] = ["theme", "share", "language", "none"];
const THEME_SLUG_RE = /^[a-z0-9-]+$/;
const SITE_HANDLE_RE = /^[a-z0-9_-]{1,32}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Fail-closed: solo slugs seguros [a-z0-9-]+ de hasta 40 chars; invalido => "". */
export function cleanThemeSlug(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed.length > 40) return "";
  return THEME_SLUG_RE.test(trimmed) ? trimmed : "";
}

/** Fail-closed: handle ActivityPub [a-z0-9_-]{1,32} sin @ inicial; invalido => "". */
export function cleanSiteHandle(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().toLowerCase().replace(/^@+/, "");
  if (!trimmed || trimmed.length > 32) return "";
  return SITE_HANDLE_RE.test(trimmed) ? trimmed : "";
}

function isDisallowedHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h === "0.0.0.0" || h === "::1" || h.endsWith(".local")) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^(fc|fd|fe80):/i.test(h)) return true;
  return false;
}

/**
 * Valida estrictamente un href del menu (=): solo rutas relativas internas (/...)
 * o URLs https:// publicas. Rechaza javascript:, data:, http://, //protocol-relative y HTML.
 */
export function cleanNavHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200) return null;
  if (CONTROL_CHAR_RE.test(trimmed) || /[<>"']/.test(trimmed)) return null;

  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) return null;
    return trimmed;
  }

  if (/^https:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (url.protocol !== "https:") return null;
      if (url.username || url.password) return null;
      if (isDisallowedHost(url.hostname)) return null;
      return url.toString();
    } catch {
      return null;
    }
  }

  return null;
}

export function normalizeNavLinks(input: unknown): HeaderNavLink[] {
  if (!Array.isArray(input)) return [];
  const out: HeaderNavLink[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const label = cleanText(item.label, 40);
    const href = cleanNavHref(item.href);
    if (!label || !href) continue;
    const entry: HeaderNavLink = { label, href };
    if (item.pinned === true) entry.pinned = true;
    out.push(entry);
    if (out.length >= MAX_HEADER_NAV_LINKS) break;
  }
  return out;
}

/** Fail-closed: cualquier valor invalido cae al default, nunca se propaga. */
export function normalizeHeaderConfig(input: unknown): HeaderConfig {
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const action = ACTIONS.includes(raw.headerPrimaryAction as HeaderPrimaryAction)
    ? (raw.headerPrimaryAction as HeaderPrimaryAction)
    : DEFAULT_HEADER_CONFIG.headerPrimaryAction;
  return {
    siteTitle: cleanText(raw.siteTitle, 60) || DEFAULT_HEADER_CONFIG.siteTitle,
    siteHandle: cleanSiteHandle(raw.siteHandle),
    siteSummary: cleanText(raw.siteSummary, 240),
    headerPrimaryAction: action,
    exploreSearchEnabled: raw.exploreSearchEnabled === false ? false : true,
    exploreSearchPlaceholderName: cleanText(raw.exploreSearchPlaceholderName, 60),
    exploreShowNetwork: raw.exploreShowNetwork === true,
    ecosystemTheme: cleanThemeSlug(raw.ecosystemTheme),
    navLinks: normalizeNavLinks(raw.navLinks),
    navLinksEn: normalizeNavLinks(raw.navLinksEn),
    publicLocales: normalizePublicLocales(raw.publicLocales),
  };
}
