/**
 * Editorial views classification for /admin/editorial. Pure module: zero dependencies.
 * Splits posts into Published / Drafts (local + repo) / Scheduled / Review (provenance auto).
 */

export type EditorialProvenance = "manual" | "revisada" | "auto";

export interface EditorialPost {
  slug: string;
  title: string;
  status?: string;
  draft?: boolean;
  publishAt?: string | null;
  pubDate?: string;
  flairs: string[];
  lang?: string;
  provenanceType?: EditorialProvenance;
  agent?: string;
  agentRuntime?: string;
  apwcVersion?: number | null;
}

export interface LocalPostDraft {
  key: string;
  slug: string;
  title: string;
  savedAt: string | null;
}

export interface DraftItem {
  id: string;
  slug: string;
  title: string;
  source: "local" | "repo";
  /** localStorage key when a local unsynced draft exists for this item. */
  localKey: string | null;
  /** True when the repo has a .md for this slug. */
  inRepo: boolean;
  updatedAt: string | null;
}

export interface EditorialViews {
  published: EditorialPost[];
  scheduled: EditorialPost[];
  repoDrafts: EditorialPost[];
  review: EditorialPost[];
}

const LOCAL_DRAFT_PREFIX = "portaless:draft:";

function ts(iso: string | null | undefined): number {
  if (!iso) return 0;
  const n = Date.parse(iso);
  return Number.isFinite(n) ? n : 0;
}

export function isDraftPost(p: EditorialPost): boolean {
  return p.draft === true || p.status === "draft";
}

export function isScheduledPost(p: EditorialPost, nowMs: number): boolean {
  return !isDraftPost(p) && ts(p.publishAt) > nowMs;
}

export function classifyPosts(posts: readonly EditorialPost[], nowMs: number = Date.now()): EditorialViews {
  const published: EditorialPost[] = [];
  const scheduled: EditorialPost[] = [];
  const repoDrafts: EditorialPost[] = [];
  for (const p of posts) {
    if (isDraftPost(p)) repoDrafts.push(p);
    else if (isScheduledPost(p, nowMs)) scheduled.push(p);
    else published.push(p);
  }
  published.sort((a, b) => ts(b.pubDate) - ts(a.pubDate));
  scheduled.sort((a, b) => ts(a.publishAt) - ts(b.publishAt));
  const review = [...published, ...scheduled].filter((p) => p.provenanceType === "auto");
  return { published, scheduled, repoDrafts, review };
}

/** Parses `portaless:draft:<mode>:post:<slug>`; returns null for non-post drafts. */
export function parseLocalPostDraftKey(key: string): { mode: string; slug: string } | null {
  if (!key.startsWith(LOCAL_DRAFT_PREFIX)) return null;
  const parts = key.slice(LOCAL_DRAFT_PREFIX.length).split(":");
  if (parts.length < 3 || parts[1] !== "post") return null;
  const slug = parts.slice(2).join(":");
  return slug ? { mode: parts[0], slug } : null;
}

interface StorageReader {
  readonly length: number;
  key(i: number): string | null;
  getItem(k: string): string | null;
}

function titleFromMarkdown(markdown: string, fallback: string): string {
  const m = /^title:\s*(.+)$/m.exec(markdown);
  if (!m) return fallback;
  const t = m[1].trim().replace(/^["']|["']$/g, "");
  return t || fallback;
}

export function readLocalPostDrafts(storage: StorageReader | null | undefined): LocalPostDraft[] {
  if (!storage) return [];
  const out: LocalPostDraft[] = [];
  try {
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key) continue;
      const parsed = parseLocalPostDraftKey(key);
      if (!parsed) continue;
      let markdown = "";
      let savedAt: string | null = null;
      try {
        const val = JSON.parse(storage.getItem(key) ?? "null") as { markdown?: unknown; savedAt?: unknown } | null;
        if (val && typeof val.markdown === "string") markdown = val.markdown;
        if (val && typeof val.savedAt === "string") savedAt = val.savedAt;
      } catch {
        continue;
      }
      if (!markdown) continue;
      out.push({ key, slug: parsed.slug, title: titleFromMarkdown(markdown, parsed.slug), savedAt });
    }
  } catch {
    return [];
  }
  return out;
}

export function buildDraftItems(
  repoDrafts: readonly EditorialPost[],
  localDrafts: readonly LocalPostDraft[],
  allRepoSlugs: readonly string[] = []
): DraftItem[] {
  const items = new Map<string, DraftItem>();
  for (const p of repoDrafts) {
    items.set(p.slug, {
      id: `repo:${p.slug}`,
      slug: p.slug,
      title: p.title || p.slug,
      source: "repo",
      localKey: null,
      inRepo: true,
      updatedAt: p.pubDate || null,
    });
  }
  const repoSet = new Set([...allRepoSlugs, ...repoDrafts.map((p) => p.slug)]);
  for (const d of localDrafts) {
    const existing = items.get(d.slug);
    items.set(d.slug, {
      id: existing ? existing.id : `local:${d.key}`,
      slug: d.slug,
      title: d.title || existing?.title || d.slug,
      source: "local",
      localKey: d.key,
      inRepo: repoSet.has(d.slug),
      updatedAt: d.savedAt || existing?.updatedAt || null,
    });
  }
  return Array.from(items.values()).sort((a, b) => {
    if ((a.source === "local") !== (b.source === "local")) return a.source === "local" ? -1 : 1;
    return ts(b.updatedAt) - ts(a.updatedAt);
  });
}

/** Builds the editor deep link. `base` is the clean base path (no trailing slash). */
export function editorHref(
  base: string,
  opts: { slug?: string; isNew?: "manual"; review?: boolean; draftKey?: string }
): string {
  const q: string[] = [];
  if (opts.slug) q.push(`slug=${encodeURIComponent(opts.slug)}`);
  if (opts.isNew) q.push(`new=${opts.isNew}`);
  if (opts.review) q.push("review=1");
  if (opts.draftKey) q.push("draft=1");
  return `${base}/admin/publications${q.length ? `?${q.join("&")}` : ""}`;
}
