/**
 * DOM controller for the admin language selector + `data-admin-i18n` translation.
 * Safe DOM updates only: textContent and attributes, zero inline styles.
 */
import {
  ADMIN_LANG_EVENT,
  adminLangButtonLabel,
  adminT,
  readAdminLang,
  resolveAdminLang,
  writeAdminLang,
  type AdminLang,
} from "./admin-i18n";

const ATTR_TARGETS: Array<[string, string]> = [
  ["data-admin-i18n-aria-label", "aria-label"],
  ["data-admin-i18n-title", "title"],
  ["data-admin-i18n-placeholder", "placeholder"],
];

function getStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function currentAdminLang(): AdminLang {
  return readAdminLang(getStorage());
}

export function applyAdminTranslations(root: ParentNode, lang: AdminLang): void {
  for (const el of root.querySelectorAll<HTMLElement>("[data-admin-i18n]")) {
    const key = el.getAttribute("data-admin-i18n");
    if (key) el.textContent = adminT(lang, key);
  }
  for (const [dataAttr, attr] of ATTR_TARGETS) {
    for (const el of root.querySelectorAll<HTMLElement>(`[${dataAttr}]`)) {
      const key = el.getAttribute(dataAttr);
      if (key) el.setAttribute(attr, adminT(lang, key));
    }
  }
}

function syncSelectors(lang: AdminLang): void {
  for (const box of document.querySelectorAll<HTMLElement>("[data-ad-lang]")) {
    const label = box.querySelector<HTMLElement>("[data-ad-lang-label]");
    if (label) label.textContent = adminLangButtonLabel(lang);
    const code = box.querySelector<HTMLElement>("[data-ad-lang-code]");
    if (code) code.textContent = lang.toUpperCase();
    box
      .querySelector<HTMLElement>("[data-ad-lang-menu]")
      ?.setAttribute("aria-label", adminT(lang, "lang.menu"));
    for (const opt of box.querySelectorAll<HTMLElement>("[data-ad-lang-option]")) {
      opt.setAttribute("aria-selected", opt.dataset.adLangOption === lang ? "true" : "false");
    }
  }
}

export function setAdminLang(lang: AdminLang, persist = true): void {
  const next = resolveAdminLang(lang);
  if (persist) writeAdminLang(getStorage(), next);
  document.documentElement.setAttribute("lang", next);
  syncSelectors(next);
  applyAdminTranslations(document, next);
  window.dispatchEvent(new CustomEvent(ADMIN_LANG_EVENT, { detail: { lang: next } }));
}

export function initAdminLang(): void {
  const boxes = Array.from(document.querySelectorAll<HTMLElement>("[data-ad-lang]"));

  function closeAll(restoreFocus = false): void {
    for (const box of boxes) {
      const menu = box.querySelector<HTMLElement>("[data-ad-lang-menu]");
      const trigger = box.querySelector<HTMLButtonElement>("[data-ad-lang-trigger]");
      if (menu && !menu.hidden) {
        menu.hidden = true;
        trigger?.setAttribute("aria-expanded", "false");
        if (restoreFocus) trigger?.focus();
      }
    }
  }

  for (const box of boxes) {
    const trigger = box.querySelector<HTMLButtonElement>("[data-ad-lang-trigger]");
    const menu = box.querySelector<HTMLElement>("[data-ad-lang-menu]");
    if (!trigger || !menu) continue;
    trigger.addEventListener("click", (event) => {
      event.stopPropagation();
      const willOpen = menu.hidden;
      closeAll();
      menu.hidden = !willOpen;
      trigger.setAttribute("aria-expanded", willOpen ? "true" : "false");
      if (willOpen) {
        (menu.querySelector<HTMLElement>('[aria-selected="true"]') ??
          menu.querySelector<HTMLElement>("[data-ad-lang-option]"))?.focus();
      }
    });
    for (const opt of menu.querySelectorAll<HTMLButtonElement>("[data-ad-lang-option]")) {
      opt.addEventListener("click", () => {
        setAdminLang(resolveAdminLang(opt.dataset.adLangOption));
        closeAll(true);
      });
    }
  }

  document.addEventListener("click", (event) => {
    const target = event.target as Node | null;
    if (boxes.some((b) => target && b.contains(target))) return;
    closeAll();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeAll(true);
  });

  setAdminLang(currentAdminLang(), false);
  syncEditorialNavCurrent();
}

/** Marks the matching editorial nav entry as current based on the route/query. */
export function syncEditorialNavCurrent(): void {
  const path = window.location.pathname.replace(/\/+$/, "");
  const params = new URLSearchParams(window.location.search);
  let id: string | null = null;
  if (path.endsWith("/admin/editorial")) {
    const view = params.get("view");
    id =
      view === "drafts" ? "pub-drafts"
      : view === "scheduled" ? "pub-scheduled"
      : view === "review" ? "pub-review"
      : "publications";
  } else if (path.endsWith("/admin/publications")) {
    id = params.get("new") === "manual" ? "pub-manual" : params.get("review") === "1" ? "pub-review" : "publications";
  }
  if (!id) return;
  const editorialIds = ["publications", "pub-drafts", "pub-scheduled", "pub-manual", "pub-review"];
  for (const link of document.querySelectorAll<HTMLElement>("[data-ad-nav-id]")) {
    const linkId = link.getAttribute("data-ad-nav-id") || "";
    if (!editorialIds.includes(linkId)) continue;
    if (linkId === id) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}
