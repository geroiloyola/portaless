import type { AnyBlock } from "./block-schema";

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonicalize(v);
    }
    return out;
  }
  return value;
}

function stableJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

/**
 * Serializes semantic blocks into portable Markdown with single-line sorted JSON fences:
 *   <!-- pl:<type> {"..."} -->
 *   ...optional readable body...
 *   <!-- /pl -->
 * Never serializes in-memory `id` so diffs remain deterministic and clean.
 */
export function serializeBlocksToMarkdown(blocks: readonly AnyBlock[]): string {
  const sections: string[] = [];

  for (const block of blocks) {
    if (block.type === "prose") {
      const meta = stableJson({ measure: block.props.measure });
      const body = block.props.markdown.replace(/\r\n?/g, "\n");
      sections.push(`<!-- pl:prose ${meta} -->\n${body}\n<!-- /pl -->`);
      continue;
    }

    const meta = stableJson(block.props);
    sections.push(`<!-- pl:${block.type} ${meta} -->\n<!-- /pl -->`);
  }

  return sections.join("\n\n") + (sections.length > 0 ? "\n" : "");
}
