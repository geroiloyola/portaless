import { describe, expect, it, vi } from "vitest";
import {
  buildDraftKey,
  containsSensitiveToken,
  createDebouncedDraftSaver,
  listDrafts,
  loadDraft,
  MAX_LOCAL_DRAFTS,
  removeDraft,
  saveDraft,
} from "../../src/lib/admin/draft-store";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe("draft-store (LRU max 5 + debounce + zero tokens)", () => {
  it("builds normalized keys and performs save/load/remove round-trip", () => {
    const storage = createMemoryStorage();
    const key = buildDraftKey("GitHub", "Post", "Mi Artículo!");
    expect(key).toBe("portaless:draft:github:post:mi-art-culo");

    const saved = saveDraft(
      key,
      { markdown: "# Hola", baseShaOrEtag: "abc123", savedAt: "2026-12-01T10:00:00.000Z" },
      storage
    );
    expect(saved?.v).toBe(1);
    expect(loadDraft(key, storage)?.markdown).toBe("# Hola");

    removeDraft(key, storage);
    expect(loadDraft(key, storage)).toBeNull();
  });

  it("enforces LRU eviction with max 5 drafts", () => {
    const storage = createMemoryStorage();
    for (let i = 1; i <= MAX_LOCAL_DRAFTS + 2; i++) {
      saveDraft(
        buildDraftKey("github", "post", `post-${i}`),
        {
          markdown: `contenido ${i}`,
          savedAt: new Date(Date.UTC(2026, 11, 1, 10, i, 0)).toISOString(),
        },
        storage
      );
    }

    const all = listDrafts(storage);
    expect(all).toHaveLength(MAX_LOCAL_DRAFTS);
    const keys = all.map((e) => e.key);
    expect(keys).not.toContain(buildDraftKey("github", "post", "post-1"));
    expect(keys).not.toContain(buildDraftKey("github", "post", "post-2"));
    expect(keys).toContain(buildDraftKey("github", "post", "post-7"));
  });

  it("never persists github_pat_, ghp_, Bearer tokens, or sensitive keys", () => {
    const storage = createMemoryStorage();
    const key = buildDraftKey("github", "page", "home");
    const fakePat = "github_pat_11ABCDEF1234567890_SECRETTOKENVALUE";
    const fakeBearer = "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload";

    expect(containsSensitiveToken(fakePat)).toBe(true);
    expect(containsSensitiveToken("texto limpio")).toBe(false);

    saveDraft(
      key,
      {
        markdown: `No guardar ${fakePat} ni ${fakeBearer}`,
        pageLayout: {
          slug: "home",
          token: fakePat,
          authorization: fakeBearer,
          nested: { password: "secret", safe: "ok" },
        },
        baseShaOrEtag: fakePat,
      },
      storage
    );

    const raw = storage.getItem(key) ?? "";
    expect(raw).not.toContain("github_pat_");
    expect(raw).not.toContain("eyJhbGci");
    expect(raw).not.toContain('"token"');
    expect(raw).not.toContain('"authorization"');
    expect(raw).not.toContain('"password"');
    expect(raw).toContain("[REDACTED]");
  });

  it("debounces saves and supports flush and cancel", () => {
    vi.useFakeTimers();
    try {
      const storage = createMemoryStorage();
      const saver = createDebouncedDraftSaver(2000, storage);
      const key = buildDraftKey("node", "post", "nota");

      saver.schedule(key, { markdown: "v1" });
      saver.schedule(key, { markdown: "v2" });
      expect(loadDraft(key, storage)).toBeNull();

      vi.advanceTimersByTime(2000);
      expect(loadDraft(key, storage)?.markdown).toBe("v2");

      saver.schedule(key, { markdown: "v3" });
      saver.cancel();
      vi.advanceTimersByTime(3000);
      expect(loadDraft(key, storage)?.markdown).toBe("v2");

      saver.schedule(key, { markdown: "v4" });
      saver.flush();
      expect(loadDraft(key, storage)?.markdown).toBe("v4");
    } finally {
      vi.useRealTimers();
    }
  });
});
