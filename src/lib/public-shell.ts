import { homeLabel, postsLabel, exploreLabel } from "./site-lang";
import { isMultilingual, localePath, otherLocales, t, type Locale } from "./i18n";
import { normalizeNavLinks, type HeaderNavLink } from "./header-config";
import {
  renderPublicLocaleSwitcherHtml,
  type PageHreflangAlternate,
  type PublicLocaleEntry,
} from "./public-locales";
import {
  headerContextActionHtml,
  headerMenuButtonHtml,
  headerMoreButtonHtml,
  headerPopoverItemHtml,
  headerPrimaryActionHtml,
  langNoticeHtml,
  NAV_ICONS,
  navIconHtml,
  type HeaderContext,
  type HeaderPrimaryAction,
} from "./atomic-responsive-icons";

export interface PublicHeaderOptions {
  base?: string;
  locale: Locale;
  hasPosts: boolean;
  commerceEnabled: boolean;
  context?: HeaderContext;
  alternatePath?: string;
  languageAlternate?: { hreflang: string; href: string; label?: string; compact?: boolean };
  /** Titulo editable del sitio (default "Portaless"). */
  siteTitle?: string;
  /** Unica accion visible a la derecha; el resto va al popover "...". */
  primaryAction?: HeaderPrimaryAction;
  /** Enlaces configurables del menu (=); vacio/omitido usa los predeterminados. */
  navLinks?: HeaderNavLink[];
  /** Enlaces configurables del menu (=) para locale === "en" (opcional). */
  navLinksEn?: HeaderNavLink[];
  /** Optional visitor-facing locales configured by the admin (renders only when >= 2). */
  publicLocales?: PublicLocaleEntry[];
  /** Optional hreflang alternates for the current page. */
  pageAlternates?: PageHreflangAlternate[];
}

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

