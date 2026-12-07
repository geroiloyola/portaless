import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { showToast } from "../../src/lib/admin/toast";

interface FakeEl {
  tagName: string;
  className: string;
  textContent: string;
  href?: string;
  target?: string;
  rel?: string;
  type?: string;
  attrs: Record<string, string>;
  children: FakeEl[];
  parent: FakeEl | null;
  listeners: Record<string, Array<() => void>>;
  ownerDocument: {
    body: FakeEl;
    createElement(tag: string): FakeEl;
    querySelector(sel: string): FakeEl | null;
  };
  setAttribute(k: string, v: string): void;
  appendChild(c: FakeEl): FakeEl;
  append(...nodes: FakeEl[]): void;
  addEventListener(ev: string, fn: () => void): void;
  remove(): void;
  querySelector(sel: string): FakeEl | null;
}

function createFakeDom() {
  let region: FakeEl | null = null;
  const doc = {
    body: null as unknown as FakeEl,
    createElement(tag: string): FakeEl {
      return make(tag);
    },
    querySelector(sel: string): FakeEl | null {
      if (sel === "[data-ad-toast-region]") return region;
      return null;
    },
  };

  function make(tag: string): FakeEl {
    const el: FakeEl = {
      tagName: tag.toUpperCase(),
      className: "",
      textContent: "",
      attrs: {},
      children: [],
      parent: null,
      listeners: {},
      ownerDocument: doc,
      setAttribute(k, v) {
        el.attrs[k] = v;
        if (k === "data-ad-toast-region") region = el;
      },
      appendChild(c) {
        c.parent = el;
        el.children.push(c);
        return c;
      },
      append(...nodes) {
        for (const n of nodes) el.appendChild(n);
      },
      addEventListener(ev, fn) {
        (el.listeners[ev] ??= []).push(fn);
      },
      remove() {
        if (!el.parent) return;
        el.parent.children = el.parent.children.filter((c) => c !== el);
        el.parent = null;
      },
      querySelector(sel: string) {
        if (sel === "[data-ad-toast-region]") return region;
        return null;
      },
    };
    return el;
  }

  doc.body = make("body");
  return { doc, getRegion: () => region };
}

describe("stackable CSP-safe admin toasts (v1.2.0 Block A)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders status/alert roles, stackable items, safe links, and auto-dismisses", () => {
    const { doc, getRegion } = createFakeDom();

    const okToast = showToast({
      kind: "success",
      message: "Draft saved on this device.",
      actionLabel: "View live page",
      actionHref: "/blog/hello",
      durationMs: 3000,
      lang: "en",
      root: doc.body as unknown as ParentNode & { ownerDocument: Document },
    });

    const errToast = showToast({
      kind: "error",
      message: "Save failed.",
      detail: "Check your connection.",
      durationMs: 0,
      lang: "en",
      root: doc.body as unknown as ParentNode & { ownerDocument: Document },
    });

    const region = getRegion();
    expect(region).not.toBeNull();
    expect(region!.children).toHaveLength(2);

    const okEl = okToast.element as unknown as FakeEl;
    expect(okEl.attrs.role).toBe("status");
    expect(okEl.attrs["aria-live"]).toBe("polite");

    const errEl = errToast.element as unknown as FakeEl;
    expect(errEl.attrs.role).toBe("alert");
    expect(errEl.attrs["aria-live"]).toBe("assertive");

    // Auto-dismiss success toast after 3000ms; sticky error toast stays
    vi.advanceTimersByTime(3000);
    expect(region!.children).toHaveLength(1);

    // Manual dismiss via close button
    errToast.dismiss();
    expect(region!.children).toHaveLength(0);
  });

  it("blocks unsafe javascript: actionHref links", () => {
    const { doc } = createFakeDom();
    const handle = showToast({
      kind: "warning",
      message: "Check link",
      actionLabel: "Click",
      actionHref: "javascript:alert(1)",
      durationMs: 0,
      lang: "en",
      root: doc.body as unknown as ParentNode & { ownerDocument: Document },
    });

    const body = (handle.element as unknown as FakeEl).children[0];
    expect(body.children.some((c) => c.tagName === "A")).toBe(false);
  });
});
