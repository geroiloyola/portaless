/**
 * Actionable, CSP-safe error and publish-status helpers for /admin/ screens.
 *
 * - Parses `{ error, message, hint }` JSON payloads (matching functions/_shared/config-errors.js).
 * - Translates known machine error codes and publish banners using src/lib/admin/i18n.ts
 *   (en, es, zh, pt), falling back cleanly to server `message` + `hint` for unknown codes.
 * - Renders accessible `role="alert"` and `role="status"` blocks using safe DOM APIs only
 *   (createElement, textContent, replaceChildren; zero inline style attributes).
 * - Never echoes or exposes secret values.
 */

import { hasAdminUiKey, readAdminUiLang, tAdmin, type AdminUiLang } from "./i18n";

export interface AdminErrorView {
  code: string | null;
  message: string;
  hint: string | null;
}

export interface GitHubPublishBannerOptions {
  liveUrl?: string | null;
  repo?: string | null;
  filePath?: string | null;
  statusClass?: string;
  lang?: AdminUiLang;
}

export const NETWORK_ERROR_MESSAGE =
  "Could not connect to the server. Check your internet connection and try again.";

function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isNetworkFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    err.name === "TypeError" ||
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("load failed") ||
    msg.includes("network request failed")
  );
}

function resolveLang(lang?: AdminUiLang): AdminUiLang {
  return lang ?? readAdminUiLang();
}

function translateKnownCode(code: string, lang: AdminUiLang): { message: string; hint: string | null } | null {
  const msgKey = `error.${code}.message`;
  if (!hasAdminUiKey(msgKey)) return null;
  const hintKey = `error.${code}.hint`;
  return {
    message: tAdmin(msgKey, lang),
    hint: hasAdminUiKey(hintKey) ? tAdmin(hintKey, lang) : null,
  };
}

/**
 * Extracts a clear `{ code, message, hint }` object from an API JSON body, Error, or HTTP status.
 */
export function extractAdminError(input: unknown, status?: number, lang?: AdminUiLang): AdminErrorView {
  const activeLang = resolveLang(lang);

  if (input && typeof input === "object" && !(input instanceof Error)) {
    const record = input as Record<string, unknown>;
    const code = cleanText(record.error);
    const serverMessage = cleanText(record.message);
    const serverHint = cleanText(record.hint);

    if (code) {
      const translated = translateKnownCode(code, activeLang);
      if (translated) {
        return {
          code,
          message: activeLang === "en" && serverMessage ? serverMessage : translated.message,
          hint: activeLang === "en" && serverHint ? serverHint : (translated.hint ?? serverHint),
        };
      }
    }

    if (serverMessage) {
      return { code, message: serverMessage, hint: serverHint };
    }
    if (code) {
      return {
        code,
        message: `Request failed (${code}).`,
        hint: serverHint,
      };
    }
  }

  if (input instanceof Error) {
    if (isNetworkFailure(input)) {
      return { code: "network_error", message: tAdmin("error.network.message", activeLang), hint: null };
    }
    const msg = cleanText(input.message);
    if (msg) {
      return { code: null, message: msg, hint: null };
    }
  }

  if (typeof input === "string") {
    const text = cleanText(input);
    if (text) {
      return { code: null, message: text, hint: null };
    }
  }

  if (typeof status === "number" && status > 0) {
    if (status === 401) {
      return { code: "unauthorized", message: tAdmin("error.unauthorized.message", activeLang), hint: null };
    }
    if (status === 403) {
      return { code: "forbidden", message: tAdmin("error.forbidden.message", activeLang), hint: null };
    }
    if (status === 404) {
      return { code: "not_found", message: tAdmin("error.not_found.message", activeLang), hint: null };
    }
    if (status >= 500) {
      return {
        code: `http_${status}`,
        message: `The server could not complete this request (HTTP ${status}).`,
        hint: "Try again in a moment, or check your server configuration if the issue continues.",
      };
    }
    return {
      code: `http_${status}`,
      message: `Request failed (HTTP ${status}).`,
      hint: null,
    };
  }

  return { code: "network_error", message: tAdmin("error.network.message", activeLang), hint: null };
}

