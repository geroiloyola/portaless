/**
 * Configurable public language switcher for Portaless sites (v1.1.0).
 *
 * - Works 100% statically on GitHub Pages ($0) and in Node Mode.
 * - Non-intrusive for satellites: renders NOTHING when 0 or 1 locales are configured.
 * - When a page declares hreflang alternates, links directly to the matching translated page;
 *   otherwise falls back cleanly to the configured base URL for that language.
 */

export interface PublicLocaleEntry {
  code: string;
  label: string;
  url: string;
}

export interface PageHreflangAlternate {
  hreflang: string;
  href: string;
}

export interface ResolvedPublicLocaleLink {
  code: string;
  label: string;
  href: string;
  active: boolean;
}

export const MAX_PUBLIC_LOCALES = 20;

const BCP47_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function cleanLabel(value: unknown): string {
  if (typeof value !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
}

export function cleanLocaleCode(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed.length > 24) return "";
  return BCP47_RE.test(trimmed) ? trimmed : "";
}

export function cleanLocaleUrl(value: unknown): string | null {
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
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:") return null;
      if (parsed.username || parsed.password) return null;
      return parsed.toString();
    } catch {
      return null;
    }
  }
  return null;
}

export function normalizePublicLocales(input: unknown): PublicLocaleEntry[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: PublicLocaleEntry[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const code = cleanLocaleCode(item.code);
    const label = cleanLabel(item.label);
    const url = cleanLocaleUrl(item.url);
    if (!code || !label || !url || seen.has(code)) continue;
    seen.add(code);
    out.push({ code, label, url });
    if (out.length >= MAX_PUBLIC_LOCALES) break;
  }
  return out;
}

function primarySubtag(code: string): string {
  return code.toLowerCase().split("-")[0] || "";
}

function findMatchingAlternate(
  code: string,
  alternates?: readonly PageHreflangAlternate[]
): string | null {
  if (!alternates || alternates.length === 0) return null;
  const target = code.toLowerCase();
  const exact = alternates.find(
    (alt) => alt.hreflang.toLowerCase() === target && cleanLocaleUrl(alt.href) !== null
  );
  if (exact) return exact.href;

  const targetPrimary = primarySubtag(target);
  const partial = alternates.find(
    (alt) =>
      alt.hreflang.toLowerCase() !== "x-default" &&
      primarySubtag(alt.hreflang) === targetPrimary &&
      cleanLocaleUrl(alt.href) !== null
  );
  return partial ? partial.href : null;
}

/**
 * Resolves visitor switcher links. Returns [] when fewer than 2 locales are configured
 * so single-language sites and satellites remain 100% unchanged.
 */
export function resolvePublicLocaleLinks(
  locales: readonly PublicLocaleEntry[],
  currentLocale: string,
  alternates?: readonly PageHreflangAlternate[]
): ResolvedPublicLocaleLink[] {
  const clean = normalizePublicLocales(locales);
  if (clean.length < 2) return [];

  const activeCode = currentLocale.trim().toLowerCase();
  const activePrimary = primarySubtag(activeCode);

  return clean.map((entry) => {
    const matchedAlt = findMatchingAlternate(entry.code, alternates);
    const isActive =
      entry.code === activeCode ||
      (primarySubtag(entry.code) === activePrimary && !clean.some((c) => c.code === activeCode));
    return {
      code: entry.code,
      label: entry.label,
      href: matchedAlt ?? entry.url,
      active: isActive,
    };
  });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[ch]!);
}

/**
 * Renders a sober, keyboard-accessible public language switcher (strict CSP A-07).
 * Returns "" when fewer than 2 locales are configured.
 */
export function renderPublicLocaleSwitcherHtml(
  locales: readonly PublicLocaleEntry[],
  currentLocale: string,
  alternates?: readonly PageHreflangAlternate[]
): string {
  const links = resolvePublicLocaleLinks(locales, currentLocale, alternates);
  if (links.length < 2) return "";

  const items = links
    .map((item) => {
      const currentAttr = item.active ? ' aria-current="page"' : "";
      const cls = item.active ? "public-locale-link public-locale-link--active" : "public-locale-link";
      return `<a class="${cls}" href="${escapeHtml(item.href)}" hreflang="${escapeHtml(item.code)}"${currentAttr}>${escapeHtml(item.label)}</a>`;
    })
    .join("");

  return `<nav class="public-locale-switcher" aria-label="Language" data-public-locale-switcher>${items}</nav>`;
}
