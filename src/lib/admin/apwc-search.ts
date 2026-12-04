/**
 * Smart client-side search & APWC filter index for Publications + Pages.
 * Pure module: zero external dependencies (only relative import from ../apwc).
 */
import { APWC_CHANNELS, APWC_HOSTS, decodeBase58Fixed, parseApwc, type ApwcChannel, type ApwcHost, type ParsedApwc } from "../apwc";

export type ApwcSearchItemKind = "publication" | "page";
export type ApwcSearchAuthorship = "manual" | "revisada" | "auto";

export interface ApwcSearchAgentInput {
  provider?: string;
  model?: string;
  name?: string;
  agentName?: string;
  did?: string;
  tool?: string;
  role?: string;
  agentRuntime?: string;
}

export interface ApwcSearchInput {
  slug: string;
  kind: ApwcSearchItemKind;
  title: string;
  flairs?: string[];
  lang?: string;
  status?: string;
  draft?: boolean;
  publishAt?: string | null;
  pubDate?: string | null;
  updatedAt?: string | null;
  href?: string;
  liveHref?: string;
  apwc?: {
    code?: string;
    subjectDid?: string;
    version?: number;
  } | null;
  parsedApwc?: ParsedApwc | null;
  provenance?: {
    type?: string;
    mode?: string;
    publisher?: string;
    agentName?: string;
    agentRuntime?: string;
    tool?: string;
    via?: string;
    agents?: Array<string | ApwcSearchAgentInput>;
  } | string | null;
}

export interface ApwcSearchRecord {
  id: string;
  slug: string;
  kind: ApwcSearchItemKind;
  title: string;
  flairs: string[];
  lang: "es" | "en" | "";
  status: "draft" | "scheduled" | "published";
  pubDate: string | null;
  publishAt: string | null;
  href: string;
  liveHref: string;
  apwcCode: string | null;
  subjectDid: string | null;
  apwcVersion: number | null;
  host: ApwcHost | null;
  channel: ApwcChannel | null;
  /** Normalized channel/host tags for quick filter chips (e.g. github_pages, github_direct, antigravity, mcp). */
  channels: string[];
  authorship: ApwcSearchAuthorship;
  publisher: string | null;
  agentLabels: string[];
  agentRuntime: string | null;
  searchText: string;
}

export interface ApwcSearchFilters {
  query?: string;
  type?: "all" | ApwcSearchItemKind;
  authorship?: "all" | ApwcSearchAuthorship;
  channel?: string;
  lang?: "all" | "es" | "en";
}

export const BASE_CHANNEL_OPTIONS: readonly string[] = [
  "github_pages",
  "github_direct",
  "antigravity",
  "mcp",
];

const HOST_BY_CODE = new Map<string, ApwcHost>(
  (Object.entries(APWC_HOSTS) as Array<[ApwcHost, string]>).map(([k, v]) => [v, k])
);
const CHANNEL_BY_CODE = new Map<string, ApwcChannel>(
  (Object.entries(APWC_CHANNELS) as Array<[ApwcChannel, string]>).map(([k, v]) => [v, k])
);

const HOST_SYNONYMS: Record<ApwcHost, string> = {
  github_pages: "github pages gh",
  cloudflare: "cloudflare pages cf",
  node: "portaless node nodo nd",
  docker: "docker dk",
  local: "local lc",
};

const CHANNEL_SYNONYMS: Record<ApwcChannel, string> = {
  web_studio: "web studio estudio web wb",
  mobile_editor: "mobile editor editor movil mb",
  mcp_agent: "mcp agent agente mcp mc",
  github_direct: "github direct gd",
  cli: "cli sh",
};

