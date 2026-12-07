import { describe, expect, it } from "vitest";
import {
  ADMIN_MODE_STORAGE_KEY,
  applyAdminMode,
  readAdminMode,
  resolveAdminMode,
  writeAdminMode,
} from "../../src/lib/admin/mode";

function memStorage(init: Record<string, string> = {}) {
  const store = new Map(Object.entries(init));
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
}

describe("admin Simple/Pro mode controller (v1.2.0 Block A)", () => {
  it("defaults to simple and falls back safely on corrupt values", () => {
    expect(ADMIN_MODE_STORAGE_KEY).toBe("portaless_admin_mode");
    expect(resolveAdminMode(undefined)).toBe("simple");
    expect(resolveAdminMode(null)).toBe("simple");
    expect(resolveAdminMode("corrupt-value")).toBe("simple");
    expect(resolveAdminMode("PRO")).toBe("pro");
    expect(resolveAdminMode("simple")).toBe("simple");
  });

  it("persists mode in localStorage and transitions cleanly between simple and pro", () => {
    const s = memStorage();
    expect(readAdminMode(s)).toBe("simple");

    expect(writeAdminMode("pro", s)).toBe("pro");
    expect(s.getItem(ADMIN_MODE_STORAGE_KEY)).toBe("pro");
    expect(readAdminMode(s)).toBe("pro");

    expect(writeAdminMode("simple", s)).toBe("simple");
    expect(s.getItem(ADMIN_MODE_STORAGE_KEY)).toBe("simple");
    expect(readAdminMode(s)).toBe("simple");

    const corrupt = memStorage({ [ADMIN_MODE_STORAGE_KEY]: "invalid!!!" });
    expect(readAdminMode(corrupt)).toBe("simple");
  });

  it("updates <html data-admin-mode> and button aria-pressed state", () => {
    const htmlAttrs: Record<string, string> = {};
    const btns = ["simple", "pro"].map((tier) => {
      const attrs: Record<string, string> = { "data-admin-mode-btn": tier };
      return {
        getAttribute: (k: string) => attrs[k] ?? null,
        setAttribute: (k: string, v: string) => {
          attrs[k] = v;
        },
        attrs,
      };
    });

    const fakeDoc = {
      documentElement: {
        setAttribute: (k: string, v: string) => {
          htmlAttrs[k] = v;
        },
      },
      querySelectorAll: () => btns,
    } as unknown as Document;

    applyAdminMode("pro", fakeDoc);
    expect(htmlAttrs["data-admin-mode"]).toBe("pro");
    expect(btns[0].attrs["aria-pressed"]).toBe("false");
    expect(btns[1].attrs["aria-pressed"]).toBe("true");

    applyAdminMode("simple", fakeDoc);
    expect(htmlAttrs["data-admin-mode"]).toBe("simple");
    expect(btns[0].attrs["aria-pressed"]).toBe("true");
    expect(btns[1].attrs["aria-pressed"]).toBe("false");
  });
});
