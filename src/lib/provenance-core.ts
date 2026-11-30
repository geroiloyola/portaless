// Tipos TS del motor de provenance declarada (v21). La implementacion pura
// vive en provenance-core.mjs (isomorfa, consumida por scripts sin loader TS).
export interface ProvenanceEvent {
  event_id: string;
  target_type: "publication" | "page" | "vote" | "webmention";
  target_key: string;
  actor_did: string;
  actor_type: "human" | "agent" | "org" | "community";
  action: "create" | "edit" | "approve" | "publish" | "vote";
  prev_hash: string | null;
  event_hash: string;
  signature: string;
  metadata?: Record<string, unknown> | null;
  created_at: string;
}

export interface ProvenanceSigner {
  did: string;
  signBytes(payload: Uint8Array): Promise<Uint8Array> | Uint8Array;
}

export interface ProvenanceState {
  status: "manual" | "auto" | "revisada" | "organizacion" | "comunidad";
  primaryDid: string | null;
  agentDid: string | null;
  reviewerDid: string | null;
  reviewedBy: string | null;
}

export interface ChainVerificationResult {
  valid: boolean;
  head: string | null;
  brokenAtIndex: number | null;
  reason: string;
}

export interface EventVerificationResult {
  valid: boolean;
  reason: string;
  expected?: string;
}

export {
  PROVENANCE_TARGET_TYPES,
  PROVENANCE_ACTIONS,
  ACTOR_TYPES,
  PROVENANCE_STATES,
  provenanceEventPayload,
  computeProvenanceEventHash,
  signProvenancePayload,
  signProvenanceEvent,
  verifyProvenanceEvent,
  verifyProvenanceChain,
  deriveProvenanceState,
  parseProvenanceTarget,
  shortenDid,
  provenanceBadgeLabel,
} from "./provenance-core.mjs";
