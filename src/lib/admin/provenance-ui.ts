import type { PublicationProvenance } from "../publications";

export type ProvenanceUiVariant = "manual" | "revisada" | "auto";

export interface ProvenanceUiState {
  type: ProvenanceUiVariant;
  publisher?: string;
  dids: string[];
  agentName?: string;
  agentRuntime?: string;
  tool?: string;
  via?: string;
  generatedAt?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  display: boolean;
  head?: string;
}

export function normalizeProvenanceUiState(
  raw?: (Partial<PublicationProvenance> & {
    publisher?: string;
    tool?: string;
    via?: string;
    reviewedAt?: string;
  }) | null
): ProvenanceUiState {
  const rawType = raw?.type;
  const type: ProvenanceUiVariant =
    rawType === "auto" || rawType === "revisada" || rawType === "manual"
      ? rawType
      : "manual";
  return {
    type,
    ...(typeof raw?.publisher === "string" && raw.publisher.trim()
      ? { publisher: raw.publisher.trim() }
      : {}),
    dids: Array.isArray(raw?.dids) ? raw.dids.filter((d) => typeof d === "string" && d.trim()) : [],
    ...(raw?.agentName ? { agentName: raw.agentName } : {}),
    ...(raw?.agentRuntime ? { agentRuntime: raw.agentRuntime } : {}),
    ...(typeof raw?.tool === "string" && raw.tool.trim() ? { tool: raw.tool.trim() } : {}),
    ...(typeof raw?.via === "string" && raw.via.trim() ? { via: raw.via.trim() } : {}),
    ...(raw?.generatedAt ? { generatedAt: raw.generatedAt } : {}),
    ...(raw?.reviewedBy ? { reviewedBy: raw.reviewedBy } : {}),
    ...(raw?.reviewedAt ? { reviewedAt: raw.reviewedAt } : {}),
    display: raw?.display !== false,
    ...(raw?.head ? { head: raw.head } : {}),
  };
}

export function requiresAutoPublishConfirmation(
  state: ProvenanceUiState,
  targetStatus: "draft" | "published" | "private"
): boolean {
  return state.type === "auto" && targetStatus === "published";
}

export function markAsReviewed(
  state: ProvenanceUiState,
  reviewer?: string,
  now: Date = new Date()
): ProvenanceUiState {
  const reviewedBy = reviewer?.trim() || state.reviewedBy;
  return {
    ...state,
    type: "revisada",
    reviewedAt: now.toISOString(),
    ...(reviewedBy ? { reviewedBy } : {}),
  };
}

export function setProvenanceDisplay(
  state: ProvenanceUiState,
  display: boolean
): ProvenanceUiState {
  // Opt-out hides public footer badge without deleting any provenance metadata
  return {
    ...state,
    display,
  };
}

export function toFrontmatterProvenance(
  state: ProvenanceUiState
): PublicationProvenance & { publisher?: string; tool?: string; via?: string; reviewedAt?: string } {
  const out: PublicationProvenance & {
    publisher?: string;
    tool?: string;
    via?: string;
    reviewedAt?: string;
  } = {
    type: state.type,
    ...(state.publisher ? { publisher: state.publisher } : {}),
    dids: [...state.dids],
    display: state.display,
  };
  if (state.type !== "manual") {
    if (state.agentName) out.agentName = state.agentName;
    if (state.agentRuntime) out.agentRuntime = state.agentRuntime;
    if (state.tool) out.tool = state.tool;
    if (state.via) out.via = state.via;
    if (state.generatedAt) out.generatedAt = state.generatedAt;
  }
  if (state.reviewedBy) out.reviewedBy = state.reviewedBy;
  if (state.reviewedAt) out.reviewedAt = state.reviewedAt;
  if (state.head) out.head = state.head;
  return out;
}
