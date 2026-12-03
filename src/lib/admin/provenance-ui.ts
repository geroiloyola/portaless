import type { PublicationProvenance } from "../publications";

export type ProvenanceUiVariant = "manual" | "revisada" | "auto";

export interface ProvenanceUiState {
  type: ProvenanceUiVariant;
  dids: string[];
  agentName?: string;
  agentRuntime?: string;
  generatedAt?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  display: boolean;
  head?: string;
}

export function normalizeProvenanceUiState(
  raw?: (Partial<PublicationProvenance> & { reviewedAt?: string }) | null
): ProvenanceUiState {
  const rawType = raw?.type;
  const type: ProvenanceUiVariant =
    rawType === "auto" || rawType === "revisada" || rawType === "manual"
      ? rawType
      : "manual";
  return {
    type,
    dids: Array.isArray(raw?.dids) ? raw.dids.filter((d) => typeof d === "string" && d.trim()) : [],
    ...(raw?.agentName ? { agentName: raw.agentName } : {}),
    ...(raw?.agentRuntime ? { agentRuntime: raw.agentRuntime } : {}),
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
): PublicationProvenance & { reviewedAt?: string } {
  const out: PublicationProvenance & { reviewedAt?: string } = {
    type: state.type,
    dids: [...state.dids],
    display: state.display,
  };
  if (state.type !== "manual") {
    if (state.agentName) out.agentName = state.agentName;
    if (state.agentRuntime) out.agentRuntime = state.agentRuntime;
    if (state.generatedAt) out.generatedAt = state.generatedAt;
  }
  if (state.reviewedBy) out.reviewedBy = state.reviewedBy;
  if (state.reviewedAt) out.reviewedAt = state.reviewedAt;
  if (state.head) out.head = state.head;
  return out;
}
