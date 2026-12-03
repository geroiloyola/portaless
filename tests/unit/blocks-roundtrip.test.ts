import { describe, expect, it } from "vitest";
import {
  BLOCK_ORDER,
  createBlock,
  parseMarkdownToBlocks,
  serializeBlocksToMarkdown,
  type AnyBlock,
} from "../../packages/visual-elements/src/blocks/index";

function stripIds(blocks: readonly AnyBlock[]) {
  return blocks.map(({ type, props }) => ({ type, props }));
}

describe("blocks Markdown round-trip (serialize <-> parse)", () => {
  it("preserves all 7 V1 semantic blocks losslessly through serialize -> parse", () => {
    const blocks: AnyBlock[] = BLOCK_ORDER.map((type) => createBlock(type));

    const md = serializeBlocksToMarkdown(blocks);
    // In-memory IDs must never appear in serialized Markdown
    for (const block of blocks) {
      expect(md).not.toContain(block.id);
    }

    const parsed = parseMarkdownToBlocks(md);
    expect(parsed).toHaveLength(7);
    expect(stripIds(parsed)).toEqual(stripIds(blocks));

    // Re-serializing produces byte-identical output (deterministic sorted keys)
    expect(serializeBlocksToMarkdown(parsed)).toBe(md);
  });

  it("preserves rich custom props across variations", () => {
    const blocks: AnyBlock[] = [
      createBlock("hero", {
        eyebrow: "Edición 2026",
        title: "Archivo abierto",
        lede: "Notas y ensayos verificables.",
        cta: { label: "Leer", href: "/explore/" },
        tone: "ink",
        align: "center",
      }),
      createBlock("prose", {
        markdown: "## Sección\n\nPárrafo con **negrita** y [enlace](https://example.com).",
        measure: "narrow",
      }),
      createBlock("cards", {
        layout: "bento",
        columns: 2,
        items: [
          { title: "Destacada", text: "Ocupa 2 columnas.", featured: true, span: 2 },
          { title: "Normal", text: "Una columna.", href: "/blog/" },
        ],
      }),
      createBlock("divider", { style: "ornament", size: "xl" }),
    ];

    const md = serializeBlocksToMarkdown(blocks);
    const parsed = parseMarkdownToBlocks(md);
    expect(stripIds(parsed)).toEqual(stripIds(blocks));
  });

  it("degrades broken/hand-corrupted fences cleanly to prose without losing text", () => {
    const broken = [
      '<!-- pl:hero {invalid-json -->',
      'Texto importante que no debe perderse.',
      '<!-- /pl -->',
      '',
      'Párrafo suelto fuera de fences.',
    ].join("\n");

    const parsed = parseMarkdownToBlocks(broken);
    expect(parsed.length).toBeGreaterThanOrEqual(1);
    expect(parsed.every((b) => b.type === "prose")).toBe(true);
    const combined = parsed.map((b) => (b.type === "prose" ? b.props.markdown : "")).join("\n");
    expect(combined).toContain("Texto importante que no debe perderse.");
    expect(combined).toContain("Párrafo suelto fuera de fences.");
  });
});