/**
 * Safely parses an unsuccessful Fetch Response into an `AdminErrorView`.
 */
export async function parseAdminErrorResponse(res: Response, lang?: AdminUiLang): Promise<AdminErrorView> {
  try {
    const body = await res.clone().json();
    return extractAdminError(body, res.status, lang);
  } catch {
    return extractAdminError(null, res.status, lang);
  }
}

/**
 * Renders an accessible `role="alert"` block with primary `message` and optional `hint`.
 * Uses safe DOM APIs exclusively (strict CSP A-07).
 */
export function renderAdminErrorAlert(container: HTMLElement, err: AdminErrorView): void {
  const doc = container.ownerDocument;
  container.setAttribute("role", "alert");
  container.setAttribute("aria-live", "assertive");
  container.classList.add("ad-error-alert");
  container.hidden = false;

  const nodes: Node[] = [];
  const msgEl = doc.createElement("p");
  msgEl.className = "ad-error-alert__msg";
  msgEl.textContent = err.message;
  nodes.push(msgEl);

  if (err.hint) {
    const hintEl = doc.createElement("p");
    hintEl.className = "ad-error-alert__hint";
    hintEl.textContent = err.hint;
    nodes.push(hintEl);
  }

  container.replaceChildren(...nodes);
}

/**
 * Clears and hides an alert container safely.
 */
export function clearAdminErrorAlert(container: HTMLElement): void {
  container.replaceChildren();
  container.hidden = true;
}

const VALID_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function isSafeHttpUrl(url: string): boolean {
  return url.startsWith("/") || url.startsWith("https://") || url.startsWith("http://");
}

/**
 * Renders a clear, CSP-safe confirmation banner after saving in GitHub Direct Mode.
 */
export function renderGitHubPublishBanner(
  container: HTMLElement,
  opts: GitHubPublishBannerOptions = {}
): void {
  const activeLang = resolveLang(opts.lang);
  const doc = container.ownerDocument;
  container.setAttribute("role", "status");
  container.setAttribute("aria-live", "polite");
  if (opts.statusClass) {
    container.className = opts.statusClass;
  }
  container.classList.add("ad-gh-publish-banner");
  container.hidden = false;

  const nodes: Node[] = [];

  const textEl = doc.createElement("span");
  textEl.className = "ad-gh-publish-banner__text";
  textEl.textContent = opts.filePath
    ? tAdmin("publish.savedToGithubWithFile", activeLang, { filePath: opts.filePath })
    : tAdmin("publish.savedToGithub", activeLang);
  nodes.push(textEl);

  const actions = doc.createElement("span");
  actions.className = "ad-gh-publish-banner__links";

  if (opts.liveUrl && isSafeHttpUrl(opts.liveUrl)) {
    const liveLink = doc.createElement("a");
    liveLink.className = "ad-gh-publish-banner__link";
    liveLink.href = opts.liveUrl;
    liveLink.target = "_blank";
    liveLink.rel = "noopener noreferrer";
    liveLink.textContent = tAdmin("publish.viewLivePage", activeLang);
    actions.appendChild(liveLink);
  }

  if (opts.repo && VALID_REPO_RE.test(opts.repo)) {
    const actionsLink = doc.createElement("a");
    actionsLink.className = "ad-gh-publish-banner__link";
    actionsLink.href = `https://github.com/${opts.repo}/actions`;
    actionsLink.target = "_blank";
    actionsLink.rel = "noopener noreferrer";
    actionsLink.textContent = tAdmin("publish.watchActions", activeLang);
    actions.appendChild(actionsLink);
  }

  if (actions.childNodes.length > 0) {
    nodes.push(actions);
  }

  container.replaceChildren(...nodes);
}
