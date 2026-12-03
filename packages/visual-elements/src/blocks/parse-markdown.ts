import {
  createBlockId,
  type AnyBlock,
  type BlockType,
  type ProseProps,
} from "./block-schema";

const KNOWN_TYPES = new Set<BlockType>([
  "hero",
  "prose",
  "cards",
  "feed",
  "profile",
  "cta",
  "divider",
]);

const OPEN_FENCE_RE = /^<!--\s*pl:([a-z]+)\s+(\{.*\})\s*-->$/;
const CLOSE_FENCE_RE = /^<!--\s*\/pl\s*-->$/;

function makeProseBlock(markdown: string, measure: ProseProps["measure"] = "normal"): AnyBlock {
  return {
    id: createBlockId("prose"),
    type: "prose",
    props: {
      markdown,
      measure: measure === "narrow" || measure === "wide" ? measure : "normal",
    },
  };
}

/**
 * Parses portable Markdown with `<!-- pl:<type> {...} --> ... <!-- /pl -->` fences back into blocks.
 * If a fence is manually corrupted or malformed, gracefully degrades to a `prose` block without losing text.
 */
export function parseMarkdownToBlocks(markdown: string): AnyBlock[] {
  const normalized = String(markdown ?? "").replace(/\r\n?/g, "\n");
  if (!normalized.trim()) return [];

  const lines = normalized.split("\n");
  const blocks: AnyBlock[] = [];
  let looseLines: string[] = [];

  function flushLoose() {
    const joined = looseLines.join("\n").trim();
    if (joined) {
      blocks.push(makeProseBlock(joined));
    }
    looseLines = [];
  }

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const openMatch = line.trim().match(OPEN_FENCE_RE);
    if (openMatch) {
      const rawType = openMatch[1] as BlockType;
      const rawJson = openMatch[2];

      // Find matching close fence
      let closeIdx = -1;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (CLOSE_FENCE_RE.test(lines[j].trim())) {
          closeIdx = j;
          break;
        }
      }

      if (closeIdx === -1 || !KNOWN_TYPES.has(rawType)) {
        // Broken or unknown fence -> degrade cleanly to prose without losing text
        looseLines.push(line);
        i += 1;
        continue;
      }

      try {
        const parsed = JSON.parse(rawJson) as Record<string, unknown>;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Invalid block JSON");
        }
        flushLoose();
        const bodyLines = lines.slice(i + 1, closeIdx);
        if (rawType === "prose") {
          const measure =
            parsed.measure === "narrow" || parsed.measure === "wide"
              ? parsed.measure
              : "normal";
          blocks.push(makeProseBlock(bodyLines.join("\n"), measure));
        } else {
          blocks.push({
            id: createBlockId(rawType),
            type: rawType,
            props: parsed as never,
          } as AnyBlock);
        }
        i = closeIdx + 1;
        continue;
      } catch {
        // Corrupted JSON inside fence -> preserve raw lines as prose without losing text
        const preserved = lines.slice(i, closeIdx + 1).join("\n");
        looseLines.push(preserved);
        i = closeIdx + 1;
        continue;
      }
    }

    looseLines.push(line);
    i += 1;
  }

  flushLoose();
  return blocks;
}
