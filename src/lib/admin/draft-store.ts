export const DRAFT_KEY_PREFIX = "portaless:draft:";
export const MAX_LOCAL_DRAFTS = 5;

export interface LocalDraft {
  markdown?: string;
  pageLayout?: unknown;
  baseShaOrEtag?: string | null;
  savedAt: string;
  v: 1;
}

export interface StoredDraftEntry {
  key: string;
  draft: LocalDraft;
}

const TOKEN_PATTERNS: RegExp[] = [
  /github_pat_[A-Za-z0-9_]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{12,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
];

const SENSITIVE_KEY_RE = /^(token|pat|authorization|password|secret|appPassword|accessToken|apiKey)$/i;

export function containsSensitiveToken(text: string): boolean {
  if (!text) return false;
  return TOKEN_PATTERNS.some((re) => {
    re.lastIndex = 0;
    return re.test(text);
  });
}

export function redactSensitiveTokens(text: string): string {
  let out = text;
  for (const re of TOKEN_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, "[REDACTED]");
  }
  return out;
}

function sanitizeValue(value: unknown): unknown {
  if (typeof value === "string") {
    return redactSensitiveTokens(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) continue;
      out[k] = sanitizeValue(v);
    }
    return out;
  }
  return value;
}

function getDefaultStorage(): Storage | null {
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? (globalThis.localStorage ?? null)
      : null;
  } catch {
    return null;
  }
}

function sanitizeSegment(raw: string): string {
  const clean = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || "default";
}

export function buildDraftKey(mode: string, scope: string, slug: string): string {
  return `${DRAFT_KEY_PREFIX}${sanitizeSegment(mode)}:${sanitizeSegment(scope)}:${sanitizeSegment(slug)}`;
}

function parseDraftJson(raw: string | null): LocalDraft | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LocalDraft>;
    if (!parsed || parsed.v !== 1 || typeof parsed.savedAt !== "string") {
      return null;
    }
    return {
      ...(typeof parsed.markdown === "string" ? { markdown: parsed.markdown } : {}),
      ...(parsed.pageLayout !== undefined ? { pageLayout: parsed.pageLayout } : {}),
      ...(parsed.baseShaOrEtag !== undefined ? { baseShaOrEtag: parsed.baseShaOrEtag } : {}),
      savedAt: parsed.savedAt,
      v: 1,
    };
  } catch {
    return null;
  }
}

export function listDrafts(storage: Storage | null = getDefaultStorage()): StoredDraftEntry[] {
  if (!storage) return [];
  const entries: StoredDraftEntry[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key || !key.startsWith(DRAFT_KEY_PREFIX)) continue;
    const draft = parseDraftJson(storage.getItem(key));
    if (draft) {
      entries.push({ key, draft });
    }
  }
  entries.sort((a, b) => Date.parse(b.draft.savedAt) - Date.parse(a.draft.savedAt));
  return entries;
}

export function loadDraft(
  key: string,
  storage: Storage | null = getDefaultStorage()
): LocalDraft | null {
  if (!storage || !key.startsWith(DRAFT_KEY_PREFIX)) return null;
  try {
    return parseDraftJson(storage.getItem(key));
  } catch {
    return null;
  }
}

export function saveDraft(
  key: string,
  input: Omit<LocalDraft, "v" | "savedAt"> & { savedAt?: string },
  storage: Storage | null = getDefaultStorage(),
  maxDrafts: number = MAX_LOCAL_DRAFTS
): LocalDraft | null {
  if (!storage || !key.startsWith(DRAFT_KEY_PREFIX)) return null;

  const cleanDraft: LocalDraft = {
    ...(input.markdown !== undefined
      ? { markdown: redactSensitiveTokens(String(input.markdown)) }
      : {}),
    ...(input.pageLayout !== undefined
      ? { pageLayout: sanitizeValue(input.pageLayout) }
      : {}),
    ...(input.baseShaOrEtag !== undefined
      ? {
          baseShaOrEtag:
            input.baseShaOrEtag === null
              ? null
              : redactSensitiveTokens(String(input.baseShaOrEtag)),
        }
      : {}),
    savedAt: input.savedAt ?? new Date().toISOString(),
    v: 1,
  };

  try {
    storage.setItem(key, JSON.stringify(cleanDraft));
  } catch {
    return null;
  }

  // Enforce LRU cap (keep newest `maxDrafts`, always preserving `key`)
  const all = listDrafts(storage);
  if (all.length > maxDrafts) {
    const toEvict = all
      .filter((entry) => entry.key !== key)
      .slice(Math.max(0, maxDrafts - 1));
    for (const entry of toEvict) {
      try {
        storage.removeItem(entry.key);
      } catch {
        // ignore storage errors during eviction
      }
    }
  }

  return cleanDraft;
}

export function removeDraft(
  key: string,
  storage: Storage | null = getDefaultStorage()
): void {
  if (!storage || !key.startsWith(DRAFT_KEY_PREFIX)) return;
  try {
    storage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

export interface DebouncedDraftSaver {
  schedule: (key: string, input: Omit<LocalDraft, "v" | "savedAt">) => void;
  flush: () => void;
  cancel: () => void;
}

export function createDebouncedDraftSaver(
  delayMs = 2000,
  storage: Storage | null = getDefaultStorage()
): DebouncedDraftSaver {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { key: string; input: Omit<LocalDraft, "v" | "savedAt"> } | null = null;

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending) {
      const current = pending;
      pending = null;
      saveDraft(current.key, current.input, storage);
    }
  };

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pending = null;
  };

  const schedule = (key: string, input: Omit<LocalDraft, "v" | "savedAt">) => {
    pending = { key, input };
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(flush, delayMs);
  };

  return { schedule, flush, cancel };
}
