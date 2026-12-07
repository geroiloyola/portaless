/**
 * Stackable, CSP-safe toast notifications for /admin/ (v1.2.0 Block A).
 *
 * - Builds all DOM nodes exclusively via createElement / textContent (zero raw HTML, zero inline styles).
 * - Uses role="status" (aria-live="polite") for info/success/warning and role="alert" (aria-live="assertive") for error.
 * - Includes an accessible dismiss button (>= 44px on mobile) and respects prefers-reduced-motion via external CSS.
 */

import { readAdminUiLang, tAdmin, type AdminUiLang } from "./i18n";

export type AdminToastKind = "info" | "success" | "warning" | "error";

export interface ShowToastOptions {
  kind: AdminToastKind;
  message: string;
  detail?: string;
  actionLabel?: string;
  actionHref?: string;
  durationMs?: number;
  lang?: AdminUiLang;
  root?: ParentNode & { ownerDocument?: Document | null };
}

export interface ToastHandle {
  element: HTMLElement;
  dismiss: () => void;
}

const DEFAULT_DURATION_MS = 4500;

function isSafeHref(href: string): boolean {
  const trimmed = href.trim();
  return trimmed.startsWith("/") || trimmed.startsWith("https://") || trimmed.startsWith("http://");
}

function getToastRegion(doc: Document, containerRoot?: ParentNode): HTMLElement {
  const existing = (containerRoot ?? doc).querySelector<HTMLElement>("[data-ad-toast-region]");
  if (existing) return existing;

  const region = doc.createElement("div");
  region.className = "ad-toast-region";
  region.setAttribute("data-ad-toast-region", "");
  if (containerRoot && "appendChild" in containerRoot) {
    (containerRoot as HTMLElement).appendChild(region);
  } else {
    doc.body.appendChild(region);
  }
  return region;
}

export function showToast(opts: ShowToastOptions): ToastHandle {
  const doc = opts.root?.ownerDocument ?? document;
  const lang = opts.lang ?? readAdminUiLang();
  const region = getToastRegion(doc, opts.root);

  const toast = doc.createElement("div");
  toast.className = `ad-toast ad-toast--${opts.kind}`;
  toast.setAttribute("data-ad-toast", opts.kind);
  toast.setAttribute("role", opts.kind === "error" ? "alert" : "status");
  toast.setAttribute("aria-live", opts.kind === "error" ? "assertive" : "polite");

  const body = doc.createElement("div");
  body.className = "ad-toast__body";

  const msgEl = doc.createElement("p");
  msgEl.className = "ad-toast__msg";
  msgEl.textContent = opts.message;
  body.appendChild(msgEl);

  if (opts.detail && opts.detail.trim().length > 0) {
    const detailEl = doc.createElement("p");
    detailEl.className = "ad-toast__detail";
    detailEl.textContent = opts.detail.trim();
    body.appendChild(detailEl);
  }

  if (opts.actionLabel && opts.actionHref && isSafeHref(opts.actionHref)) {
    const actionLink = doc.createElement("a");
    actionLink.className = "ad-toast__action";
    actionLink.href = opts.actionHref.trim();
    if (opts.actionHref.trim().startsWith("http")) {
      actionLink.target = "_blank";
      actionLink.rel = "noopener noreferrer";
    }
    actionLink.textContent = opts.actionLabel;
    body.appendChild(actionLink);
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let dismissed = false;

  function dismiss(): void {
    if (dismissed) return;
    dismissed = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    toast.remove();
  }

  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ad-toast__close";
  closeBtn.setAttribute("data-ad-toast-close", "");
  closeBtn.setAttribute("aria-label", tAdmin("toast.dismiss", lang));
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", dismiss);

  toast.append(body, closeBtn);
  region.appendChild(toast);

  const duration = opts.durationMs ?? DEFAULT_DURATION_MS;
  if (duration > 0) {
    timer = setTimeout(dismiss, duration);
  }

  return { element: toast, dismiss };
}
