import type { ElementNode, PageLayout } from "../types";
import { validatePageLayout } from "../persistence/page-schema";
import type { AnyBlock, DividerSize } from "./block-schema";

const DIVIDER_SIZE_PX: Record<DividerSize, number> = {
  xs: 12,
  s: 24,
  m: 40,
  l: 64,
  xl: 96,
};

function blockToElementNode(block: AnyBlock, index: number): ElementNode {
  const id = block.id || `el_${block.type}_${index + 1}`;

  switch (block.type) {
    case "hero":
      return {
        id,
        type: "Hero",
        props: {
          title: block.props.title,
          subtitle: block.props.lede ?? "",
          ctaText: block.props.cta?.label ?? "",
          ctaUrl: block.props.cta?.href ?? "",
          variant: block.props.align === "center" ? "centered" : "default",
          plBlockType: "hero",
          plProps: block.props,
        },
      };

    case "prose":
      return {
        id,
        type: "Paragraph",
        props: {
          text: block.props.markdown,
          plBlockType: "prose",
          plProps: block.props,
        },
      };

    case "cards":
      return {
        id,
        type: "FeatureGrid",
        props: {
          layout: block.props.layout,
          columns: block.props.columns,
          items: block.props.items.map((item) => ({
            title: item.title,
            description: item.text,
            ...(item.href ? { href: item.href } : {}),
            ...(item.featured ? { featured: true } : {}),
            ...(item.span ? { span: item.span } : {}),
          })),
          plBlockType: "cards",
          plProps: block.props,
        },
      };

    case "feed":
      return {
        id,
        type: "PostList",
        props: {
          limit: block.props.limit,
          flair: block.props.flair ?? "",
          order: block.props.order,
          showProvenance: block.props.showProvenance,
          plBlockType: "feed",
          plProps: block.props,
        },
      };

    case "profile":
      return {
        id,
        type: "LinkList",
        props: {
          title: block.props.name,
          subtitle: block.props.role ?? "",
          bio: block.props.bio,
          links: block.props.links.map((l) => ({
            label: l.label,
            url: l.href,
            kind: l.kind,
          })),
          plBlockType: "profile",
          plProps: block.props,
        },
      };

    case "cta":
      return {
        id,
        type: "Hero",
        props: {
          title: block.props.title,
          subtitle: block.props.text ?? "",
          ctaText: block.props.primary.label,
          ctaUrl: block.props.primary.href,
          variant: "compact",
          plBlockType: "cta",
          plProps: block.props,
        },
      };

    case "divider":
      return {
        id,
        type: "Spacer",
        props: {
          height: DIVIDER_SIZE_PX[block.props.size] ?? 40,
          plBlockType: "divider",
          plProps: block.props,
        },
      };
  }
}

/**
 * Compiles semantic V1 blocks into a canonical PageLayout JSON validated by validatePageLayout().
 */
export function blocksToPageLayout(
  blocks: readonly AnyBlock[],
  meta: Partial<PageLayout> & { slug: string; title: string }
): PageLayout {
  const layout: PageLayout = {
    ...meta,
    version: "0.1",
    slug: meta.slug,
    title: meta.title,
    root: blocks.map((block, index) => blockToElementNode(block, index)),
  };

  const check = validatePageLayout(layout);
  if (!check.valid) {
    throw new Error(`Invalid PageLayout compiled from blocks: ${check.errors.join("; ")}`);
  }

  return layout;
}
