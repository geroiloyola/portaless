import { describe, expect, it } from "vitest";
import {
  BLOCK_ORDER,
  BLOCK_REGISTRY,
  clampText,
  createBlock,
  parseMarkdownToBlocks,
  renderMarkdownToDom,
  type BlockDefinition,
} from "../../packages/visual-elements/src/blocks/index";

interface MockEl {
  nodeType: number;
  tagName?: string;
  className: string;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: MockEl[];
  value?: string;
  textContent: string;
  appendChild(child: MockEl): MockEl;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
}

function makeNode(nodeType: number, tagName?: string, value?: string): MockEl {
  return {
    nodeType,
    tagName: tagName?.toUpperCase(),
    className: "",
    dataset: {},
    attrs: {},
    children: [],
    value,
    get textContent(): string {
      if (this.nodeType === 3) return this.value ?? "";
      return this.children.map((c) => c.textContent).join("");
    },
    set textContent(v: string) {
      this.children = [makeNode(3, undefined, String(v))];
    },
    appendChild(child: MockEl) {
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
}

function mockDoc(): Document {
  return {
    createDocumentFragment: () => makeNode(11),
    createElement: (tag: string) => makeNode(1, tag),
    createTextNode: (text: string) => makeNode(3, undefined, text),
  } as unknown as Document;
}

describe("V1 semantic blocks validate() & render() coverage", () => {
  it("validates and renders all 7 default blocks cleanly", () => {
    const doc = mockDoc();
    for (const type of BLOCK_ORDER) {
      const def = BLOCK_REGISTRY[type] as BlockDefinition<typeof type>;
      const props = def.defaultProps();
      expect(def.validate(props as never).valid, type).toBe(true);
      const el = def.render(props as never, { doc }) as unknown as MockEl;
      expect(el.className).toContain(`pl-${type}`);
    }
    expect(clampText("abcdef", 3)).toBe("abc");
    expect(clampText(null, 3)).toBe("");
  });

  it("covers hero secondary h2 degradation, tones, CTA, and validation errors", () => {
    const doc = mockDoc();
    const h1El = BLOCK_REGISTRY.hero.render(
      {
        eyebrow: "Nota",
        title: "Principal",
        lede: "Resumen",
        cta: { label: "Abrir", href: "https://example.com" },
        tone: "ink",
        align: "center",
      },
      { doc, heroIndex: 0 }
    ) as unknown as MockEl;
    expect(h1El.children.some((c) => c.tagName === "H1")).toBe(true);

    const h2El = BLOCK_REGISTRY.hero.render(
      { title: "Secundario", tone: "accent", align: "start" },
      { doc, heroIndex: 1 }
    ) as unknown as MockEl;
    expect(h2El.children.some((c) => c.tagName === "H2")).toBe(true);

    const bad = BLOCK_REGISTRY.hero.validate({
      eyebrow: "x".repeat(45),
      title: "",
      lede: "x".repeat(300),
      cta: { label: "", href: "javascript:alert(1)" },
      tone: "invalid" as never,
      align: "invalid" as never,
    });
    expect(bad.valid).toBe(false);
    expect(bad.errors.length).toBeGreaterThanOrEqual(4);
  });

  it("covers cards (bento, images, decorative, external href) and validation errors", () => {
    const doc = mockDoc();
    const el = BLOCK_REGISTRY.cards.render(
      {
        layout: "bento",
        columns: 2,
        items: [
          {
            title: "Card 1",
            text: "Desc",
            href: "https://example.com",
            image: { src: "/img/a.png", alt: "Alt" },
            featured: true,
            span: 2,
          },
          {
            title: "Card 2",
            text: "Deco",
            image: { src: "/img/b.png", alt: "", decorative: true },
          },
        ],
      },
      { doc }
    ) as unknown as MockEl;
    expect(el.children).toHaveLength(2);
    expect(el.children[0].dataset.span).toBe("2");

    const bad = BLOCK_REGISTRY.cards.validate({
      layout: "bad" as never,
      columns: 5 as never,
      items: [
        {
          title: "",
          text: "x".repeat(250),
          href: "javascript:void(0)",
          image: { src: "javascript:x", alt: "" },
          span: 3 as never,
        },
      ],
    });
    expect(bad.valid).toBe(false);
  });

  it("covers feed (real items + sample), profile (avatar + rel=me), cta (secondary), divider (ornament/space)", () => {
    const doc = mockDoc();

    const feedReal = BLOCK_REGISTRY.feed.render(
      { source: "publications", limit: 2, showProvenance: true, order: "top" },
      {
        doc,
        feedItems: [
          { title: "Post A", date: "Hoy", provenance: "revisada" },
          { title: "Post B", date: "Ayer", provenance: "auto" },
        ],
      }
    ) as unknown as MockEl;
    expect(feedReal.textContent).toContain("Post A");
    expect(
      BLOCK_REGISTRY.feed.validate({
        source: "other" as never,
        limit: 99,
        showProvenance: true,
        order: "bad" as never,
      }).valid
    ).toBe(false);

    const prof = BLOCK_REGISTRY.profile.render(
      {
        name: "Ana",
        role: "Editora",
        bio: "Bio corta",
        avatar: { src: "/avatar.png", alt: "Ana" },
        links: [
          { label: "Mastodon", href: "https://mastodon.social/@ana", kind: "mastodon" },
          { label: "GitHub", href: "https://github.com/ana", kind: "github" },
          { label: "Mail", href: "mailto:ana@example.com", kind: "email" },
        ],
      },
      { doc }
    ) as unknown as MockEl;
    expect(prof.textContent).toContain("Ana");
    expect(
      BLOCK_REGISTRY.profile.validate({
        name: "",
        bio: "x".repeat(450),
        avatar: { src: "javascript:x", alt: "" },
        links: [{ label: "", href: "javascript:x", kind: "bad" as never }],
      }).valid
    ).toBe(false);

    const cta = BLOCK_REGISTRY.cta.render(
      {
        title: "Únete",
        text: "Recibe notas",
        primary: { label: "Ir", href: "https://example.com" },
        secondary: { label: "Más", href: "/about" },
        tone: "ink",
      },
      { doc }
    ) as unknown as MockEl;
    expect(cta.textContent).toContain("Únete");
    expect(
      BLOCK_REGISTRY.cta.validate({
        title: "",
        text: "x".repeat(250),
        primary: { label: "", href: "javascript:x" },
        secondary: { label: "", href: "javascript:x" },
        tone: "bad" as never,
      }).valid
    ).toBe(false);

    const orn = BLOCK_REGISTRY.divider.render({ style: "ornament", size: "xl" }, { doc }) as unknown as MockEl;
    expect(orn.textContent).toContain("· · ·");
    const space = BLOCK_REGISTRY.divider.render({ style: "space", size: "xs" }, { doc }) as unknown as MockEl;
    expect(space.dataset.size).toBe("xs");
    expect(BLOCK_REGISTRY.divider.validate({ style: "bad" as never, size: "bad" as never }).valid).toBe(false);
  });

  it("covers rich Markdown AST features (headings, lists, blockquote, code, hr, inline formats) and prose validation", () => {
    const doc = mockDoc();
    const md = [
      "## H2",
      "### H3",
      "#### H4",
      "",
      "> Cita con **negrita**, *cursiva* y `código`.",
      "",
      "- Item 1",
      "- Item 2",
      "",
      "1. Uno",
      "2. Dos",
      "",
      "```",
      "const x = 1;",
      "```",
      "",
      "---",
      "",
      "![Foto](/img/ok.png) y [Link](/local)",
    ].join("\n");

    const frag = renderMarkdownToDom(md, doc) as unknown as MockEl;
    expect(frag.children.length).toBeGreaterThan(5);
    expect(BLOCK_REGISTRY.prose.validate({ markdown: "x".repeat(50_005), measure: "bad" as never }).valid).toBe(false);
    expect(parseMarkdownToBlocks("")).toEqual([]);
    expect(createBlock("prose").type).toBe("prose");
  });
});