export function normalizeSearchText(text: string): string {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export interface StructuralApwc {
  version: number | null;
  host: ApwcHost | null;
  scope: string | null;
  channel: ApwcChannel | null;
}

/**
 * Synchronous structural decoder for 21-char APWC codes (`AW` + 8 ts + 2 ver + 2 host + 2 entity + 2 scope + 2 channel + 1 chk).
 * Used as fallback when `parsedApwc` was not pre-validated asynchronously with `parseApwc()`.
 */
export function decodeApwcStructural(code: string | null | undefined): StructuralApwc {
  if (!code || typeof code !== "string" || code.length !== 21 || !code.startsWith("AW")) {
    return { version: null, host: null, scope: null, channel: null };
  }
  let version: number | null = null;
  try {
    version = decodeBase58Fixed(code.slice(10, 12));
  } catch {
    version = null;
  }
  const host = HOST_BY_CODE.get(code.slice(12, 14)) ?? null;
  const scope = code.slice(16, 18) || null;
  const channel = CHANNEL_BY_CODE.get(code.slice(18, 20)) ?? null;
  return { version, host, scope, channel };
}

function normAuthorship(prov: ApwcSearchInput["provenance"]): ApwcSearchAuthorship {
  const raw =
    typeof prov === "string"
      ? prov
      : prov && typeof prov === "object"
        ? prov.type ?? prov.mode
        : undefined;
  if (raw === "auto") return "auto";
  if (raw === "revisada" || raw === "mixed") return "revisada";
  return "manual";
}

function extractAgentLabels(prov: ApwcSearchInput["provenance"]): { labels: string[]; runtime: string | null; extra: string[] } {
  if (!prov || typeof prov !== "object") return { labels: [], runtime: null, extra: [] };
  const labels: string[] = [];
  const extra: string[] = [];
  const seen = new Set<string>();
  const addLabel = (raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    const k = normalizeSearchText(clean);
    if (seen.has(k)) return;
    seen.add(k);
    labels.push(clean);
  };
  if (Array.isArray(prov.agents)) {
    for (const entry of prov.agents) {
      if (typeof entry === "string") {
        addLabel(entry);
      } else if (entry && typeof entry === "object") {
        const parts = [entry.provider, entry.model].filter((s): s is string => typeof s === "string" && !!s.trim());
        if (parts.length > 0) addLabel(parts.join(" "));
        else if (entry.name) addLabel(entry.name);
        else if (entry.agentName) addLabel(entry.agentName);
        else if (entry.did) addLabel(entry.did);
        if (entry.tool) extra.push(entry.tool);
        if (entry.agentRuntime) extra.push(entry.agentRuntime);
      }
    }
  }
  if (typeof prov.agentName === "string" && prov.agentName.trim()) addLabel(prov.agentName);
  const runtime = typeof prov.agentRuntime === "string" && prov.agentRuntime.trim() ? prov.agentRuntime.trim() : null;
  if (runtime) extra.push(runtime);
  if (typeof prov.tool === "string" && prov.tool.trim()) extra.push(prov.tool.trim());
  if (typeof prov.via === "string" && prov.via.trim()) extra.push(prov.via.trim());
  return { labels, runtime, extra };
}

function normLang(raw: string | null | undefined, scope: string | null): "es" | "en" | "" {
  const s = (raw || scope || "").trim().toLowerCase();
  if (s === "es" || s.startsWith("es-")) return "es";
  if (s === "en" || s.startsWith("en-")) return "en";
  return "";
}

function normStatus(item: ApwcSearchInput, nowMs: number): "draft" | "scheduled" | "published" {
  if (item.draft === true || item.status === "draft") return "draft";
  if (item.publishAt) {
    const ts = Date.parse(item.publishAt);
    if (Number.isFinite(ts) && ts > nowMs) return "scheduled";
  }
  return "published";
}

function deriveChannels(
  host: ApwcHost | null,
  channel: ApwcChannel | null,
  extraTokens: string[]
): string[] {
  const set = new Set<string>();
  if (host) set.add(host);
  if (channel) {
    set.add(channel === "mcp_agent" ? "mcp" : channel);
  }
  const joined = normalizeSearchText(extraTokens.join(" "));
  if (joined.includes("antigravity")) set.add("antigravity");
  if (joined.includes("mcp")) set.add("mcp");
  if (joined.includes("github-direct") || joined.includes("github direct")) set.add("github_direct");
  if (joined.includes("github-pages") || joined.includes("github pages")) set.add("github_pages");
  return Array.from(set);
}

function buildRecord(item: ApwcSearchInput, parsed: ParsedApwc | null, nowMs: number): ApwcSearchRecord {
  const code = item.apwc?.code?.trim() || parsed?.apwc || null;
  const structural = parsed
    ? { version: parsed.version, host: parsed.host, scope: parsed.scope, channel: parsed.channel }
    : decodeApwcStructural(code);
  const version = typeof item.apwc?.version === "number" ? item.apwc.version : structural.version;
  const subjectDid = item.apwc?.subjectDid?.trim() || null;
  const authorship = normAuthorship(item.provenance);
  const publisher =
    item.provenance && typeof item.provenance === "object" && typeof item.provenance.publisher === "string"
      ? item.provenance.publisher.trim() || null
      : null;
  const { labels: agentLabels, runtime: agentRuntime, extra: agentExtra } = extractAgentLabels(item.provenance);
  const flairs = Array.isArray(item.flairs) ? item.flairs.filter((f) => typeof f === "string" && f.trim()) : [];
  const lang = normLang(item.lang, structural.scope);
  const channels = deriveChannels(structural.host, structural.channel, [...agentLabels, ...agentExtra]);

  const tokens: string[] = [
    item.title,
    item.slug,
    item.kind,
    ...flairs,
    code ?? "",
    subjectDid ?? "",
    version ? `v${version}` : "",
    structural.host ? HOST_SYNONYMS[structural.host] : "",
    structural.channel ? CHANNEL_SYNONYMS[structural.channel] : "",
    structural.scope ?? "",
    lang,
    authorship,
    publisher ?? "",
    ...agentLabels,
    ...agentExtra,
    ...channels,
  ];

  const defaultHref =
    item.kind === "page"
      ? `/admin/editor?slug=${encodeURIComponent(item.slug)}`
      : `/admin/publications?slug=${encodeURIComponent(item.slug)}`;
  const defaultLive =
    item.kind === "page"
      ? item.slug === "home"
        ? "/"
        : `/pages/${encodeURIComponent(item.slug)}/`
      : `/blog/${encodeURIComponent(item.slug)}/`;

  return {
    id: `${item.kind}:${item.slug}`,
    slug: item.slug,
    kind: item.kind,
    title: item.title || item.slug,
    flairs,
    lang,
    status: normStatus(item, nowMs),
    pubDate: item.pubDate ?? item.updatedAt ?? null,
    publishAt: item.publishAt ?? null,
    href: item.href ?? defaultHref,
    liveHref: item.liveHref ?? defaultLive,
    apwcCode: code,
    subjectDid,
    apwcVersion: version,
    host: structural.host,
    channel: structural.channel,
    channels,
    authorship,
    publisher,
    agentLabels,
    agentRuntime,
    searchText: normalizeSearchText(tokens.join(" ")),
  };
}

export function buildApwcSearchIndex(
  items: readonly ApwcSearchInput[],
  nowMs: number = Date.now()
): ApwcSearchRecord[] {
  return items.map((item) => buildRecord(item, item.parsedApwc ?? null, nowMs));
}

export async function buildApwcSearchIndexAsync(
  items: readonly ApwcSearchInput[],
  nowMs: number = Date.now()
): Promise<ApwcSearchRecord[]> {
  return Promise.all(
    items.map(async (item) => {
      let parsed = item.parsedApwc ?? null;
      if (!parsed && item.apwc?.code) {
        try {
          parsed = await parseApwc(item.apwc.code);
        } catch {
          parsed = null;
        }
      }
      return buildRecord(item, parsed, nowMs);
    })
  );
}

export function extractAvailableChannels(records: readonly ApwcSearchRecord[]): string[] {
  const ordered = [...BASE_CHANNEL_OPTIONS];
  const seen = new Set(ordered);
  for (const r of records) {
    for (const ch of r.channels) {
      if (!seen.has(ch)) {
        seen.add(ch);
        ordered.push(ch);
      }
    }
  }
  return ordered;
}

export function filterApwcSearch(
  records: readonly ApwcSearchRecord[],
  filters: ApwcSearchFilters = {}
): ApwcSearchRecord[] {
  const q = normalizeSearchText(filters.query ?? "");
  const terms = q ? q.split(/\s+/).filter(Boolean) : [];
  const type = filters.type ?? "all";
  const authorship = filters.authorship ?? "all";
  const channel = filters.channel && filters.channel !== "all" ? normalizeSearchText(filters.channel) : "";
  const lang = filters.lang ?? "all";

  return records.filter((r) => {
    if (type !== "all" && r.kind !== type) return false;
    if (authorship !== "all" && r.authorship !== authorship) return false;
    if (channel && !r.channels.includes(channel)) return false;
    if (lang !== "all" && r.lang !== lang) return false;
    if (terms.length > 0 && !terms.every((t) => r.searchText.includes(t))) return false;
    return true;
  });
}
