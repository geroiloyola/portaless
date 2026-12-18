/**
 * Human-readable lineage & provenance summary formatter for Portaless public pages.
 *
 * Design invariants (v0.7.5 / v0.7.6):
 *  - Zero external dependencies; isomorphic across Astro SSR and browser.
 *  - Strict SVRI honesty: if `provenance.svri` is omitted, `svriBadge` is ALWAYS `null`.
 *  - SVRI level is strictly decoupled from authorship (`manual` / `mixed` / `auto`).
 *  - Asymmetric human signaling (v0.7.6): highlights human authorship/review in Layer 1
 *    and listing cards without stigmatizing `auto` (no extra flag on `auto`), while
 *    stating clear accountability in Layer 2.
 *  - Respects `provenance.display === false` (hides visual provenance line & badges
 *    while preserving APWC forensic inspection).
 */

import type { ApwcChannel, ApwcEntity, ApwcHost, ApwcLineage, ParsedApwc } from "./apwc";
import { formatGusCanonicalFromUtcDate, formatGusCanonicalV2Tcj } from "./gus-time";

export type SvriLevel = "confiable" | "seguro" | "pendiente" | "verificar" | "bajo";
export type SvriTone = "emerald" | "blue" | "slate" | "amber" | "orange";
export type AuthorshipKind = "manual" | "mixed" | "auto" | "organizacion" | "comunidad";

export interface ProvenanceAgentEntry {
  provider: string;
  model: string;
  role: "assisted" | "autonomous";
  tool?: string;
}

export interface LineageProvenanceInput {
  type?: "manual" | "auto" | "revisada" | "mixed" | "organizacion" | "comunidad";
  publisher?: string;
  dids?: string[];
  agentName?: string;
  agentRuntime?: string;
  tool?: string;
  via?: string;
  agents?: ProvenanceAgentEntry[];
  svri?: SvriLevel;
  generatedAt?: string;
  display?: boolean;
  reviewedBy?: string;
  head?: string;
}

export interface SvriBadgeSummary {
  level: SvriLevel;
  tone: SvriTone;
  label: string;
  shortLabel: string;
  description: string;
}

export interface ApwcReadableField {
  key: "entity" | "scope" | "host" | "channel" | "datetime" | "version";
  label: string;
  value: string;
  code?: string;
}

export interface LineageSummaryInput {
  apwc?: ApwcLineage | null;
  parsedApwc?: ParsedApwc | null;
  provenance?: LineageProvenanceInput | null;
  lang?: string;
  /** Optional site owner fallback (formatted with `@` when provenance.publisher is absent). */
  siteOwner?: string | null;
  /** Optional publication date fallback for GUS timestamp when parsedApwc is absent. */
  pubDate?: Date | string | null;
}

export interface LineageSummary {
  lang: "es" | "en";
  version: number | null;
  authorshipKind: AuthorshipKind | null;
  authorshipLabel: string | null;
  /** Asymmetric Layer 1 suffix: present ONLY for `manual` and `revisada`/`mixed` (never `auto`). */
  triggerAuthorshipSuffix: string | null;
  publisher: string | null;
  hostLabel: string | null;
  channelLabel: string | null;
  scopeLabel: string | null;
  agentLabel: string | null;
  humanLine: string;
  hideProvenanceLine: boolean;
  svriBadge: SvriBadgeSummary | null;
  modalTriggerLabel: string;
  lineageChainLabel: string | null;
  gusDatetime: string | null;
  apwcBreakdown: ApwcReadableField[];
}

const HOST_LABELS: Record<ApwcHost, string> = {
  github_pages: "GitHub Pages",
  cloudflare: "Cloudflare Pages",
  node: "Portaless Node",
  docker: "Docker",
  local: "Local",
};

const ENTITY_LABELS: Record<ApwcEntity, { es: string; en: string }> = {
  site: { es: "Sitio web", en: "Website" },
  page: { es: "Página", en: "Page" },
  publication: { es: "Publicación", en: "Publication" },
  media: { es: "Recurso multimedia", en: "Media asset" },
  plugin: { es: "Plugin", en: "Plugin" },
  agent_policy: { es: "Política de agentes IA", en: "AI agent policy" },
};

