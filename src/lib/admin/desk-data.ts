import type { AdminMode } from "../admin-capabilities";
import {
  listDirectory,
  parsePublicationMarkdown,
  readGitHubSession,
  readTextFile,
  type GitHubSessionConfig,
} from "../github-direct-commit";
import type { ApwcSearchInput } from "./apwc-search";
import { parseFrontmatterDocument } from "./frontmatter";

export type DeskItemKind = "page" | "publication";
export type DeskItemStatus = "draft" | "scheduled" | "published" | "private";
export type DeskItemProvenance = "manual" | "revisada" | "auto";

export interface DeskItem {
  id: string;
  kind: DeskItemKind;
  title: string;
  status: DeskItemStatus;
  provenance: DeskItemProvenance;
  updatedAt: string | null;
  href: string;
  localDraft: boolean;
}

export interface DeskSessionInfo {
  mode: AdminMode;
  repo?: string;
  branch?: string;
}

export interface DeskCommunityMetrics {
  available: boolean;
  visits: number | null;
  subscribers: number | null;
  ratings: number | null;
}

export interface DeskData {
  pulse: {
    publications: number | null;
    drafts: number | null;
    pages: number | null;
    lastPublishedAt: string | null;
  };
  recent: DeskItem[];
  /** Unsynced local drafts (listed in the Drafts view, not on the desk). */
  localDraftCount: number;
  /** Unified publications + pages catalog for APWC search & executive metrics. */
  catalog: ApwcSearchInput[];
  sessionInfo: DeskSessionInfo;
  community: DeskCommunityMetrics;
  version: {
    current: string;
    latest: string | null;
  };
  onboarding: {
    done: number;
    total: number;
  };
}

export interface DeskLoadContext {
  base?: string;
  currentVersion?: string;
  githubSession?: GitHubSessionConfig | null;
  fetchImpl?: typeof fetch;
  storage?: Storage | null;
  nowMs?: number;
}

const LOCAL_DRAFT_PREFIX = "portaless:draft:";
const MAX_RECENT_ITEMS = 5;

function getDefaultLocalStorage(): Storage | null {
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? (globalThis.localStorage ?? null)
      : null;
  } catch {
    return null;
  }
}

function normalizeProvenance(raw: unknown): DeskItemProvenance {
  if (raw === "revisada" || raw === "auto" || raw === "manual") return raw;
  return "manual";
}

function normalizeStatus(raw: unknown, publishAt?: string | null, nowMs: number = Date.now()): DeskItemStatus {
  if (raw === "draft") return "draft";
  if (raw === "private") return "private";
  if (publishAt) {
    const ts = Date.parse(publishAt);
    if (Number.isFinite(ts) && ts > nowMs) return "scheduled";
  }
  return "published";
}

function toTimestamp(iso: string | null): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function buildHref(cleanBase: string, kind: DeskItemKind, slug: string): string {
  if (kind === "page") {
    return `${cleanBase}/admin/editor?slug=${encodeURIComponent(slug)}`;
  }
  return `${cleanBase}/admin/publications?slug=${encodeURIComponent(slug)}`;
}

/**
 * Reads unsynced local drafts stored in localStorage under `portaless:draft:*`.
 */
export function readLocalDrafts(
  storage: Storage | null = getDefaultLocalStorage(),
  cleanBase: string = ""
): DeskItem[] {
  if (!storage) return [];
  const drafts: DeskItem[] = [];
  try {
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key || !key.startsWith(LOCAL_DRAFT_PREFIX)) continue;
      const raw = storage.getItem(key);
      if (!raw) continue;
      let parsed: Record<string, unknown> = {};
      try {
        const val = JSON.parse(raw);
        if (val && typeof val === "object") parsed = val as Record<string, unknown>;
      } catch {
        // plain text draft fallback
      }
      const suffix = key.slice(LOCAL_DRAFT_PREFIX.length);
      const isPage =
        parsed.kind === "page" ||
        suffix.startsWith("page:") ||
        suffix.startsWith("pages/");
      const kind: DeskItemKind = isPage ? "page" : "publication";
      const slug =
        typeof parsed.slug === "string" && parsed.slug.trim()
          ? parsed.slug.trim()
          : suffix.replace(/^(page|pages|pub|publication|publications)[:/]/, "") || "borrador";
      const title =
        typeof parsed.title === "string" && parsed.title.trim()
          ? parsed.title.trim()
          : slug;
      const updatedAt =
        typeof parsed.updatedAt === "string" && Number.isFinite(Date.parse(parsed.updatedAt))
          ? parsed.updatedAt
          : null;
      const provenance = normalizeProvenance(
        typeof parsed.provenance === "string"
          ? parsed.provenance
          : (parsed.provenance as { mode?: unknown } | undefined)?.mode
      );

      drafts.push({
        id: `${kind}:${slug}`,
        kind,
        title,
        status: "draft",
        provenance,
        updatedAt,
        href: buildHref(cleanBase, kind, slug),
        localDraft: true,
      });
    }
  } catch {
    return [];
  }
  return drafts;
}

