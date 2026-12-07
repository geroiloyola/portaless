/**
 * Debounced local draft autosave and CSP-safe recovery banner for /admin/ editors (v1.2.0 Block A).
 *
 * - Debounces writes to localStorage (default 2000ms), namespaced by editor + slug/route.
 * - Tolerates full, disabled, or throwing localStorage without disrupting editing.
 * - Builds recovery and offline notices strictly with createElement / textContent / replaceChildren.
 */

import { readAdminUiLang, tAdmin, type AdminUiLang } from "./i18n";

export const DRAFT_AUTOSAVE_PREFIX = "portaless_draft:";
export const DEFAULT_AUTOSAVE_DEBOUNCE_MS = 2000;

export interface StoredDraftRecord<T = Record<string, unknown>> {
  editor: string;
  slug: string;
  updatedAt: number;
  data: T;
}

export interface DraftStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface DraftAutosaveOptions<T> {
  editor: string;
  slug: string;
  debounceMs?: number;
  storage?: DraftStorageLike | null;
  now?: () => number;
  onSaved?: (record: StoredDraftRecord<T>) => void;
  onStorageError?: () => void;
}

export interface DraftAutosaveController<T> {
  readonly key: string;
  schedule(data: T): void;
  saveNow(data: T): boolean;
  load(): StoredDraftRecord<T> | null;
  hasNewerDraft(loadedUpdatedAtMs?: number | null): boolean;
  clear(): void;
  cancel(): void;
}

function defaultStorage(): DraftStorageLike | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore storage access errors
  }
  return null;
}

export function buildAutosaveKey(editor: string, slug: string): string {
  const cleanEditor = editor.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "") || "editor";
  const cleanSlug = slug.trim().toLowerCase().replace(/[^a-z0-9/_-]/g, "") || "untitled";
  return `${DRAFT_AUTOSAVE_PREFIX}${cleanEditor}:${cleanSlug}`;
}

export function createDraftAutosave<T = Record<string, unknown>>(
  opts: DraftAutosaveOptions<T>
): DraftAutosaveController<T> {
  const key = buildAutosaveKey(opts.editor, opts.slug);
  const debounceMs = Math.max(0, opts.debounceMs ?? DEFAULT_AUTOSAVE_DEBOUNCE_MS);
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;
  const now = opts.now ?? (() => Date.now());
  let timer: ReturnType<typeof setTimeout> | null = null;

  function cancel(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function saveNow(data: T): boolean {
    cancel();
    if (!storage) return false;
    const record: StoredDraftRecord<T> = {
      editor: opts.editor,
      slug: opts.slug,
      updatedAt: now(),
      data,
    };
    try {
      storage.setItem(key, JSON.stringify(record));
      opts.onSaved?.(record);
      return true;
    } catch {
      opts.onStorageError?.();
      return false;
    }
  }

  function schedule(data: T): void {
    cancel();
    timer = setTimeout(() => {
      timer = null;
      saveNow(data);
    }, debounceMs);
  }

  function load(): StoredDraftRecord<T> | null {
    if (!storage) return null;
    try {
      const raw = storage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as StoredDraftRecord<T>;
      if (!parsed || typeof parsed !== "object" || typeof parsed.updatedAt !== "number") {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  function hasNewerDraft(loadedUpdatedAtMs?: number | null): boolean {
    const existing = load();
    if (!existing) return false;
    if (typeof loadedUpdatedAtMs !== "number" || Number.isNaN(loadedUpdatedAtMs)) {
      return true;
    }
    return existing.updatedAt > loadedUpdatedAtMs;
  }

  function clear(): void {
    cancel();
    if (!storage) return;
    try {
      storage.removeItem(key);
    } catch {
      // ignore storage errors
    }
  }

  return { key, schedule, saveNow, load, hasNewerDraft, clear, cancel };
}

export interface DraftRecoveryBannerOptions {
  onRestore: () => void;
  onDiscard: () => void;
  lang?: AdminUiLang;
}

/**
 * Renders a discreet, CSP-safe recovery banner (role="status") with Restore and Discard buttons.
 */
export function renderDraftRecoveryBanner(
  container: HTMLElement,
  opts: DraftRecoveryBannerOptions
): void {
  const lang = opts.lang ?? readAdminUiLang();
  const doc = container.ownerDocument;
  container.setAttribute("role", "status");
  container.setAttribute("aria-live", "polite");
  container.classList.add("ad-draft-banner");
  container.hidden = false;

  const text = doc.createElement("span");
  text.className = "ad-draft-banner__text";
  text.textContent = tAdmin("autosave.recoveryPrompt", lang);

  const actions = doc.createElement("span");
  actions.className = "ad-draft-banner__actions";

  const restoreBtn = doc.createElement("button");
  restoreBtn.type = "button";
  restoreBtn.className = "ad-btn ad-btn--primary";
  restoreBtn.setAttribute("data-autosave-restore", "");
  restoreBtn.textContent = tAdmin("autosave.restoreBtn", lang);
  restoreBtn.addEventListener("click", () => {
    opts.onRestore();
    container.replaceChildren();
    container.hidden = true;
  });

  const discardBtn = doc.createElement("button");
  discardBtn.type = "button";
  discardBtn.className = "ad-btn ad-btn--ghost";
  discardBtn.setAttribute("data-autosave-discard", "");
  discardBtn.textContent = tAdmin("autosave.discardBtn", lang);
  discardBtn.addEventListener("click", () => {
    opts.onDiscard();
    container.replaceChildren();
    container.hidden = true;
  });

  actions.append(restoreBtn, discardBtn);
  container.replaceChildren(text, actions);
}

/**
 * Renders a clear offline preservation notice when a save fails due to network loss.
 */
export function renderOfflineDraftNotice(
  container: HTMLElement,
  lang: AdminUiLang = readAdminUiLang()
): void {
  const doc = container.ownerDocument;
  container.setAttribute("role", "status");
  container.setAttribute("aria-live", "polite");
  container.classList.add("ad-draft-banner", "ad-draft-banner--offline");
  container.hidden = false;

  const text = doc.createElement("span");
  text.className = "ad-draft-banner__text";
  text.textContent = tAdmin("autosave.offlineSaved", lang);
  container.replaceChildren(text);
}
