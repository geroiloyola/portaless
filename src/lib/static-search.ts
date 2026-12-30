// Pure, CSP-safe static search engine (zero eval, zero innerHTML, zero Node imports).
// Shared by /search-index.json, /search/, /explore/, and unit tests.

import type { ElementNode, PageLayout } from "@portaless/visual-elements/types";

export interface SearchEntry {
  id: string;
  kind: "page" | "publication";
  title: string;
  description: string;
  url: string;
  flairs: string[];
  lang: string;
  date: string;
  text: string;
  /** M-20A: control de acceso de la publicacion (solo kind "publication"). */
  access?: "public" | "members" | "paid";
  offerSlug?: string;
}

export interface SearchOptions {
  kind?: "all" | "page" | "publication";
  flair?: string;
  limit?: number;
}

export interface HighlightRange {
  start: number;
  end: number;
}

export interface SearchResult {
  entry: SearchEntry;
  score: number;
  snippet: string;
  ranges: HighlightRange[];
}

const MAX_QUERY_CHARS = 120;
const MAX_TOKENS = 12;
const DEFAULT_MAX_TEXT_CHARS = 1500;

const VISIBLE_TEXT_KEYS = new Set([
  "title",
  "subtitle",
  "heading",
  "text",
  "body",
  "label",
  "description",
  "caption",
  "quote",
  "author",
  "name",
  "bio",
  "ctaLabel",
  "buttonLabel",
  "eyebrow",
  "badge",
  "summary",
]);