function mergeAndSortRecent(remote: DeskItem[], localDrafts: DeskItem[]): DeskItem[] {
  // Unsynced local drafts no longer clutter the desk: they live in /admin/editorial?view=drafts.
  const byId = new Map<string, DeskItem>();
  for (const item of remote) {
    byId.set(item.id, item);
  }
  for (const draft of localDrafts) {
    const existing = byId.get(draft.id);
    if (existing) {
      byId.set(draft.id, {
        ...existing,
        title: draft.title || existing.title,
        updatedAt: draft.updatedAt || existing.updatedAt,
        localDraft: true,
      });
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => {
      if (a.localDraft !== b.localDraft) return a.localDraft ? -1 : 1;
      return toTimestamp(b.updatedAt) - toTimestamp(a.updatedAt);
    })
    .slice(0, MAX_RECENT_ITEMS);
}

function computeOnboarding(
  mode: AdminMode,
  publications: number | null,
  drafts: number | null,
  pages: number | null,
  localDraftCount: number
): { done: number; total: number } {
  const total = 3;
  if (mode === "locked") return { done: 0, total };
  let done = 1; // Connected session
  const totalContent = (publications ?? 0) + (drafts ?? 0) + (pages ?? 0) + localDraftCount;
  if (totalContent > 0) done += 1;
  if ((publications ?? 0) > 0 || (pages ?? 0) > 0) done += 1;
  return { done, total };
}

async function loadGitHubDeskData(
  context: DeskLoadContext,
  cleanBase: string,
  currentVersion: string,
  nowMs: number,
  localDrafts: DeskItem[]
): Promise<DeskData> {
  const fetchImpl = context.fetchImpl ?? fetch;
  const session = context.githubSession !== undefined ? context.githubSession : readGitHubSession();
  const staticCommunity: DeskCommunityMetrics = { available: false, visits: null, subscribers: null, ratings: null };

  if (!session) {
    return {
      pulse: { publications: null, drafts: null, pages: null, lastPublishedAt: null },
      recent: [],
      localDraftCount: localDrafts.length,
      catalog: [],
      sessionInfo: { mode: "github" },
      community: staticCommunity,
      version: { current: currentVersion, latest: null },
      onboarding: computeOnboarding("github", null, null, null, localDrafts.length),
    };
  }

  let publicationsCount: number | null = null;
  let draftsCount: number | null = null;
  let pagesCount: number | null = null;
  let lastPublishedAt: string | null = null;
  const remoteItems: DeskItem[] = [];
  const catalog: ApwcSearchInput[] = [];

  const [postsResult, pagesResult] = await Promise.allSettled([
    listDirectory(session, `site-profiles/${session.profile}/posts`, fetchImpl),
    listDirectory(session, `site-profiles/${session.profile}/pages`, fetchImpl),
  ]);

  if (postsResult.status === "fulfilled") {
    const mdEntries = postsResult.value.filter((entry) => entry.name.endsWith(".md"));
    let pubCount = 0;
    let draftCount = 0;

    // Inspect up to 50 markdown posts to extract accurate titles, statuses, dates, APWC and provenance
    const toInspect = mdEntries.slice(0, 50);
    const parsedPosts = await Promise.allSettled(
      toInspect.map(async (entry) => {
        const slug = entry.name.replace(/\.md$/i, "");
        const file = await readTextFile(session, entry.path, fetchImpl);
        if (!file) return null;
        return {
          post: parsePublicationMarkdown(file.content, slug),
          fields: parseFrontmatterDocument(file.content).fields,
        };
      })
    );

    let inspectedCount = 0;
    for (const res of parsedPosts) {
      if (res.status !== "fulfilled" || !res.value) continue;
      inspectedCount += 1;
      const { post, fields } = res.value;
      const status = normalizeStatus(post.status, post.publishAt, nowMs);
      if (status === "draft") {
        draftCount += 1;
      } else {
        pubCount += 1;
        if (post.pubDate && toTimestamp(post.pubDate) > toTimestamp(lastPublishedAt)) {
          lastPublishedAt = post.pubDate;
        }
      }
      const rawProv =
        fields.provenance && typeof fields.provenance === "object" && !Array.isArray(fields.provenance)
          ? (fields.provenance as Record<string, unknown>)
          : null;
      const rawApwc =
        fields.apwc && typeof fields.apwc === "object" && !Array.isArray(fields.apwc)
          ? (fields.apwc as { code?: string; subjectDid?: string; version?: number })
          : null;
      const provKind = normalizeProvenance(rawProv?.type ?? rawProv?.mode ?? post.provenance?.type);
      remoteItems.push({
        id: `publication:${post.slug}`,
        kind: "publication",
        title: post.title || post.slug,
        status,
        provenance: provKind,
        updatedAt: post.pubDate || null,
        href: buildHref(cleanBase, "publication", post.slug),
        localDraft: false,
      });
      catalog.push({
        slug: post.slug,
        kind: "publication",
        title: post.title || post.slug,
        flairs: post.flairs,
        lang: post.lang,
        status: post.status,
        draft: status === "draft",
        publishAt: post.publishAt ?? null,
        pubDate: post.pubDate || null,
        href: buildHref(cleanBase, "publication", post.slug),
        liveHref: `${cleanBase}/blog/${encodeURIComponent(post.slug)}/`,
        apwc: rawApwc,
        provenance: (rawProv as ApwcSearchInput["provenance"]) ?? (post.provenance as ApwcSearchInput["provenance"]),
      });
    }

    const remainingUninspected = Math.max(0, mdEntries.length - inspectedCount);
    publicationsCount = pubCount + remainingUninspected;
    draftsCount = draftCount;
  }

  if (pagesResult.status === "fulfilled") {
    const jsonEntries = pagesResult.value.filter((entry) => entry.name.endsWith(".json"));
    pagesCount = jsonEntries.length;
    const inspectedPages = await Promise.allSettled(
      jsonEntries.slice(0, 30).map(async (entry) => {
        const slug = entry.name.replace(/\.json$/i, "");
        try {
          const file = await readTextFile(session, entry.path, fetchImpl);
          if (!file) return { slug, json: null as Record<string, unknown> | null };
          return { slug, json: JSON.parse(file.content) as Record<string, unknown> };
        } catch {
          return { slug, json: null as Record<string, unknown> | null };
        }
      })
    );
    for (let i = 0; i < inspectedPages.length; i += 1) {
      const res = inspectedPages[i];
      if (res.status !== "fulfilled") continue;
      const { slug, json } = res.value;
      const title =
        typeof json?.title === "string" && json.title.trim()
          ? json.title.trim()
          : slug === "home"
            ? "Portada (/)"
            : slug;
      const flairs = Array.isArray(json?.flairs) ? json.flairs.filter((x): x is string => typeof x === "string") : [];
      const lang = typeof json?.lang === "string" ? json.lang : undefined;
      const apwc =
        json?.apwc && typeof json.apwc === "object"
          ? (json.apwc as { code?: string; subjectDid?: string; version?: number })
          : null;
      const provenance = (json?.provenance as ApwcSearchInput["provenance"]) ?? null;
      if (i < 5) {
        remoteItems.push({
          id: `page:${slug}`,
          kind: "page",
          title,
          status: "published",
          provenance: normalizeProvenance(
            typeof provenance === "string" ? provenance : provenance?.type ?? provenance?.mode
          ),
          updatedAt: null,
          href: buildHref(cleanBase, "page", slug),
          localDraft: false,
        });
      }
      catalog.push({
        slug,
        kind: "page",
        title,
        flairs,
        lang,
        status: "published",
        href: buildHref(cleanBase, "page", slug),
        liveHref: slug === "home" ? `${cleanBase}/` : `${cleanBase}/pages/${encodeURIComponent(slug)}/`,
        apwc,
        provenance,
      });
    }
  }

  const recent = mergeAndSortRecent(remoteItems, localDrafts);
  return {
    pulse: {
      publications: publicationsCount,
      drafts: draftsCount,
      pages: pagesCount,
      lastPublishedAt,
    },
    recent,
    localDraftCount: localDrafts.length,
    catalog,
    sessionInfo: { mode: "github", repo: session.repo, branch: session.branch },
    community: staticCommunity,
    version: { current: currentVersion, latest: null },
    onboarding: computeOnboarding("github", publicationsCount, draftsCount, pagesCount, localDrafts.length),
  };
}

async function loadNodeDeskData(
  mode: "node" | "cloudflare",
  context: DeskLoadContext,
  cleanBase: string,
  currentVersion: string,
  nowMs: number,
  localDrafts: DeskItem[]
): Promise<DeskData> {
  const fetchImpl = context.fetchImpl ?? fetch;

  let publicationsCount: number | null = null;
  let draftsCount: number | null = null;
  let pagesCount: number | null = null;
  let lastPublishedAt: string | null = null;
  let latestVersion: string | null = null;
  let subscribersCount: number | null = null;
  const remoteItems: DeskItem[] = [];
  const catalog: ApwcSearchInput[] = [];

  const [pubsRes, pagesRes, subsRes, updRes] = await Promise.allSettled([
    fetchImpl(`${cleanBase}/admin/api/publications`, {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    }),
    fetchImpl(`${cleanBase}/admin/api/pages`, {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    }),
    fetchImpl(`${cleanBase}/admin/api/newsletter/subscribers`, {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    }),
    fetchImpl(`${cleanBase}/admin/api/updates`, {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    }),
  ]);

  if (pubsRes.status === "fulfilled" && pubsRes.value.ok) {
    try {
      const data = (await pubsRes.value.json()) as {
        publications?: Array<{
          slug?: string;
          title?: string;
          status?: string;
          pubDate?: string;
          publishAt?: string | null;
          updatedAt?: string;
          flairs?: string[];
          lang?: string;
          apwc?: { code?: string; subjectDid?: string; version?: number } | null;
          provenance?: ApwcSearchInput["provenance"];
        }>;
      };
      if (Array.isArray(data.publications)) {
        let pubCount = 0;
        let draftCount = 0;
        for (const pub of data.publications) {
          if (!pub?.slug) continue;
          const status = normalizeStatus(pub.status, pub.publishAt, nowMs);
          const tsIso = pub.updatedAt || pub.pubDate || null;
          if (status === "draft") {
            draftCount += 1;
          } else {
            pubCount += 1;
            const pubIso = pub.pubDate || pub.updatedAt || null;
            if (pubIso && toTimestamp(pubIso) > toTimestamp(lastPublishedAt)) {
              lastPublishedAt = pubIso;
            }
          }
          const provMode =
            typeof pub.provenance === "string"
              ? pub.provenance
              : pub.provenance?.type ?? pub.provenance?.mode;
          remoteItems.push({
            id: `publication:${pub.slug}`,
            kind: "publication",
            title: pub.title || pub.slug,
            status,
            provenance: normalizeProvenance(provMode),
            updatedAt: tsIso,
            href: buildHref(cleanBase, "publication", pub.slug),
            localDraft: false,
          });
          catalog.push({
            slug: pub.slug,
            kind: "publication",
            title: pub.title || pub.slug,
            flairs: Array.isArray(pub.flairs) ? pub.flairs : [],
            lang: pub.lang,
            status: pub.status,
            draft: status === "draft",
            publishAt: pub.publishAt ?? null,
            pubDate: pub.pubDate || pub.updatedAt || null,
            href: buildHref(cleanBase, "publication", pub.slug),
            liveHref: `${cleanBase}/blog/${encodeURIComponent(pub.slug)}/`,
            apwc: pub.apwc ?? null,
            provenance: pub.provenance ?? null,
          });
        }
        publicationsCount = pubCount;
        draftsCount = draftCount;
      }
    } catch {
      // keep null
    }
  }

  if (pagesRes.status === "fulfilled" && pagesRes.value.ok) {
    try {
      const data = (await pagesRes.value.json()) as {
        pages?: Array<{
          slug?: string;
          title?: string;
          status?: string;
          updatedAt?: string;
          flairs?: string[];
          lang?: string;
          apwc?: { code?: string; subjectDid?: string; version?: number } | null;
          provenance?: ApwcSearchInput["provenance"];
        }>;
        slugs?: string[];
      };
      const list = Array.isArray(data.pages)
        ? data.pages
        : Array.isArray(data.slugs)
          ? data.slugs.map((slug) => ({ slug, title: slug, status: "published" }))
          : null;

      if (list) {
        pagesCount = list.length;
        for (const page of list) {
          if (!page?.slug) continue;
          const status = normalizeStatus(page.status, null, nowMs);
          remoteItems.push({
            id: `page:${page.slug}`,
            kind: "page",
            title: page.title || page.slug,
            status,
            provenance: "manual",
            updatedAt: page.updatedAt || null,
            href: buildHref(cleanBase, "page", page.slug),
            localDraft: false,
          });
          catalog.push({
            slug: page.slug,
            kind: "page",
            title: page.title || page.slug,
            flairs: Array.isArray(page.flairs) ? page.flairs : [],
            lang: page.lang,
            status: page.status,
            updatedAt: page.updatedAt || null,
            href: buildHref(cleanBase, "page", page.slug),
            liveHref: page.slug === "home" ? `${cleanBase}/` : `${cleanBase}/pages/${encodeURIComponent(page.slug)}/`,
            apwc: page.apwc ?? null,
            provenance: page.provenance ?? null,
          });
        }
      }
    } catch {
      // keep null
    }
  }

  if (subsRes.status === "fulfilled" && subsRes.value.ok) {
    try {
      const data = (await subsRes.value.json()) as { counts?: { confirmed?: number; total?: number } };
      if (typeof data?.counts?.confirmed === "number") subscribersCount = data.counts.confirmed;
      else if (typeof data?.counts?.total === "number") subscribersCount = data.counts.total;
    } catch {
      // keep null
    }
  }

  if (updRes.status === "fulfilled" && updRes.value.ok) {
    try {
      const data = (await updRes.value.json()) as { latestVersion?: string | null; latest?: string | null };
      latestVersion = data?.latestVersion ?? data?.latest ?? null;
    } catch {
      // keep null
    }
  }

  const recent = mergeAndSortRecent(remoteItems, localDrafts);
  return {
    pulse: {
      publications: publicationsCount,
      drafts: draftsCount,
      pages: pagesCount,
      lastPublishedAt,
    },
    recent,
    localDraftCount: localDrafts.length,
    catalog,
    sessionInfo: { mode },
    community: { available: true, visits: null, subscribers: subscribersCount, ratings: null },
    version: { current: currentVersion, latest: latestVersion },
    onboarding: computeOnboarding(mode, publicationsCount, draftsCount, pagesCount, localDrafts.length),
  };
}

/**
 * Loads Editorial Desk metrics and recent items for the active AdminMode.
 * Never invents fake 0s: any failing source degrades cleanly to `null`.
 */
export async function loadDeskData(
  mode: AdminMode,
  context: DeskLoadContext = {}
): Promise<DeskData> {
  const rawBase = context.base ?? "/";
  const cleanBase = rawBase.endsWith("/") ? rawBase.slice(0, -1) : rawBase;
  const currentVersion = context.currentVersion ?? "0.7.11";
  const nowMs = context.nowMs ?? Date.now();
  const storage = context.storage !== undefined ? context.storage : getDefaultLocalStorage();

  if (mode === "locked") {
    return {
      pulse: { publications: null, drafts: null, pages: null, lastPublishedAt: null },
      recent: [],
      localDraftCount: 0,
      catalog: [],
      sessionInfo: { mode: "locked" },
      community: { available: false, visits: null, subscribers: null, ratings: null },
      version: { current: currentVersion, latest: null },
      onboarding: { done: 0, total: 3 },
    };
  }

  const localDrafts = readLocalDrafts(storage, cleanBase);

  if (mode === "github") {
    return loadGitHubDeskData(context, cleanBase, currentVersion, nowMs, localDrafts);
  }

  return loadNodeDeskData(mode, context, cleanBase, currentVersion, nowMs, localDrafts);
}
