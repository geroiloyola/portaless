import { describe, expect, it } from "vitest";
import {
  BLOCK_ORDER,
  blocksToPageLayout,
  createBlock,
  pageLayoutToBlocks,
  type AnyBlock,
} from "../../packages/visual-elements/src/blocks/index";
import { validatePageLayout } from "../../packages/visual-elements/src/persistence/page-schema";
import type { PageLayout } from "../../packages/visual-elements/src/types";

describe("blocks <-> PageLayout bidirectional compiler", () => {
  it("compiles all 7 semantic blocks into a valid PageLayout and round-trips losslessly", () => {
    const blocks: AnyBlock[] = BLOCK_ORDER.map((type) => createBlock(type));
    const layout = blocksToPageLayout(blocks, {
      slug: "estudio-demo",
      title: "Página de prueba",
      status: "published",
    });

    const validation = validatePageLayout(layout);
    expect(validation.valid, validation.errors.join("; ")).toBe(true);
    expect(layout.root).toHaveLength(7);

    const restored = pageLayoutToBlocks(layout);
    expect(restored).toHaveLength(7);
    expect(restored.map((b) => ({ type: b.type, props: b.props }))).toEqual(
      blocks.map((b) => ({ type: b.type, props: b.props }))
    );
  });

  it("maps legacy PageLayout nodes cleanly into V1 semantic blocks", () => {
    const legacy: PageLayout = {
      version: "0.1",
      slug: "legacy",
      title: "Legacy",
      root: [
        { id: "n1", type: "Hero", props: { title: "Hola", subtitle: "Mundo", variant: "centered" } },
        { id: "n2", type: "Heading", props: { level: "h3", text: "Subtítulo" } },
        { id: "n3", type: "Paragraph", props: { text: "Texto plano." } },
        { id: "n4", type: "FeatureGrid", props: { layout: "bento", items: [{ title: "A", description: "B", span: 2 }] } },
        { id: "n5", type: "PostList", props: { limit: 4 } },
        { id: "n6", type: "LinkList", props: { title: "Autor", links: [{ label: "GitHub", url: "https://github.com/a", kind: "github" }] } },
        { id: "n7", type: "Spacer", props: { height: 64 } },
      ],
    };

    const blocks = pageLayoutToBlocks(legacy);
    expect(blocks.map((b) => b.type)).toEqual([
      "hero",
      "prose",
      "prose",
      "cards",
      "feed",
      "profile",
      "divider",
    ]);
    expect(blocks[6].type === "divider" && blocks[6].props.size).toBe("l");

    const recompiled = blocksToPageLayout(blocks, { slug: "legacy", title: "Legacy" });
    expect(validatePageLayout(recompiled).valid).toBe(true);
  });
});
