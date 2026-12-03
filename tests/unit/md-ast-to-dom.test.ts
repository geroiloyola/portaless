import { describe, expect, it } from "vitest";
import { isSafeUrl, renderMarkdownToDom } from "../../packages/visual-elements/src/blocks/md-ast-to-dom";

interface MockNode {
  nodeType: number;
  tagName?: string;
  attrs: Record<string, string>;
  children: MockNode[];
  value?: string;
  textContent: string;
  appendChild(child: MockNode): MockNode;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
}

function createMockNode(nodeType: number, tagName?: string, value?: string): MockNode {
  const node: MockNode = {
    nodeType,
    tagName: tagName?.toUpperCase(),
    attrs: {},
    children: [],
    value,
    get textContent(): string {
      if (this.nodeType === 3) return this.value ?? "";
      return this.children.map((c) => c.textContent).join("");
    },
    set textContent(v: string) {
      this.children = [createMockNode(3, undefined, String(v))];
    },
    appendChild(child: MockNode) {
      if (child.nodeType === 11) {
        this.children.push(...child.children);
        child.children = [];
      } else {
        this.children.push(child);
      }
      return child;
    },
    setAttribute(k: string, v: string) {
      this.attrs[k] = v;
    },
    getAttribute(k: string) {
      return k in this.attrs ? this.attrs[k] : null;
    },
  };
  return node;
}

function createMockDocument(): Document {
  return {
    createDocumentFragment: () => createMockNode(11),
    createElement: (tag: string) => createMockNode(1, tag),
    createTextNode: (text: string) => createMockNode(3, undefined, text),
  } as unknown as Document;
}

function walkElements(node: MockNode, out: MockNode[] = []): MockNode[] {
  if (node.nodeType === 1) out.push(node);
  for (const child of node.children) walkElements(child, out);
  return out;
}

describe("md-ast-to-dom XSS defense & allowlist", () => {
  it("rejects dangerous URL schemes and allows safe ones", () => {
    expect(isSafeUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeUrl("JAVASCRIPT:alert(1)")).toBe(false);
    expect(isSafeUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeUrl("vbscript:msgbox(1)")).toBe(false);
    expect(isSafeUrl("//evil.example/x")).toBe(false);

    expect(isSafeUrl("https://portaless.org")).toBe(true);
    expect(isSafeUrl("http://example.com/a")).toBe(true);
    expect(isSafeUrl("mailto:hola@example.com")).toBe(true);
    expect(isSafeUrl("/explore/")).toBe(true);
    expect(isSafeUrl("#top")).toBe(true);
  });

  it("neutralizes XSS payloads and renders raw HTML as inert plain text", () => {
    const doc = createMockDocument();

    const payload = [
      "<script>window.__pwned = true;</script>",
      "<img src=x onerror=alert(1)>",
      "[click me](javascript:alert(1))",
      "![pic](data:image/svg+xml,<svg onload=alert(1)>)",
      "[External](https://example.com/docs)",
    ].join("\n\n");

    const frag = renderMarkdownToDom(payload, doc) as unknown as MockNode;
    const host = createMockNode(1, "div");
    host.appendChild(frag);

    const els = walkElements(host);
    expect(els.filter((e) => e.tagName === "SCRIPT")).toHaveLength(0);
    expect(els.filter((e) => e.tagName === "IMG")).toHaveLength(0);
    expect(els.filter((e) => "onerror" in e.attrs)).toHaveLength(0);
    expect(els.filter((e) => e.tagName === "A" && (e.attrs.href || "").startsWith("javascript:"))).toHaveLength(0);

    // Raw HTML is preserved as visible inert text, never executed
    expect(host.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(host.textContent).toContain("click me");

    // External link gets rel="noopener noreferrer" and target="_blank"
    const ext = els.find((e) => e.tagName === "A" && e.attrs.href === "https://example.com/docs");
    expect(ext).toBeDefined();
    expect(ext?.getAttribute("rel")).toContain("noopener");
    expect(ext?.getAttribute("rel")).toContain("noreferrer");
    expect(ext?.getAttribute("target")).toBe("_blank");
  });
});
