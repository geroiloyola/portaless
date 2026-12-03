/**
 * Lossless YAML frontmatter parser & serializer for Portaless Markdown files.
 * Preserves:
 *  - Original top-level key order
 *  - Unknown top-level and nested fields (certification, private, custom keys)
 *  - Exact v0.5.0 nested `provenance` object schema (NO flat parallel keys)
 *  - Nested `repostOf` object and `flairs` / `dids` arrays
 */

export interface ParsedFrontmatterDocument {
  hasFrontmatter: boolean;
  order: string[];
  fields: Record<string, unknown>;
  body: string;
}

function unquoteScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null" || trimmed === "~") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed) && !/^0\d+/.test(trimmed)) {
    return Number(trimmed);
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    if (trimmed.startsWith("'")) {
      return trimmed.slice(1, -1).replace(/''/g, "'");
    }
    return trimmed
      .slice(1, -1)
      .replace(/\\n/g, "\n")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
  }
  return trimmed;
}

function parseInlineArray(raw: string): unknown[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (!inner) return [];
  const items: unknown[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escape = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (escape) {
      current += ch;
      escape = false;
      continue;
    }
    if (ch === "\\" && quote === '"') {
      current += ch;
      escape = true;
      continue;
    }
    if ((ch === '"' || ch === "'") && quote === null) {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === quote) {
      quote = null;
      current += ch;
      continue;
    }
    if (ch === "," && quote === null) {
      if (current.trim()) items.push(unquoteScalar(current));
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) items.push(unquoteScalar(current));
  return items;
}

export function parseFrontmatterDocument(raw: string): ParsedFrontmatterDocument {
  const text = String(raw ?? "").replace(/\r\n?/g, "\n");
  const match = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/);
  if (!match) {
    return {
      hasFrontmatter: false,
      order: [],
      fields: {},
      body: text,
    };
  }

  const fmLines = match[1].split("\n");
  const body = match[2].replace(/^\n/, "");
  const order: string[] = [];
  const fields: Record<string, unknown> = {};

  let i = 0;
  while (i < fmLines.length) {
    const line = fmLines[i];
    if (!line.trim() || line.trim().startsWith("#")) {
      i++;
      continue;
    }
    const topMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!topMatch) {
      i++;
      continue;
    }

    const key = topMatch[1];
    const valStr = topMatch[2].trim();
    if (!order.includes(key)) order.push(key);

    if (valStr) {
      if (valStr.startsWith("[") && valStr.endsWith("]")) {
        fields[key] = parseInlineArray(valStr);
      } else {
        fields[key] = unquoteScalar(valStr);
      }
      i++;
      continue;
    }

    // Multiline block: either list (`  - ...`) or nested object (`  subKey: ...`)
    i++;
    const blockLines: string[] = [];
    while (i < fmLines.length) {
      const next = fmLines[i];
      if (!next.trim()) {
        i++;
        continue;
      }
      if (/^[A-Za-z0-9_-]+\s*:/.test(next)) break;
      blockLines.push(next);
      i++;
    }

    if (blockLines.length === 0) {
      fields[key] = "";
      continue;
    }

    if (/^\s*-\s+/.test(blockLines[0])) {
      const arr: unknown[] = [];
      for (const bl of blockLines) {
        const m = bl.match(/^\s*-\s+(.*)$/);
        if (m) arr.push(unquoteScalar(m[1]));
      }
      fields[key] = arr;
      continue;
    }

    const nested: Record<string, unknown> = {};
    let j = 0;
    while (j < blockLines.length) {
      const subMatch = blockLines[j].match(/^\s+([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
      if (!subMatch) {
        j++;
        continue;
      }
      const subKey = subMatch[1];
      const subVal = subMatch[2].trim();
      if (subVal) {
        if (subVal.startsWith("[") && subVal.endsWith("]")) {
          nested[subKey] = parseInlineArray(subVal);
        } else {
          nested[subKey] = unquoteScalar(subVal);
        }
        j++;
        continue;
      }
      // Nested list inside object (e.g. provenance.dids or provenance.agents)
      j++;
      const subList: unknown[] = [];
      while (j < blockLines.length && /^\s+-\s+/.test(blockLines[j])) {
        const dashMatch = blockLines[j].match(/^(\s+)-\s+(.*)$/);
        if (!dashMatch) {
          j++;
          continue;
        }
        const dashIndent = dashMatch[1].length;
        const firstRest = dashMatch[2].trim();
        const objFirstMatch = firstRest.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
        if (objFirstMatch) {
          const itemObj: Record<string, unknown> = {};
          itemObj[objFirstMatch[1]] = unquoteScalar(objFirstMatch[2]);
          j++;
          while (j < blockLines.length) {
            const propLine = blockLines[j];
            if (/^\s+-\s+/.test(propLine)) break;
            const indentMatch = propLine.match(/^(\s+)([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
            if (!indentMatch || indentMatch[1].length <= dashIndent) break;
            itemObj[indentMatch[2]] = unquoteScalar(indentMatch[3]);
            j++;
          }
          subList.push(itemObj);
        } else {
          subList.push(unquoteScalar(firstRest));
          j++;
        }
      }
      nested[subKey] = subList;
    }
    fields[key] = nested;
  }

  return {
    hasFrontmatter: true,
    order,
    fields,
    body,
  };
}

const BARE_SAFE_KEYS = new Set(["pubDate", "lang"]);

function formatScalar(val: unknown, key?: string): string {
  if (typeof val === "boolean") return val ? "true" : "false";
  if (typeof val === "number") return Number.isFinite(val) ? String(val) : '""';
  if (val === null) return "null";
  const str = String(val);
  if (key && BARE_SAFE_KEYS.has(key) && /^[A-Za-z0-9._-]+$/.test(str)) {
    return str;
  }
  return `"${str.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
}

function serializeValue(key: string, val: unknown, indent = ""): string[] {
  if (val === undefined) return [];
  if (Array.isArray(val)) {
    const hasObjectItems = val.some(
      (item) => item !== null && typeof item === "object" && !Array.isArray(item)
    );
    if (hasObjectItems) {
      const lines = [`${indent}${key}:`];
      for (const item of val) {
        if (item !== null && typeof item === "object" && !Array.isArray(item)) {
          const entries = Object.entries(item as Record<string, unknown>).filter(
            ([, v]) => v !== undefined
          );
          if (entries.length === 0) continue;
          const [firstKey, firstVal] = entries[0];
          lines.push(`${indent}  - ${firstKey}: ${formatScalar(firstVal, firstKey)}`);
          for (let k = 1; k < entries.length; k++) {
            const [ek, ev] = entries[k];
            lines.push(`${indent}    ${ek}: ${formatScalar(ev, ek)}`);
          }
        } else {
          lines.push(`${indent}  - ${formatScalar(item)}`);
        }
      }
      return lines;
    }
    const items = val.map((item) => formatScalar(item)).join(", ");
    return [`${indent}${key}: [${items}]`];
  }
  if (val !== null && typeof val === "object") {
    const entries = Object.entries(val as Record<string, unknown>).filter(
      ([, v]) => v !== undefined
    );
    if (entries.length === 0) return [];
    const lines = [`${indent}${key}:`];
    for (const [subKey, subVal] of entries) {
      lines.push(...serializeValue(subKey, subVal, `${indent}  `));
    }
    return lines;
  }
  return [`${indent}${key}: ${formatScalar(val, key)}`];
}

export function serializeFrontmatterDocument(doc: ParsedFrontmatterDocument): string {
  const keys: string[] = [];
  for (const k of doc.order) {
    if (Object.prototype.hasOwnProperty.call(doc.fields, k) && doc.fields[k] !== undefined) {
      keys.push(k);
    }
  }
  for (const k of Object.keys(doc.fields)) {
    if (!keys.includes(k) && doc.fields[k] !== undefined) {
      keys.push(k);
    }
  }

  const lines: string[] = ["---"];
  for (const key of keys) {
    lines.push(...serializeValue(key, doc.fields[key]));
  }
  lines.push("---");
  lines.push("");
  lines.push(String(doc.body ?? "").replace(/^\n+/, ""));
  return lines.join("\n");
}

/**
 * Updates frontmatter fields in a Markdown document while preserving
 * unknown keys, nested fields, and original key order.
 */
export function updateFrontmatterFields(
  raw: string,
  patch: Record<string, unknown>,
  nextBody?: string
): string {
  const doc = parseFrontmatterDocument(raw);
  const nextFields: Record<string, unknown> = { ...doc.fields };
  const nextOrder = [...doc.order];

  for (const [key, val] of Object.entries(patch)) {
    if (val === undefined || val === null) {
      delete nextFields[key];
      continue;
    }
    if (
      typeof val === "object" &&
      !Array.isArray(val) &&
      nextFields[key] &&
      typeof nextFields[key] === "object" &&
      !Array.isArray(nextFields[key])
    ) {
      const merged: Record<string, unknown> = {
        ...(nextFields[key] as Record<string, unknown>),
      };
      for (const [sk, sv] of Object.entries(val as Record<string, unknown>)) {
        if (sv === undefined || sv === null) delete merged[sk];
        else merged[sk] = sv;
      }
      nextFields[key] = merged;
    } else {
      nextFields[key] = val;
    }
    if (!nextOrder.includes(key)) nextOrder.push(key);
  }

  // Canonical status <-> draft synchronization (single source of truth for Astro/content.config.ts)
  const patchedStatus = patch.status;
  if (patchedStatus === "published") {
    nextFields.draft = false;
    if (!nextOrder.includes("draft")) nextOrder.push("draft");
  } else if (patchedStatus === "draft") {
    nextFields.draft = true;
    if (!nextOrder.includes("draft")) nextOrder.push("draft");
  } else if (patchedStatus === "scheduled") {
    // Scheduled posts stay fail-closed via publishAt in content.config.ts / publishedPosts()
    nextFields.draft = false;
    if (!nextOrder.includes("draft")) nextOrder.push("draft");
  } else if (typeof patch.draft === "boolean" && typeof nextFields.status === "string") {
    if (patch.draft === false && nextFields.status === "draft") {
      nextFields.status = "published";
    } else if (patch.draft === true && nextFields.status === "published") {
      nextFields.status = "draft";
    }
  }

  // Strip residual AI execution metadata if provenance is switched to "manual"
  if (
    nextFields.provenance &&
    typeof nextFields.provenance === "object" &&
    !Array.isArray(nextFields.provenance)
  ) {
    const prov = nextFields.provenance as Record<string, unknown>;
    if (prov.type === "manual") {
      delete prov.agentName;
      delete prov.agentRuntime;
      delete prov.agents;
      delete prov.generatedAt;
    }
  }

  return serializeFrontmatterDocument({
    hasFrontmatter: true,
    order: nextOrder,
    fields: nextFields,
    body: nextBody !== undefined ? nextBody : doc.body,
  });
}