const CHANNEL_LABELS: Record<ApwcChannel, { es: string; en: string }> = {
  web_studio: { es: "Estudio Web", en: "Web Studio" },
  mobile_editor: { es: "Editor Móvil", en: "Mobile Editor" },
  mcp_agent: { es: "Agente MCP", en: "MCP Agent" },
  github_direct: { es: "GitHub Direct", en: "GitHub Direct" },
  cli: { es: "CLI", en: "CLI" },
};

const SVRI_META: Record<
  SvriLevel,
  {
    tone: SvriTone;
    es: { label: string; shortLabel: string; description: string };
    en: { label: string; shortLabel: string; description: string };
  }
> = {
  confiable: {
    tone: "emerald",
    es: {
      label: "SVRI: Confiable",
      shortLabel: "Confiable",
      description:
        "Evaluación SVRI declarada como Confiable. Este indicador es independiente de si el texto fue manual, mixto o asistido por IA.",
    },
    en: {
      label: "SVRI: Trusted",
      shortLabel: "Trusted",
      description:
        "SVRI evaluation declared as Trusted. This signal is independent of whether authorship was manual, mixed, or AI-assisted.",
    },
  },
  seguro: {
    tone: "blue",
    es: {
      label: "SVRI: Seguro",
      shortLabel: "Seguro",
      description:
        "Evaluación SVRI declarada como Seguro. Refleja verificación comunitaria/técnica, independiente del modo de autoría.",
    },
    en: {
      label: "SVRI: Safe",
      shortLabel: "Safe",
      description:
        "SVRI evaluation declared as Safe. Reflects community/technical verification, independent of authorship mode.",
    },
  },
  pendiente: {
    tone: "slate",
    es: {
      label: "SVRI: Pendiente",
      shortLabel: "Pendiente",
      description:
        "Evaluación SVRI pendiente de revisión. No implica desconfianza ni depende del modo de autoría.",
    },
    en: {
      label: "SVRI: Pending",
      shortLabel: "Pending",
      description:
        "SVRI evaluation pending review. It does not imply distrust and is independent of authorship mode.",
    },
  },
  verificar: {
    tone: "amber",
    es: {
      label: "SVRI: Verificar",
      shortLabel: "Verificar",
      description:
        "Evaluación SVRI marcada para verificación adicional antes de citar o reutilizar este contenido.",
    },
    en: {
      label: "SVRI: Verify",
      shortLabel: "Verify",
      description:
        "SVRI evaluation flagged for additional verification before citing or reusing this content.",
    },
  },
  bajo: {
    tone: "orange",
    es: {
      label: "SVRI: Bajo",
      shortLabel: "Bajo",
      description:
        "Evaluación SVRI declarada con nivel Bajo. Revisa las fuentes y el linaje forense antes de confiar en este contenido.",
    },
    en: {
      label: "SVRI: Low",
      shortLabel: "Low",
      description:
        "SVRI evaluation declared as Low. Review sources and forensic lineage before relying on this content.",
    },
  },
};

function normalizeLang(lang?: string): "es" | "en" {
  return typeof lang === "string" && lang.toLowerCase().startsWith("es") ? "es" : "en";
}

/**
 * Resolves the effective document language (`es` | `en`) with explicit priority:
 *  1. explicit frontmatter/page lang (`post.data.lang` / `page.lang`)
 *  2. slug prefix (`en`, `en-*`, `en/*` -> `"en"`; `es`, `es-*`, `es/*` -> `"es"`)
 *  3. site default language (`siteLang`, defaulting to `"es"`).
 */
export function resolveDocumentLang(opts: {
  explicitLang?: string | null;
  slug?: string | null;
  siteLang?: string | null;
}): "es" | "en" {
  const explicit = (opts.explicitLang ?? "").trim().toLowerCase();
  if (explicit === "es" || explicit.startsWith("es-") || explicit.startsWith("es_")) {
    return "es";
  }
  if (explicit === "en" || explicit.startsWith("en-") || explicit.startsWith("en_")) {
    return "en";
  }

  const slug = (opts.slug ?? "").trim().toLowerCase().replace(/^\/+/, "");
  if (slug === "en" || slug.startsWith("en-") || slug.startsWith("en/")) {
    return "en";
  }
  if (slug === "es" || slug.startsWith("es-") || slug.startsWith("es/")) {
    return "es";
  }

  const site = (opts.siteLang ?? "").trim().toLowerCase();
  if (site === "en" || site.startsWith("en-") || site.startsWith("en_")) {
    return "en";
  }
  return "es";
}

