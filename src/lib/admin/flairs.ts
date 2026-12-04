/**
 * Flair aggregation and bulk rename/merge over Markdown posts.
 * Pure module: only a relative import of the lossless frontmatter helper (no external deps).
 */
import { parseFrontmatterDocument, updateFrontmatterFields } from "./frontmatter";

export interface FlairPostInput {
  path: string;
  slug: string;
  title?: string;
  raw: string;
}

export interface FlairUsage {
  /** Display name (first spelling seen, case preserved). */
  name: string;
  count: number;
  slugs: string[];
}

export interface FlairFileChange {
  path: string;
  slug: string;
  before: string[];
  after: string[];
  nextRaw: string;
}

const FLAIR_FIELDS = ["flairs", "tags"] as const;

export function normalizeFlairKey(flair: string): string {
  return flair.trim().toLowerCase();
}

export function readPostFlairs(raw: string): string[] {
  const doc = parseFrontmatterDocument(raw);
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (v: unknown) => {
    if (typeof v !== "string") return;
    const name = v.trim();
    const key = normalizeFlairKey(name);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(name);
  };
  for (const field of FLAIR_FIELDS) {
    const val = doc.fields[field];
    if (Array.isArray(val)) val.forEach(push);
    else push(val);
  }
  const single = doc.fields.flair;
  push(single);
  return out;
}

export function countFlairs(posts: readonly FlairPostInput[]): FlairUsage[] {
  const map = new Map<string, FlairUsage>();
  for (const post of posts) {
    for (const name of readPostFlairs(post.raw)) {
      const key = normalizeFlairKey(name);
      const usage = map.get(key) ?? { name, count: 0, slugs: [] };
      usage.count += 1;
      usage.slugs.push(post.slug);
      map.set(key, usage);
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  );
}

function renameList(list: string[], fromKey: string, to: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const value = typeof item === "string" ? item.trim() : "";
    if (!value) continue;
    const next = normalizeFlairKey(value) === fromKey ? to : value;
    const key = normalizeFlairKey(next);
    if (seen.has(key)) continue; // dedupe case-insensitively (merge)
    seen.add(key);
    out.push(next);
  }
  return out;
}

/**
 * Renames `from` -> `to` (case-insensitive match on `from`). When a post already has `to`,
 * the result is deduplicated (merge). Order is preserved; apwc/provenance/other fields untouched.
 * Returns only files that actually change.
 */
export function renameFlairInPosts(
  posts: readonly FlairPostInput[],
  from: string,
  to: string
): FlairFileChange[] {
  const target = to.trim();
  const fromKey = normalizeFlairKey(from);
  if (!fromKey || !target) return [];
  const changes: FlairFileChange[] = [];
  for (const post of posts) {
    const doc = parseFrontmatterDocument(post.raw);
    const patch: Record<string, unknown> = {};
    let touched = false;
    for (const field of FLAIR_FIELDS) {
      const val = doc.fields[field];
      if (!Array.isArray(val)) continue;
      const list = val.map((v) => String(v));
      if (!list.some((v) => normalizeFlairKey(v) === fromKey)) continue;
      patch[field] = renameList(list, fromKey, target);
      touched = true;
    }
    if (!touched) continue;
    const before = readPostFlairs(post.raw);
    const nextRaw = updateFrontmatterFields(post.raw, patch);
    changes.push({
      path: post.path,
      slug: post.slug,
      before,
      after: readPostFlairs(nextRaw),
      nextRaw,
    });
  }
  return changes;
}
