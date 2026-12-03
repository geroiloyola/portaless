export type BlockType =
  | "hero"
  | "prose"
  | "cards"
  | "feed"
  | "profile"
  | "cta"
  | "divider";

export type BlockTone = "paper" | "ink" | "accent";
export type BlockAlign = "start" | "center";
export type ProseMeasure = "narrow" | "normal" | "wide";
export type CardsLayout = "grid" | "bento";
export type CardsColumns = 2 | 3 | 4;
export type FeedOrder = "recents" | "top";
export type ProfileLinkKind = "web" | "github" | "mastodon" | "email" | "rss";
export type DividerStyle = "rule" | "space" | "ornament";
export type DividerSize = "xs" | "s" | "m" | "l" | "xl";

export interface HeroProps {
  eyebrow?: string;
  title: string;
  lede?: string;
  cta?: { label: string; href: string };
  tone: BlockTone;
  align: BlockAlign;
}

export interface ProseProps {
  markdown: string;
  measure: ProseMeasure;
}

export interface CardItem {
  title: string;
  text: string;
  href?: string;
  image?: { src: string; alt: string; decorative?: boolean };
  featured?: boolean;
  span?: 1 | 2;
}

export interface CardsProps {
  layout: CardsLayout;
  columns: CardsColumns;
  items: CardItem[];
}

export interface FeedProps {
  source: "publications";
  limit: number;
  flair?: string;
  showProvenance: boolean;
  order: FeedOrder;
}

export interface ProfileLink {
  label: string;
  href: string;
  kind: ProfileLinkKind;
}

export interface ProfileProps {
  name: string;
  role?: string;
  bio: string;
  avatar?: { src: string; alt: string };
  links: ProfileLink[];
}

export interface CtaProps {
  title: string;
  text?: string;
  primary: { label: string; href: string };
  secondary?: { label: string; href: string };
  tone: BlockTone;
}

export interface DividerProps {
  style: DividerStyle;
  size: DividerSize;
}

export interface BlockPropsMap {
  hero: HeroProps;
  prose: ProseProps;
  cards: CardsProps;
  feed: FeedProps;
  profile: ProfileProps;
  cta: CtaProps;
  divider: DividerProps;
}

export interface Block<T extends BlockType = BlockType, P = BlockPropsMap[T]> {
  /** In-memory identity only; never serialized into portable Markdown. */
  id: string;
  type: T;
  props: P;
}

export type AnyBlock = {
  [K in BlockType]: Block<K, BlockPropsMap[K]>;
}[BlockType];

export interface FeedSampleItem {
  title: string;
  date?: string;
  provenance?: "manual" | "revisada" | "auto";
  href?: string;
  sample?: boolean;
}

export interface BlockRenderContext {
  doc?: Document;
  /** Zero-based index among hero blocks on the page (>0 degrades h1 -> h2). */
  heroIndex?: number;
  feedItems?: readonly FeedSampleItem[];
}

export interface BlockValidationResult {
  valid: boolean;
  errors: string[];
}

export interface BlockDefinition<T extends BlockType> {
  type: T;
  label: string;
  description: string;
  defaultProps: () => BlockPropsMap[T];
  validate: (props: BlockPropsMap[T]) => BlockValidationResult;
  render: (props: BlockPropsMap[T], ctx?: BlockRenderContext) => HTMLElement;
}

let blockCounter = 0;

export function createBlockId(prefix: BlockType = "prose"): string {
  blockCounter += 1;
  return `blk_${prefix}_${blockCounter}_${Math.random().toString(36).slice(2, 6)}`;
}

export function clampText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw.slice(0, maxLen);
}
