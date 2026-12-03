import type { ElementNode, PageLayout } from "../types";
import {
  createBlockId,
  type AnyBlock,
  type BlockType,
  type CardsColumns,
  type DividerSize,
} from "./block-schema";

const KNOWN_BLOCK_TYPES = new Set<BlockType>([
  "hero",
  "prose",
  "cards",
  "feed",
  "profile",
  "cta",
  "divider",
]);

function quantizeSpacerHeight(raw: unknown): DividerSize {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return "m";
  if (n <= 16) return "xs";
  if (n <= 28) return "s";
  if (n <= 48) return "m";
  if (n <= 76) return "l";
  return "xl";
}

function elementNodeToBlock(node: ElementNode): AnyBlock {
  const props = (node.props ?? {}) as Record<string, unknown>;

  // Exact lossless round-trip when saved from the Visual Studio
  const savedType = props.plBlockType as BlockType | undefined;
  const savedProps = props.plProps as Record<string, unknown> | undefined;
  if (savedType && KNOWN_BLOCK_TYPES.has(savedType) && savedProps && typeof savedProps === "object") {
    return {
      id: node.id || createBlockId(savedType),
      type: savedType,
      props: structuredClone(savedProps) as never,
    } as AnyBlock;
  }

  // Fallback mapping from legacy PageLayout ElementNodes
  switch (node.type) {
    case "Hero": {
      const variant = String(props.variant ?? "");
      const title = String(props.title ?? "Título");
      const subtitle = String(props.subtitle ?? "");
      const ctaText = String(props.ctaText ?? "");
      const ctaUrl = String(props.ctaUrl ?? "");
      if (variant === "compact" && ctaText && ctaUrl) {
        return {
          id: node.id || createBlockId("cta"),
          type: "cta",
          props: {
            title,
            ...(subtitle ? { text: subtitle } : {}),
            primary: { label: ctaText, href: ctaUrl },
            tone: "accent",
          },
        };
      }
      return {
        id: node.id || createBlockId("hero"),
        type: "hero",
        props: {
          title,
          ...(subtitle ? { lede: subtitle } : {}),
          ...(ctaText && ctaUrl ? { cta: { label: ctaText, href: ctaUrl } } : {}),
          tone: "paper",
          align: variant === "centered" ? "center" : "start",
        },
      };
    }

    case "Heading": {
      const level = String(props.level ?? "h2");
      const hashes = level === "h3" ? "###" : level === "h4" ? "####" : "##";
      return {
        id: node.id || createBlockId("prose"),
        type: "prose",
        props: {
          markdown: `${hashes} ${String(props.text ?? "")}`.trim(),
          measure: "normal",
        },
      };
    }

    case "Paragraph":
      return {
        id: node.id || createBlockId("prose"),
        type: "prose",
        props: {
          markdown: String(props.text ?? ""),
          measure: "normal",
        },
      };

    case "FeatureGrid": {
      const rawItems = Array.isArray(props.items) ? props.items : [];
      const cols = props.columns === 2 || props.columns === 4 ? (props.columns as CardsColumns) : 3;
      return {
        id: node.id || createBlockId("cards"),
        type: "cards",
        props: {
          layout: props.layout === "bento" ? "bento" : "grid",
          columns: cols,
          items: rawItems.slice(0, 12).map((item) => {
            const rec = (item ?? {}) as Record<string, unknown>;
            return {
              title: String(rec.title ?? "Elemento"),
              text: String(rec.description ?? rec.text ?? ""),
              ...(typeof rec.href === "string" && rec.href ? { href: rec.href } : {}),
              ...(rec.featured ? { featured: true } : {}),
              ...(rec.span === 2 ? { span: 2 as const } : {}),
            };
          }),
        },
      };
    }

    case "PostList":
      return {
        id: node.id || createBlockId("feed"),
        type: "feed",
        props: {
          source: "publications",
          limit: typeof props.limit === "number" ? Math.min(12, Math.max(1, props.limit)) : 5,
          flair: typeof props.flair === "string" ? props.flair : "",
          showProvenance: props.showProvenance !== false,
          order: props.order === "top" ? "top" : "recents",
        },
      };

    case "LinkList":
    case "ProfileHeader": {
      const rawLinks = Array.isArray(props.links) ? props.links : [];
      return {
        id: node.id || createBlockId("profile"),
        type: "profile",
        props: {
          name: String(props.title ?? props.name ?? "Perfil"),
          ...(props.subtitle ? { role: String(props.subtitle) } : {}),
          bio: String(props.bio ?? props.description ?? ""),
          links: rawLinks.slice(0, 6).map((item) => {
            const rec = (item ?? {}) as Record<string, unknown>;
            const kind =
              rec.kind === "github" ||
              rec.kind === "mastodon" ||
              rec.kind === "email" ||
              rec.kind === "rss"
                ? rec.kind
                : "web";
            return {
              label: String(rec.label ?? "Enlace"),
              href: String(rec.url ?? rec.href ?? "/"),
              kind,
            };
          }),
        },
      };
    }

    case "Spacer":
      return {
        id: node.id || createBlockId("divider"),
        type: "divider",
        props: {
          style: "space",
          size: quantizeSpacerHeight(props.height),
        },
      };

    default:
      return {
        id: node.id || createBlockId("prose"),
        type: "prose",
        props: {
          markdown: String(props.text ?? props.title ?? ""),
          measure: "normal",
        },
      };
  }
}

/**
 * Converts a canonical PageLayout into V1 semantic blocks for editing in the Visual Studio.
 */
export function pageLayoutToBlocks(layout: PageLayout): AnyBlock[] {
  if (!layout || !Array.isArray(layout.root)) return [];
  return layout.root.map((node) => elementNodeToBlock(node));
}
