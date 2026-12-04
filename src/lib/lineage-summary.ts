/**
 * Human-readable lineage & provenance summary formatter for Portaless public pages.
 *
 * Design invariants (v0.7.5):
 *  - Zero external dependencies; isomorphic across Astro SSR and browser.
 *  - Strict SVRI honesty: if `provenance.svri` is omitted, `svriBadge` is ALWAYS `null`.
 *  - SVRI level is strictly decoupled from authorship (`manual` / `mixed` / `auto`).
 *  - Respects `provenance.display === false` (hides visual provenance line while
 *    preserving APWC forensic inspection).
 */

import type { ApwcChannel, ApwcEntity, ApwcHost, ApwcLineage, ParsedApwc } from "./apwc";

export type SvriLevel = "confiable" | "seguro" | "pendiente" | "verificar" | "bajo";
export type SvriTone = "emerald" | "blue" | "slate" | "amber" | "orange";
export type AuthorshipKind = "manual" | "mixed" | "auto" | "organizacion" | "comunidad";

export interface ProvenanceAgentEntry {
  provider: string;
  model: string;
  role: "assisted" | "autonomous";
}

export interface LineageProvenanceInput {
  type?: "manual" | "auto" | "revisada" | "mixed" | "organizacion" | "comunidad";
  publisher?: string;
  dids?: string[];
  agentName?: string;
  agentRuntime?: string;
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
}

export interface LineageSummary {
  lang: "es" | "en";
  version: number | null;
  authorshipKind: AuthorshipKind | null;
  authorshipLabel: string | null;
  publisher: string | null;
  hostLabel: string | null;
  scopeLabel: string | null;
  agentLabel: string | null;
  humanLine: string;
  hideProvenanceLine: boolean;
  svriBadge: SvriBadgeSummary | null;
  modalTriggerLabel: string;
  lineageChainLabel: string | null;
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
  github_direct: { es: "GitHub Directo", en: "GitHub Direct" },
  cli: { es: "Línea de comandos (CLI)", en: "CLI" },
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

  // Special case like `gemini-google:neon:medium:editorial-assistant`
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
  const scopeDesc =
    parsed.scope === "GL"
      ? lang === "es"
        ? "Global (GL)"
        : "Global (GL)"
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
      code: parsed.scope,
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
): { kind: AuthorshipKind; label: string } | null {
  if (!type) return null;
  if (type === "revisada" || type === "mixed") {
    return {
      kind: "mixed",
      label: lang === "es" ? "Revisada (Mixed)" : "Reviewed (Mixed)",
    };
  }
  if (type === "manual") {
    return { kind: "manual", label: "Manual" };
  }
  if (type === "auto") {
    return { kind: "auto", label: "Auto" };
  }
  if (type === "organizacion") {
    return {
      kind: "organizacion",
      label: lang === "es" ? "Organización" : "Organization",
    };
  }
  if (type === "comunidad") {
    return {
      kind: "comunidad",
      label: lang === "es" ? "Comunidad" : "Community",
    };
  }
  return null;
}

function resolveAgentLabel(provenance?: LineageProvenanceInput | null): string | null {
  if (!provenance) return null;
  if (Array.isArray(provenance.agents) && provenance.agents.length > 0) {
    const formatted = provenance.agents
      .map((a) => {
        const provider = (a.provider ?? "").trim();
        const model = (a.model ?? "").trim();
        if (provider && model) return `${provider} / ${model}`;
        return provider || model;
      })
      .filter(Boolean);
    if (formatted.length > 0) return formatted.join(", ");
  }
  if (provenance.agentName && provenance.agentName.trim()) {
    return provenance.agentName.trim();
  }
  return formatAgentRuntimeLabel(provenance.agentRuntime);
}

export function formatLineageHumanLine(input: LineageSummaryInput): LineageSummary {
  const lang = normalizeLang(input.lang);
  const { apwc, parsedApwc, provenance } = input;

  const version = parsedApwc?.version ?? apwc?.version ?? null;
  const hostLabel = parsedApwc?.host ? HOST_LABELS[parsedApwc.host] ?? parsedApwc.host : null;
  const scopeLabel = parsedApwc?.scope ?? null;
  const publisher =
    (provenance?.publisher && provenance.publisher.trim()) ||
    (provenance?.reviewedBy && provenance.reviewedBy.trim()) ||
    null;

  const authorship = resolveAuthorship(provenance?.type, lang);
  const agentLabel = resolveAgentLabel(provenance);
  const svriBadge = resolveSvriBadge(provenance?.svri, lang);
  const hideProvenanceLine = provenance?.display === false;
  const apwcBreakdown = describeApwcFields(parsedApwc, lang);

  const viaWord = lang === "es" ? "vía" : "via";
  const scopeHost =
    scopeLabel && hostLabel
      ? `${scopeLabel} ${viaWord} ${hostLabel}`
      : hostLabel
        ? `${viaWord} ${hostLabel}`
        : scopeLabel;

  const segments: string[] = [];
  if (authorship) {
    const pubPrefix =
      lang === "es"
        ? publisher
          ? `Publicado por ${publisher}`
          : "Publicado"
        : publisher
          ? `Published by ${publisher}`
          : "Published";
    segments.push(pubPrefix);
    if (version !== null) segments.push(`v${version}`);
    segments.push(authorship.label);

    if (authorship.kind === "auto") {
      const autoViaTarget = agentLabel ?? hostLabel;
      const autoTail =
        scopeLabel && autoViaTarget
          ? `${scopeLabel} ${viaWord} ${autoViaTarget}`
          : autoViaTarget
            ? `${viaWord} ${autoViaTarget}`
            : scopeLabel;
      if (autoTail) segments.push(autoTail);
    } else {
      if (scopeHost) segments.push(scopeHost);
      if (authorship.kind === "mixed" && agentLabel) {
        segments.push(
          lang === "es" ? `Asistido por ${agentLabel}` : `Assisted by ${agentLabel}`
        );
      }
    }
  } else {
    segments.push(lang === "es" ? "Trazabilidad APWC" : "APWC Lineage");
    if (version !== null) segments.push(`v${version}`);
    if (scopeHost) segments.push(scopeHost);
  }

  const humanLine = segments.join(" · ");

  const lineageChainLabel =
    version !== null && version > 1 ? `v1 → v${version}` : version === 1 ? "v1" : null;

  const modalTriggerLabel =
    version !== null && version > 1
      ? lang === "es"
        ? `Ver linaje v1 → v${version} y código APWC`
        : `View v1 → v${version} lineage & APWC code`
      : lang === "es"
        ? "Ver linaje y código APWC"
        : "View lineage & APWC code";

  return {
    lang,
    version,
    authorshipKind: authorship?.kind ?? null,
    authorshipLabel: authorship?.label ?? null,
    publisher,
    hostLabel,
    scopeLabel,
    agentLabel,
    humanLine,
    hideProvenanceLine,
    svriBadge,
    modalTriggerLabel,
    lineageChainLabel,
    apwcBreakdown,
  };
}
