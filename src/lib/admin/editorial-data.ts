/**
 * Loads posts for the editorial views (Publications / Drafts / Scheduled / Review / Flairs).
 * Works in GitHub Direct (Contents API) and Node/Cloudflare (admin API) modes. No DOM access.
 */
import type { AdminMode } from "../admin-capabilities";
import { listDirectory, readGitHubSession, readTextFile, type GitHubSessionConfig } from "../github-direct-commit";
import { parseFrontmatterDocument } from "./frontmatter";
import type { EditorialPost, EditorialProvenance } from "./publications-views";

export interface LoadedEditorialPost {
  post: EditorialPost;
  path: string;
  sha: string;
  raw: string;
}

export interface EditorialLoadResult {
  mode: AdminMode;
  posts: EditorialPost[];
  /** Raw markdown entries (GitHub Direct only; empty in Node mode). */
  files: LoadedEditorialPost[];
  /** True when the source is unreachable / not connected. */
  unavailable: boolean;
}

export interface EditorialLoadContext {
  base?: string;
  githubSession?: GitHubSessionConfig | null;
  fetchImpl?: typeof fetch;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function normProv(v: unknown): EditorialProvenance | undefined {
  return v === "auto" || v === "revisada" || v === "manual" ? v : undefined;
}

function firstAgent(prov: Record<string, unknown> | null): { agent?: string; agentRuntime?: string } {
  if (!prov) return {};
  const agents = prov.agents;
  let agent: string | undefined;
  let runtime: string | undefined;
  if (Array.isArray(agents) && agents.length > 0) {
    const a = agents[0];
    if (typeof a === "string") agent = a;
    else if (a && typeof a === "object") {
      const o = a as Record<string, unknown>;
      agent = str(o.name) ?? str(o.agentName) ?? str(o.did);
      runtime = str(o.agentRuntime) ?? str(o.runtime);
    }
  }
  agent = agent ?? str(prov.agentName);
  runtime = runtime ?? str(prov.agentRuntime);
  return { ...(agent ? { agent } : {}), ...(runtime ? { agentRuntime: runtime } : {}) };
}

function flairList(fields: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of ["flairs", "tags"]) {
    const v = fields[key];
    if (Array.isArray(v)) for (const x of v) if (typeof x === "string" && x.trim()) out.push(x.trim());
  }
  return Array.from(new Set(out));
}

export function postFromFields(slug: string, fields: Record<string, unknown>): EditorialPost {
  const prov =
    fields.provenance && typeof fields.provenance === "object" && !Array.isArray(fields.provenance)
      ? (fields.provenance as Record<string, unknown>)
      : null;
  const apwc =
    fields.apwc && typeof fields.apwc === "object" && !Array.isArray(fields.apwc)
      ? (fields.apwc as Record<string, unknown>)
      : null;
  const version = apwc && typeof apwc.version === "number" ? apwc.version : null;
  const provType = normProv(prov?.type ?? prov?.mode ?? (typeof fields.provenance === "string" ? fields.provenance : undefined));
  const publishAt = str(fields.publishAt) ?? null;
  return {
    slug,
    title: str(fields.title) ?? slug,
    status: str(fields.status),
    draft: fields.draft === true || fields.status === "draft",
    publishAt,
    pubDate: str(fields.pubDate) ?? str(fields.date),
    flairs: flairList(fields),
    lang: str(fields.lang),
    ...(provType ? { provenanceType: provType } : {}),
    ...firstAgent(prov),
    apwcVersion: version,
  };
}

export async function loadEditorialPosts(
  mode: AdminMode,
  ctx: EditorialLoadContext = {}
): Promise<EditorialLoadResult> {
  const fetchImpl = ctx.fetchImpl ?? fetch;
  const rawBase = ctx.base ?? "/";
  const cleanBase = rawBase.endsWith("/") ? rawBase.slice(0, -1) : rawBase;

  if (mode === "github") {
    const session = ctx.githubSession !== undefined ? ctx.githubSession : readGitHubSession();
    if (!session) return { mode, posts: [], files: [], unavailable: true };
    const entries = (await listDirectory(session, `site-profiles/${session.profile}/posts`, fetchImpl)).filter((e) =>
      e.name.endsWith(".md")
    );
    const settled = await Promise.allSettled(
      entries.map(async (entry) => {
        const file = await readTextFile(session, entry.path, fetchImpl);
        if (!file) return null;
        const slug = entry.name.replace(/\.md$/i, "");
        const doc = parseFrontmatterDocument(file.content);
        return { post: postFromFields(slug, doc.fields), path: entry.path, sha: file.sha, raw: file.content };
      })
    );
    const files = settled.flatMap((r) => (r.status === "fulfilled" && r.value ? [r.value] : []));
    return { mode, posts: files.map((f) => f.post), files, unavailable: false };
  }

  if (mode === "locked") return { mode, posts: [], files: [], unavailable: true };

  const res = await fetchImpl(`${cleanBase}/admin/api/publications`, {
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  if (!res.ok) return { mode, posts: [], files: [], unavailable: true };
  const data = (await res.json()) as { publications?: Array<Record<string, unknown>> };
  const posts = (Array.isArray(data.publications) ? data.publications : [])
    .filter((p) => typeof p?.slug === "string")
    .map((p) => postFromFields(String(p.slug), p));
  return { mode, posts, files: [], unavailable: false };
}