function formatHandle(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^@+/, "");
  if (!trimmed) return null;
  return `@${trimmed}`;
}

/**
 * Fase 3 / Lote 3.1: la EMISIÓN POR DEFECTO pasa a TCJ real (IERS-C-2026.1).
 * Formatea un timestamp ISO/Date/Unix en el sello GUS canónico
 * (`gt-<canonicalOf>`) con TCJ real. Devuelve `null` si la entrada está
 * vacía, es inválida o cae fuera del horizonte de la tabla (nunca lanza).
 */
export function formatGusTimestamp(input?: string | Date | number | null): string | null {
  if (input === null || input === undefined || input === "") return null;
  const canonical = formatGusCanonicalV2Tcj(input, { strict: false });
  return canonical === null ? null : `gt-${canonical}`;
}

/**
 * Alias explícito v1 (solo lectura/regresión histórica): sello GUS con la
 * fecha civil UTC original, inmutable.
 */
export function formatGusTimestampV1Utc(input?: string | Date | number | null): string | null {
  if (input === null || input === undefined || input === "") return null;
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return null;
  return `gt-${formatGusCanonicalFromUtcDate(date)}`;
}

/**
 * Sello GUS v2 con TCJ real (IERS-C-2026.1), prefijo `gt-` centralizado.
 * En Lote 3.1 es semánticamente equivalente a la emisión por defecto
 * (formatGusTimestamp); se mantiene como alias explícito v2.
 */
export function formatGusTimestampV2Tcj(input?: string | Date | number | null): string | null {
  if (input === null || input === undefined || input === "") return null;
  const canonical = formatGusCanonicalV2Tcj(input, { strict: false });
  return canonical === null ? null : `gt-${canonical}`;
}

/**
 * Resolves a fallback `@owner` handle from site configuration, GitHub repository,
 * `*.github.io` site URL, or `did:apw:<owner>.github.io:...`.
 */
export function resolveSiteOwnerHandle(opts: {
  headerHandle?: string | null;
  placeholderName?: string | null;
  githubRepository?: string | null;
  siteUrl?: string | null;
  subjectDid?: string | null;
}): string | null {
  const fromHeader = formatHandle(opts.headerHandle);
  if (fromHeader) return fromHeader;

  const placeholder = (opts.placeholderName ?? "").trim().replace(/^@+/, "");
  if (/^[a-z0-9_-]{1,32}$/i.test(placeholder)) {
    return `@${placeholder}`;
  }

  const ghRepo = (opts.githubRepository ?? "").trim();
  if (ghRepo.includes("/")) {
    const owner = ghRepo.split("/")[0]?.trim();
    if (owner && /^[a-z0-9-]+$/i.test(owner)) return `@${owner}`;
  }

  if (opts.siteUrl) {
    try {
      const host = new URL(opts.siteUrl).hostname.toLowerCase();
      if (host.endsWith(".github.io")) {
        const sub = host.slice(0, -".github.io".length);
        if (sub && !sub.includes(".")) return `@${sub}`;
      }
    } catch {
      // ignore invalid URL
    }
  }

  if (opts.subjectDid) {
    const m = opts.subjectDid.match(/^did:apw:([a-z0-9-]+)\.github\.io:/i);
    if (m?.[1]) return `@${m[1]}`;
  }

  return null;
}

