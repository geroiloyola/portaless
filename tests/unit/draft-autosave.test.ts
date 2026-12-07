import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  buildAutosaveKey,
  createDraftAutosave,
  type DraftStorageLike,
} from "../../src/lib/admin/draft-autosave";

function createMemStorage(): DraftStorageLike & { dump(): Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    dump: () => Object.fromEntries(map.entries()),
  };
}

describe("draft-autosave (v1.2.0 Block A)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("namespaces keys by editor and slug", () => {
    expect(buildAutosaveKey("publications", "hello-world")).toBe("portaless_draft:publications:hello-world");
    expect(buildAutosaveKey("editor", "home")).toBe("portaless_draft:editor:home");
  });

  it("debounces saves (2000ms), supports recovery comparison, and clears on publish", () => {
    const storage = createMemStorage();
    let clock = 10_000;
    const onSaved = vi.fn();

    const autosave = createDraftAutosave<{ title: string; body: string }>({
      editor: "publications",
      slug: "my-post",
      debounceMs: 2000,
      storage,
      now: () => clock,
      onSaved,
    });

    autosave.schedule({ title: "First", body: "v1" });
    vi.advanceTimersByTime(1500);
    expect(autosave.load()).toBeNull();

    // Reschedule resets debounce timer
    clock = 12_000;
    autosave.schedule({ title: "Second", body: "v2" });
    vi.advanceTimersByTime(2000);

    expect(onSaved).toHaveBeenCalledTimes(1);
    const loaded = autosave.load();
    expect(loaded).not.toBeNull();
    expect(loaded?.data).toEqual({ title: "Second", body: "v2" });
    expect(loaded?.updatedAt).toBe(12_000);

    // Newer check
    expect(autosave.hasNewerDraft(11_000)).toBe(true);
    expect(autosave.hasNewerDraft(12_500)).toBe(false);

    // Clear after successful publish
    autosave.clear();
    expect(autosave.load()).toBeNull();
    expect(autosave.hasNewerDraft(0)).toBe(false);
  });

  it("tolerates full or blocked localStorage without throwing", () => {
    const onStorageError = vi.fn();
    const throwingStorage: DraftStorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };

    const autosave = createDraftAutosave({
      editor: "publications",
      slug: "blocked",
      storage: throwingStorage,
      onStorageError,
    });

    expect(autosave.saveNow({ title: "Test" })).toBe(false);
    expect(onStorageError).toHaveBeenCalledTimes(1);
    expect(autosave.load()).toBeNull();
    expect(() => autosave.clear()).not.toThrow();
  });
});
