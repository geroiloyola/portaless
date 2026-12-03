import {
  createBlockId,
  type AnyBlock,
  type BlockDefinition,
  type BlockPropsMap,
  type BlockType,
} from "./block-schema";
import { heroBlock } from "./hero";
import { proseBlock } from "./prose";
import { cardsBlock } from "./cards";
import { feedBlock } from "./feed";
import { profileBlock } from "./profile";
import { ctaBlock } from "./cta";
import { dividerBlock } from "./divider";

export * from "./block-schema";
export * from "./md-ast-to-dom";
export * from "./serialize-markdown";
export * from "./parse-markdown";
export * from "./blocks-to-page-layout";
export * from "./page-layout-to-blocks";

export const BLOCK_ORDER: readonly BlockType[] = [
  "hero",
  "prose",
  "cards",
  "feed",
  "profile",
  "cta",
  "divider",
];

export const BLOCK_REGISTRY: { [K in BlockType]: BlockDefinition<K> } = {
  hero: heroBlock,
  prose: proseBlock,
  cards: cardsBlock,
  feed: feedBlock,
  profile: profileBlock,
  cta: ctaBlock,
  divider: dividerBlock,
};

export function createBlock<T extends BlockType>(
  type: T,
  overrides?: Partial<BlockPropsMap[T]>
): AnyBlock {
  const def = BLOCK_REGISTRY[type];
  return {
    id: createBlockId(type),
    type,
    props: {
      ...def.defaultProps(),
      ...(overrides ?? {}),
    } as BlockPropsMap[T],
  } as AnyBlock;
}
