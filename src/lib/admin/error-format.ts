/**
 * Actionable, CSP-safe error and publish-status helpers for /admin/ screens.
 *
 * - Parses `{ error, message, hint }` JSON payloads (matching functions/_shared/config-errors.js).
 * - Renders accessible `role="alert"` and `role="status"` blocks using safe DOM APIs only
 *   (createElement, textContent, replaceChildren; zero inline style attributes).
 * - Never echoes or exposes secret values.
 */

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
}

export const NETWORK_ERROR_MESSAGE =
  "Could not connect to the server. Check your internet connection and try again.";

const CODE_FALLBACKS: Record<string, string> = {
  unauthorized: "Your session expired. Sign in again to continue.",
  forbidden: "Your account does not have permission to perform this action.",
  not_found: "The requested item could not be found.",
  conflict: "This item changed since you opened it. Reload or save a copy before retrying.",
  rate_limited: "Too many requests right now. Wait a moment and try again.",
  invalid_credentials: "Incorrect username or password.",
};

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

/**
 * Extracts a clear `{ code, message, hint }` object from an API JSON body, Error, or HTTP status.
 */
export function extractAdminError(input: unknown, status?: number): AdminErrorView {
  if (input && typeof input === "object" && !(input instanceof Error)) {
    const record = input as Record<string, unknown>;
    const code = cleanText(record.error);
    const message = cleanText(record.message);
    const hint = cleanText(record.hint);

    if (message) {
      return { code, message, hint };
    }
    if (code) {
      return {
        code,
        message: CODE_FALLBACKS[code] ?? `Request failed (${code}).`,
        hint,
      };
    }
  }

  if (input instanceof Error) {
    if (isNetworkFailure(input)) {
      return { code: "network_error", message: NETWORK_ERROR_MESSAGE, hint: null };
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
      return { code: "unauthorized", message: CODE_FALLBACKS.unauthorized, hint: null };
    }
    if (status === 403) {
      return { code: "forbidden", message: CODE_FALLBACKS.forbidden, hint: null };
    }
    if (status === 404) {
      return { code: "not_found", message: CODE_FALLBACKS.not_found, hint: null };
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

  return { code: "network_error", message: NETWORK_ERROR_MESSAGE, hint: null };
}

/**
 * Safely parses an unsuccessful Fetch Response into an `AdminErrorView`.
 */
export async function parseAdminErrorResponse(res: Response): Promise<AdminErrorView> {
  try {
    const body = await res.clone().json();
    return extractAdminError(body, res.status);
  } catch {
    return extractAdminError(null, res.status);
  }
}

/**
 * Renders an accessible `role="alert"` block with primary `message` and optional `hint`.
 * Uses DOM APIs exclusively (strict CSP A-07).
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
  const suffix = opts.filePath ? ` (${opts.filePath})` : "";
  textEl.textContent = `Saved to GitHub${suffix}. Your live site updates automatically in about 1 minute.`;
  nodes.push(textEl);

  const actions = doc.createElement("span");
  actions.className = "ad-gh-publish-banner__links";

  if (opts.liveUrl && isSafeHttpUrl(opts.liveUrl)) {
    const liveLink = doc.createElement("a");
    liveLink.className = "ad-gh-publish-banner__link";
    liveLink.href = opts.liveUrl;
    liveLink.target = "_blank";
    liveLink.rel = "noopener noreferrer";
    liveLink.textContent = "View live page";
    actions.appendChild(liveLink);
  }

  if (opts.repo && VALID_REPO_RE.test(opts.repo)) {
    const actionsLink = doc.createElement("a");
    actionsLink.className = "ad-gh-publish-banner__link";
    actionsLink.href = `https://github.com/${opts.repo}/actions`;
    actionsLink.target = "_blank";
    actionsLink.rel = "noopener noreferrer";
    actionsLink.textContent = "Watch publish progress on GitHub Actions";
    actions.appendChild(actionsLink);
  }

  if (actions.childNodes.length > 0) {
    nodes.push(actions);
  }

  container.replaceChildren(...nodes);
}
