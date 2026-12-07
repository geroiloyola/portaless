/**
 * Persistent Simple vs Pro mode controller for /admin/ (v1.2.0 Block A).
 *
 * - Persists user preference in localStorage under `portaless_admin_mode` ("simple" | "pro").
 * - Reflects active mode on `<html data-admin-mode="simple|pro">`.
 * - Pro-only UI elements use `data-admin-tier="pro"` and are toggled via external CSS only
 *   (strict CSP A-07, zero inline style attributes).
 */

export const ADMIN_MODE_STORAGE_KEY = "portaless_admin_mode";
export const ADMIN_MODE_EVENT = "portaless:admin-mode-changed";

export const ADMIN_UI_MODES = ["simple", "pro"] as const;
export type AdminUiMode = (typeof ADMIN_UI_MODES)[number];

export function resolveAdminMode(raw?: string | null): AdminUiMode {
  if (typeof raw !== "string") return "simple";
  const normalized = raw.trim().toLowerCase();
  return normalized === "pro" ? "pro" : "simple";
}

function safeStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore storage restrictions
  }
  return null;
}

export function readAdminMode(
  storage: Pick<Storage, "getItem"> | null = safeStorage()
): AdminUiMode {
  try {
    return resolveAdminMode(storage?.getItem(ADMIN_MODE_STORAGE_KEY));
  } catch {
    return "simple";
  }
}

export function writeAdminMode(
  mode: string,
  storage: Pick<Storage, "setItem"> | null = safeStorage()
): AdminUiMode {
  const resolved = resolveAdminMode(mode);
  try {
    storage?.setItem(ADMIN_MODE_STORAGE_KEY, resolved);
  } catch {
    // ignore quota or private-browsing errors
  }
  return resolved;
}

export function applyAdminMode(mode: AdminUiMode, root: Document = document): AdminUiMode {
  const resolved = resolveAdminMode(mode);
  root.documentElement.setAttribute("data-admin-mode", resolved);
  for (const btn of root.querySelectorAll<HTMLButtonElement>("[data-admin-mode-btn]")) {
    const target = btn.getAttribute("data-admin-mode-btn");
    btn.setAttribute("aria-pressed", target === resolved ? "true" : "false");
  }
  return resolved;
}

export function initAdminMode(
  root: Document = document,
  onChange?: (mode: AdminUiMode) => void
): AdminUiMode {
  const initial = applyAdminMode(readAdminMode(), root);
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-admin-mode-btn]"));

  for (const btn of buttons) {
    if (btn.dataset.modeBound === "1") continue;
    btn.dataset.modeBound = "1";
    btn.addEventListener("click", () => {
      const next = writeAdminMode(btn.getAttribute("data-admin-mode-btn") ?? "simple");
      applyAdminMode(next, root);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(ADMIN_MODE_EVENT, { detail: { mode: next } }));
      }
      onChange?.(next);
    });
  }

  return initial;
}