function titleCaseSegment(segment: string): string {
  return segment
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => {
      if (/^\d/.test(word)) return word;
      if (word.length <= 2 && /^[a-z]+$/i.test(word)) return word.toUpperCase();
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(" ");
}

/**
 * Translates a raw `urn:apw:agent:...` runtime identifier into a clean human-friendly
 * label without exposing raw URN syntax in Layer 2.
 */
export function formatAgentRuntimeLabel(urn?: string | null): string | null {
  if (!urn || typeof urn !== "string") return null;
  const trimmed = urn.trim();
  if (!trimmed) return null;

  const stripped = trimmed.replace(/^urn:apw:agent:/i, "");
  const parts = stripped.split(":").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;

  const firstParts = parts[0].split("-").filter(Boolean);
  if (
    firstParts.length === 2 &&
    ["google", "anthropic", "openai", "mistral", "meta"].includes(firstParts[1].toLowerCase())
  ) {
    const provider = titleCaseSegment(firstParts[1]);
    const family = titleCaseSegment(firstParts[0]);
    const rest = parts.slice(1, 3).map(titleCaseSegment).join(" ");
    return rest ? `${provider} / ${family} ${rest}` : `${provider} / ${family}`;
  }

  if (parts.length === 1) {
    return titleCaseSegment(parts[0]);
  }

  const provider = titleCaseSegment(parts[0]);
  const model = parts.slice(1, 3).map(titleCaseSegment).join(" ");
  return model ? `${provider} / ${model}` : provider;
}

export function resolveSvriBadge(
  svri: SvriLevel | undefined | null,
  lang: "es" | "en"
): SvriBadgeSummary | null {
  if (!svri || !(svri in SVRI_META)) {
    return null;
  }
  const meta = SVRI_META[svri];
  const copy = meta[lang];
  return {
    level: svri,
    tone: meta.tone,
    label: copy.label,
    shortLabel: copy.shortLabel,
    description: copy.description,
  };
}

export function describeApwcFields(
  parsed: ParsedApwc | null | undefined,
  lang: "es" | "en"
): ApwcReadableField[] {
  if (!parsed) return [];
  const entityLabel = ENTITY_LABELS[parsed.entity]?.[lang] ?? parsed.entity;
  const hostLabel = HOST_LABELS[parsed.host] ?? parsed.host;
  const channelLabel = CHANNEL_LABELS[parsed.channel]?.[lang] ?? parsed.channel;
  const scopeCode = parsed.scope.toUpperCase();
  const scopeDesc =
    scopeCode === "ES"
      ? "Español · ES"
      : scopeCode === "EN"
        ? "English · EN"
        : scopeCode === "GL"
          ? "Global · GL"
          : parsed.scope;

  return [
    {
      key: "entity",
      label: lang === "es" ? "Entidad" : "Entity",
      value: entityLabel,
      code: parsed.entityCode,
    },
    {
      key: "scope",
      label: lang === "es" ? "Idioma / Alcance" : "Language / Scope",
      value: scopeDesc,
    },
    {
      key: "host",
      label: lang === "es" ? "Alojamiento (Host)" : "Host",
      value: hostLabel,
      code: parsed.hostCode,
    },
    {
      key: "channel",
      label: lang === "es" ? "Canal de publicación" : "Publishing channel",
      value: channelLabel,
      code: parsed.channelCode,
    },
    {
      key: "datetime",
      label: lang === "es" ? "Fecha UTC" : "UTC timestamp",
      value: parsed.datetime,
    },
    {
      key: "version",
      label: lang === "es" ? "Versión" : "Version",
      value: `v${parsed.version}`,
    },
  ];
}

function resolveAuthorship(
  type: LineageProvenanceInput["type"],
  lang: "es" | "en"
): { kind: AuthorshipKind; label: string; triggerSuffix: string | null } | null {
  if (!type) return null;
  if (type === "revisada" || type === "mixed") {
    return {
      kind: "mixed",
      label: lang === "es" ? "Revisada (Mixed)" : "Reviewed (Mixed)",
      triggerSuffix: lang === "es" ? "Publicación revisada" : "Reviewed Publication",
    };
  }
  if (type === "manual") {
    return {
      kind: "manual",
      label: "Manual",
      triggerSuffix: lang === "es" ? "Publicación manual" : "Manual Publication",
    };
  }
  if (type === "auto") {
    return {
      kind: "auto",
      label: "Auto",
      triggerSuffix: null,
    };
  }
  if (type === "organizacion") {
    return {
      kind: "organizacion",
      label: lang === "es" ? "Organización" : "Organization",
      triggerSuffix: null,
    };
  }
  if (type === "comunidad") {
    return {
      kind: "comunidad",
      label: lang === "es" ? "Comunidad" : "Community",
      triggerSuffix: null,
    };
  }
  return null;
}

function resolveAgentModelLabel(provenance?: LineageProvenanceInput | null): string | null {
  if (!provenance) return null;
  if (Array.isArray(provenance.agents) && provenance.agents.length > 0) {
    const first = provenance.agents[0];
    const model = (first.model ?? "").trim();
    const provider = (first.provider ?? "").trim();
    if (model) return model;
    if (provider) return provider;
  }
  if (provenance.agentName && provenance.agentName.trim()) {
    return provenance.agentName.trim();
  }
  return formatAgentRuntimeLabel(provenance.agentRuntime);
}

function resolveContentLanguageName(scope: string | null, lang: "es" | "en"): string {
  const code = (scope ?? "").trim().toUpperCase();
  if (code === "ES") return "Español";
  if (code === "EN") return "English";
  return lang === "es" ? "Español" : "English";
}

/**
 * Formats the public listing card badge for `/explore/` and `/blog/` (`/publications/`).
 * Asymmetric design (v0.7.6):
 *  - `manual` -> "Publicado a mano" / "Published by hand"
 *  - `revisada` | `mixed` -> "Revisado en persona" / "Reviewed in person"
 *  - `auto` -> `null` (no prominent flag on listing cards; full lineage remains in JSON & Layer 2/3)
 *  - `display === false` -> `null`
 */
export function formatListingProvenanceBadge(
  provenance: LineageProvenanceInput | null | undefined,
  lang?: string
): string | null {
  if (!provenance || provenance.display === false) return null;
  const normLang = normalizeLang(lang);
  if (provenance.type === "manual") {
    return normLang === "es" ? "Publicado a mano" : "Published by hand";
  }
  if (provenance.type === "revisada" || provenance.type === "mixed") {
    return normLang === "es" ? "Revisado en persona" : "Reviewed in person";
  }
  if (provenance.type === "auto") {
    return null;
  }
  if (provenance.type === "organizacion") {
    return normLang === "es" ? "Organización" : "Organization";
  }
  if (provenance.type === "comunidad") {
    return normLang === "es" ? "Comunidad" : "Community";
  }
  return null;
}

/**
 * Formats the Layer 1 trigger text using ` • ` separators and asymmetric authorship suffix.
 */
export function formatLineageTriggerLabel(opts: {
  formattedDate?: string | null;
  version: number | null;
  triggerAuthorshipSuffix: string | null;
  lang: "es" | "en";
}): string {
  const parts: string[] = [];
  if (opts.formattedDate) parts.push(opts.formattedDate);
  if (opts.version !== null) parts.push(`v${opts.version}`);
  if (opts.triggerAuthorshipSuffix) parts.push(opts.triggerAuthorshipSuffix);
  if (parts.length === 0) {
    return opts.lang === "es" ? "Trazabilidad" : "Lineage";
  }
  return parts.join(" • ");
}

export function formatLineageHumanLine(input: LineageSummaryInput): LineageSummary {
  const lang = normalizeLang(input.lang);
  const { apwc, parsedApwc, provenance, siteOwner } = input;

  const version = parsedApwc?.version ?? apwc?.version ?? null;
  const hostLabel = parsedApwc?.host ? HOST_LABELS[parsedApwc.host] ?? parsedApwc.host : null;
  const channelLabel = parsedApwc?.channel
    ? CHANNEL_LABELS[parsedApwc.channel]?.[lang] ?? parsedApwc.channel
    : null;
  const scopeLabel = parsedApwc?.scope ?? null;

  const publisher =
    formatHandle(provenance?.publisher) ||
    formatHandle(provenance?.reviewedBy) ||
    formatHandle(siteOwner) ||
    null;

  const authorship = resolveAuthorship(provenance?.type, lang);
  const agentLabel = resolveAgentModelLabel(provenance);
  const svriBadge = resolveSvriBadge(provenance?.svri, lang);
  const hideProvenanceLine = provenance?.display === false;
  const apwcBreakdown = describeApwcFields(parsedApwc, lang);

  const contentLangName = resolveContentLanguageName(scopeLabel, lang);
  const explicitVia =
    (provenance?.via && provenance.via.trim()) ||
    (provenance?.tool && provenance.tool.trim()) ||
    (provenance?.agents?.[0]?.tool && provenance.agents[0].tool.trim()) ||
    null;

  let humanLine: string;

  if (authorship?.kind === "manual") {
    const viaTarget = explicitVia ?? hostLabel ?? channelLabel;
    const byPart = publisher ? (lang === "es" ? ` por ${publisher}` : ` by ${publisher}`) : "";
    const viaPart = viaTarget ? (lang === "es" ? ` vía ${viaTarget}` : ` via ${viaTarget}`) : "";
    humanLine =
      lang === "es"
        ? `Publicado y revisado${byPart} en ${contentLangName}${viaPart}`
        : `Published and reviewed${byPart} in ${contentLangName}${viaPart}`;
  } else if (authorship?.kind === "mixed") {
    const viaTarget = explicitVia ?? channelLabel ?? hostLabel;
    const byPart = publisher ? (lang === "es" ? ` por ${publisher}` : ` by ${publisher}`) : "";
    const viaPart = viaTarget ? (lang === "es" ? ` vía ${viaTarget}` : ` via ${viaTarget}`) : "";
    humanLine =
      lang === "es"
        ? `Revisado${byPart} en ${contentLangName}${viaPart}`
        : `Reviewed${byPart} in ${contentLangName}${viaPart}`;
  } else if (authorship?.kind === "auto") {
    const viaTarget = explicitVia ?? channelLabel ?? hostLabel;
    const viaPart = viaTarget ? (lang === "es" ? ` vía ${viaTarget}` : ` via ${viaTarget}`) : "";
    const agentParen = agentLabel ? ` (${agentLabel})` : "";
    if (lang === "es") {
      const lead = publisher
        ? `Instrucciones de ${publisher} y publicado automáticamente por el agente${agentParen}`
        : `Publicado automáticamente por el agente${agentParen}`;
      humanLine = `${lead}, originalmente en ${contentLangName}${viaPart}`;
    } else {
      const lead = publisher
        ? `Instructions by ${publisher} and published automatically by Agent${agentParen}`
        : `Published automatically by Agent${agentParen}`;
      humanLine = `${lead}, originally in ${contentLangName}${viaPart}`;
    }
  } else if (authorship) {
    const viaTarget = explicitVia ?? hostLabel ?? channelLabel;
    const byPart = publisher ? (lang === "es" ? ` por ${publisher}` : ` by ${publisher}`) : "";
    const viaPart = viaTarget ? (lang === "es" ? ` vía ${viaTarget}` : ` via ${viaTarget}`) : "";
    humanLine =
      lang === "es"
        ? `Publicado${byPart} (${authorship.label}) en ${contentLangName}${viaPart}`
        : `Published${byPart} (${authorship.label}) in ${contentLangName}${viaPart}`;
  } else {
    const viaTarget = hostLabel ?? channelLabel;
    const viaPart = viaTarget ? (lang === "es" ? ` vía ${viaTarget}` : ` via ${viaTarget}`) : "";
    const verPart = version !== null ? ` • v${version}` : "";
    humanLine =
      lang === "es"
        ? `Trazabilidad APWC${verPart}${viaPart}`
        : `APWC Lineage${verPart}${viaPart}`;
  }

  const lineageChainLabel =
    version !== null && version > 1 ? `v1 → v${version}` : version === 1 ? "v1" : null;

  const modalTriggerLabel =
    lang === "es" ? "Ver versiones e historial APWC" : "See versions and APWC history";

  const triggerAuthorshipSuffix = hideProvenanceLine
    ? null
    : authorship?.triggerSuffix ?? null;

  const gusDatetime = formatGusTimestamp(
    parsedApwc?.datetime ?? provenance?.generatedAt ?? input.pubDate ?? null
  );

  return {
    lang,
    version,
    authorshipKind: authorship?.kind ?? null,
    authorshipLabel: authorship?.label ?? null,
    triggerAuthorshipSuffix,
    publisher,
    hostLabel,
    channelLabel,
    scopeLabel,
    agentLabel,
    humanLine,
    hideProvenanceLine,
    svriBadge,
    modalTriggerLabel,
    lineageChainLabel,
    gusDatetime,
    apwcBreakdown,
  };
}