/** One semantic header contract consumed by both Astro and the Node PageStore shell. */
export function renderPublicHeaderHtml(options: PublicHeaderOptions): string {
  const { locale, hasPosts, commerceEnabled, alternatePath, languageAlternate } = options;
  const base = options.base ?? "/";
  const baseNoSlash = base.replace(/\/+$/, "");
  const others = otherLocales(locale);
  const localized = Boolean(languageAlternate) || Boolean(alternatePath);
  const showSwitcher = isMultilingual() && localized && others.length > 0;
  const renderSwitcher = Boolean(languageAlternate) || showSwitcher;
  const showNotice = isMultilingual() && !localized && others.length > 0;
  const other = others[0] ?? locale;
  const switcher = languageAlternate
    ? languageAlternate
    : { href: `${baseNoSlash}${localePath(other, alternatePath ?? "/")}`, hreflang: other };
  const switcherText = languageAlternate?.label ?? t(locale, "home.otherLocaleName");
  const switcherAria = languageAlternate?.label
    ? `${locale === "es" ? "Cambiar idioma a" : "Switch language to"} ${languageAlternate.label}`
    : t(locale, "home.otherLocaleAria");
  const es = locale === "es";
  const siteTitle = (options.siteTitle ?? "").trim() || "Portaless";
  const primary: HeaderPrimaryAction = options.primaryAction ?? "theme";
  const menuId = "site-menu";
  const moreId = "site-more";
  const enLinks = normalizeNavLinks(options.navLinksEn);
  const baseLinks = normalizeNavLinks(options.navLinks);
  const customLinks = locale === "en" && enLinks.length > 0 ? enLinks : baseLinks;
  const isDefaultPinnedHref = (href: string) => /^(\/(?:en|es))?\/(explore|publications|blog)(\/|$)/i.test(href);
  const hasExplicitPinned = customLinks.some((l) => l.pinned === true);

  let pinnedHtml = "";
  let navContent = "";
  let hasUnpinned = false;

  if (customLinks.length > 0) {
    const pinnedSet = new Set<HeaderNavLink>();
    for (const link of customLinks) {
      if (hasExplicitPinned ? link.pinned === true : isDefaultPinnedHref(link.href)) {
        pinnedSet.add(link);
        if (!hasExplicitPinned && pinnedSet.size >= 3) break;
      }
    }
    hasUnpinned = customLinks.some((l) => !pinnedSet.has(l));
    pinnedHtml = Array.from(pinnedSet)
      .map((link) => {
        const rel = link.href.startsWith("https://") ? ' rel="noopener noreferrer"' : "";
        return `<a class="nav-link-pinned" href="${escapeHtml(link.href)}"${rel}>${escapeHtml(link.label)}</a>`;
      })
      .join("");
    navContent = customLinks
      .map((link) => {
        const rel = link.href.startsWith("https://") ? ' rel="noopener noreferrer"' : "";
        const pinnedCls = pinnedSet.has(link) ? " nav-link--pinned" : "";
        return `<a class="nav-link${pinnedCls}" href="${escapeHtml(link.href)}"${rel}><span class="nav-txt">${escapeHtml(link.label)}</span></a>`;
      })
      .join("");
  } else {
    const pinnedDefaults: string[] = [];
    if (hasPosts) {
      pinnedDefaults.push(
        `<a class="nav-link-pinned" href="${escapeHtml(`${base}blog/`)}">${escapeHtml(postsLabel(locale))}</a>`
      );
    }
    pinnedDefaults.push(
      `<a class="nav-link-pinned" href="${escapeHtml(`${base}explore/`)}">${escapeHtml(exploreLabel(locale))}</a>`
    );
    pinnedHtml = pinnedDefaults.join("");
    hasUnpinned = true;
    navContent = [
      `<a class="nav-link nav-link-profile" href="${escapeHtml(base)}">${es ? "Perfil" : "Profile"}</a>`,
      hasPosts
        ? `<a class="nav-link nav-link--pinned" href="${escapeHtml(`${base}blog/`)}">${navIconHtml(NAV_ICONS.posts)}<span class="nav-txt">${escapeHtml(postsLabel(locale))}</span></a>`
        : "",
      `<a class="nav-link nav-link--pinned" href="${escapeHtml(`${base}explore/`)}">${navIconHtml(NAV_ICONS.explore)}<span class="nav-txt">${escapeHtml(exploreLabel(locale))}</span></a>`,
      commerceEnabled
        ? `<a class="nav-link nav-link-commerce" href="${escapeHtml(`${base}tienda/`)}">${navIconHtml(NAV_ICONS.shop)}<span class="nav-txt">Tienda</span></a>`
        : "",
    ].join("");
  }

  const pinnedNav = pinnedHtml
    ? `<div class="site-nav-pinned" role="group" aria-label="${escapeHtml(es ? "Enlaces destacados" : "Pinned navigation")}">${pinnedHtml}</div>`
    : "";
  const brand = `<a class="brand nav-home" href="${escapeHtml(base)}" aria-label="${escapeHtml(`${homeLabel(locale)} — ${siteTitle}`)}"><span class="brand-text">${escapeHtml(siteTitle)}</span></a>`;
  const menuLabel = es ? "Abrir menú de navegación" : "Open navigation menu";
  const moreLabel = es ? "Más acciones" : "More actions";
  const themeLabel = es ? "Modo oscuro" : "Dark mode";
  const shareLabel = es ? "Compartir" : "Share";
  const langHref = switcher.href;
  const langItem = { label: switcherText, href: langHref, hreflang: switcher.hreflang, ariaLabel: switcherAria };

  const headerCtx = options.context === "shop" || options.context === "map" ? options.context : null;
  const primaryHtml =
    primary === "none"
      ? ""
      : primary === "theme"
        ? headerPrimaryActionHtml("theme", { label: es ? "Cambiar modo claro/oscuro" : "Toggle light/dark mode" })
        : primary === "share"
          ? headerPrimaryActionHtml("share", { label: es ? "Compartir este enlace" : "Share this link" })
          : renderSwitcher
            ? headerPrimaryActionHtml("language", { label: switcherAria, href: langHref, hreflang: switcher.hreflang })
            : "";
  const popoverItems = [
    primary !== "language" && renderSwitcher ? headerPopoverItemHtml("language", langItem) : "",
    primary !== "share" ? headerPopoverItemHtml("share", { label: shareLabel, ariaLabel: es ? "Compartir este enlace" : "Share this link" }) : "",
    primary !== "theme" ? headerPopoverItemHtml("theme", { label: themeLabel, ariaLabel: es ? "Cambiar modo claro/oscuro" : "Toggle light/dark mode" }) : "",
  ].join("");
  const more = popoverItems
    ? `<div class="header-more">${headerMoreButtonHtml(moreId, moreLabel)}<div class="header-popover" id="${moreId}" role="menu" aria-label="${escapeHtml(moreLabel)}" data-header-popover>${popoverItems}</div></div>`
    : "";
  const publicLocaleSwitcherHtml = renderPublicLocaleSwitcherHtml(
    options.publicLocales ?? [],
    locale,
    options.pageAlternates
  );
  const actions = [publicLocaleSwitcherHtml, headerContextActionHtml(headerCtx, base), primaryHtml, more].join("");
  const unpinnedAttr = hasUnpinned ? ' data-has-unpinned="true"' : "";

  return `<header class="site-header"><div class="site-header-row"><div class="header-left">${headerMenuButtonHtml(menuId, menuLabel)}${brand}${pinnedNav}<nav class="site-nav" id="${menuId}" aria-label="${escapeHtml(es ? "Navegación principal" : "Primary navigation")}" data-header-menu${unpinnedAttr}>${navContent}</nav></div><div class="header-right" role="group" aria-label="${escapeHtml(es ? "Acciones del sitio" : "Site actions")}">${actions}</div></div>${showNotice ? langNoticeHtml({ text: t(locale, "lang.notice") }) : ""}</header>`;
}