export function normalizeSearchText(raw: string): string {
  return String(raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeFlairKey(raw: string): string {
  return normalizeSearchText(raw)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function tokenizeSearchQuery(query: string): string[] {
  const clipped = String(query ?? "").slice(0, MAX_QUERY_CHARS);
  const norm = normalizeSearchText(clipped);
  if (!norm) return [];
  return norm.split(" ").filter(Boolean).slice(0, MAX_TOKENS);
}

export function stripMarkupToPlainText(raw: string): string {
  return String(raw ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/[`#*_~>]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractPipeOrListText(raw: string, out: string[]): void {
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const parts = line.split("|").map((p) => p.trim()).filter(Boolean);
    for (const part of parts) {
      if (/^span=\d+/i.test(part) || /^featured$/i.test(part)) continue;
      if (/^(https?:\/\/|\/|\.\/|#)/i.test(part)) continue;
      const clean = stripMarkupToPlainText(part);
      if (clean) out.push(clean);
    }
  }
}

function walkNodes(nodes: ElementNode[] | undefined, out: string[]): void {
  if (!Array.isArray(nodes)) return;
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    const props = node.props || {};
    for (const [key, val] of Object.entries(props)) {
      if (typeof val === "string") {
        if (VISIBLE_TEXT_KEYS.has(key)) {
          const clean = stripMarkupToPlainText(val);
          if (clean) out.push(clean);
        } else if (key === "items" || key === "links" || key === "questions") {
          extractPipeOrListText(val, out);
        }
      } else if (Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === "string") {
            const clean = stripMarkupToPlainText(item);
            if (clean) out.push(clean);
          } else if (item && typeof item === "object") {
            for (const [ik, iv] of Object.entries(item as Record<string, unknown>)) {
              if (typeof iv === "string" && VISIBLE_TEXT_KEYS.has(ik)) {
                const clean = stripMarkupToPlainText(iv);
                if (clean) out.push(clean);
              }
            }
          }
        }
      }
    }
    if (Array.isArray(node.children)) walkNodes(node.children, out);
    if (Array.isArray(node.columnSlots)) {
      for (const slot of node.columnSlots) walkNodes(slot, out);
    }
  }
}

export function extractPagePlainText(layout: PageLayout, maxLen = DEFAULT_MAX_TEXT_CHARS): string {
  const parts: string[] = [];
  walkNodes(layout?.root, parts);
  const joined = parts.join(" ").replace(/\s+/g, " ").trim();
  if (joined.length <= maxLen) return joined;
  return `${joined.slice(0, maxLen - 1).trimEnd()}…`;
}

function findNormalizedRanges(original: string, tokens: string[]): HighlightRange[] {
  if (!original || tokens.length === 0) return [];
  // Build index map from normalized characters back to original UTF-16 code units
  const normChars: string[] = [];
  const origIdxMap: number[] = [];
  for (let i = 0; i < original.length; i++) {
    const ch = original[i];
    const stripped = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    for (let j = 0; j < stripped.length; j++) {
      normChars.push(stripped[j]);
      origIdxMap.push(i);
    }
  }
  const normStr = normChars.join("");
  const rawRanges: HighlightRange[] = [];

  for (const token of tokens) {
    let from = 0;
    while (from < normStr.length) {
      const idx = normStr.indexOf(token, from);
      if (idx === -1) break;
      const start = origIdxMap[idx];
      const endOrig = origIdxMap[idx + token.length - 1];
      rawRanges.push({ start, end: endOrig + 1 });
      from = idx + token.length;
    }
  }

  if (rawRanges.length === 0) return [];
  rawRanges.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: HighlightRange[] = [rawRanges[0]];
  for (let i = 1; i < rawRanges.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = rawRanges[i];
    if (curr.start <= prev.end) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

function buildSnippet(entry: SearchEntry, tokens: string[]): { snippet: string; ranges: HighlightRange[] } {
  const source = entry.description || entry.text || "";
  if (!source) return { snippet: "", ranges: [] };

  const maxSnippet = 180;
  const fullRanges = findNormalizedRanges(source, tokens);
  let sliceStart = 0;
  if (fullRanges.length > 0 && fullRanges[0].start > 60) {
    sliceStart = Math.max(0, fullRanges[0].start - 45);
  }
  let snippet = source.slice(sliceStart, sliceStart + maxSnippet);
  if (sliceStart > 0) snippet = `…${snippet}`;
  if (sliceStart + maxSnippet < source.length) snippet = `${snippet}…`;

  const ranges = findNormalizedRanges(snippet, tokens);
  return { snippet, ranges };
}

function scoreField(normField: string, tokens: string[], normPhrase: string, weight: number): number {
  if (!normField) return 0;
  let score = 0;
  if (normPhrase && normField.includes(normPhrase)) {
    score += weight * 2;
  }
  const words = normField.split(" ");
  for (const token of tokens) {
    if (normField.includes(token)) {
      score += weight;
      if (words.some((w) => w.startsWith(token))) {
        score += Math.ceil(weight / 2);
      }
    }
  }
  return score;
}

export function searchIndex(
  entries: readonly SearchEntry[],
  query: string,
  options: SearchOptions = {}
): SearchResult[] {
  const kind = options.kind ?? "all";
  const flairFilter = options.flair ? normalizeFlairKey(options.flair) : "";
  const limit = options.limit && options.limit > 0 ? options.limit : 100;
  const tokens = tokenizeSearchQuery(query);
  const normPhrase = normalizeSearchText(String(query ?? "").slice(0, MAX_QUERY_CHARS));

  const results: SearchResult[] = [];

  for (const entry of entries) {
    if (kind !== "all" && entry.kind !== kind) continue;
    if (flairFilter) {
      const entryFlairs = (entry.flairs || []).map(normalizeFlairKey);
      if (!entryFlairs.includes(flairFilter)) continue;
    }

    if (tokens.length === 0) {
      results.push({
        entry,
        score: 1,
        snippet: entry.description || entry.text.slice(0, 160),
        ranges: [],
      });
      continue;
    }

    const normTitle = normalizeSearchText(entry.title);
    const normFlairs = normalizeSearchText((entry.flairs || []).join(" "));
    const normDesc = normalizeSearchText(entry.description);
    const normText = normalizeSearchText(entry.text);
    const combined = `${normTitle} ${normFlairs} ${normDesc} ${normText}`;

    const matchesAll = tokens.every((t) => combined.includes(t));
    if (!matchesAll) continue;

    const score =
      scoreField(normTitle, tokens, normPhrase, 12) +
      scoreField(normFlairs, tokens, normPhrase, 8) +
      scoreField(normDesc, tokens, normPhrase, 5) +
      scoreField(normText, tokens, normPhrase, 2);

    const { snippet, ranges } = buildSnippet(entry, tokens);
    results.push({ entry, score, snippet, ranges });
  }

  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const dateCmp = (b.entry.date || "").localeCompare(a.entry.date || "");
    if (dateCmp !== 0) return dateCmp;
    return a.entry.title.localeCompare(b.entry.title);
  });

  return results.slice(0, limit);
}

export interface DynamicPublicationInput {
  slug: string;
  title: string;
  description?: string;
  flairs?: string[];
  lang?: string;
  pubDate?: string;
  href?: string;
}

export function mergeSearchEntries(
  staticEntries: readonly SearchEntry[],
  dynamicPublications: readonly DynamicPublicationInput[],
  basePath = "/"
): SearchEntry[] {
  const normBase = basePath.endsWith("/") ? basePath : `${basePath}/`;
  const seenUrls = new Set(staticEntries.map((e) => e.url.replace(/\/+$/, "")));
  const merged = [...staticEntries];

  for (const pub of dynamicPublications) {
    if (!pub || typeof pub.slug !== "string" || !pub.slug.trim()) continue;
    const rawHref = pub.href || `/blog/${encodeURIComponent(pub.slug)}/`;
    const url = rawHref.startsWith(normBase)
      ? rawHref
      : `${normBase}${rawHref.replace(/^\/+/, "")}`;
    const key = url.replace(/\/+$/, "");
    if (seenUrls.has(key)) continue;
    seenUrls.add(key);

    merged.push({
      id: `publication:${pub.slug}`,
      kind: "publication",
      title: pub.title || pub.slug,
      description: pub.description || "",
      url,
      flairs: Array.isArray(pub.flairs) ? pub.flairs : [],
      lang: pub.lang === "en" ? "en" : "es",
      date: pub.pubDate || "",
      text: pub.description || "",
    });
  }

  return merged;
}
