// Isomorphic policy/metadata contract. DIDs identify keys; runtime URNs are
// declarations about execution, never cryptographic identities or AI detection.
export const AGENT_RUNTIME_RE = /^urn:[a-z0-9][a-z0-9-]{0,31}:[a-zA-Z0-9._:/-]+$/;
export const UTC_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
export function validGeneratedAt(value) {
  return typeof value === "string" && UTC_TIMESTAMP_RE.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19);
}

export function hasPrivateProvenanceMetadata(value) {
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, child]) => ["by", "author_id", "authorId", "updatedBy", "userId"].includes(key) || hasPrivateProvenanceMetadata(child));
}
export function provenancePolicy(settings = {}) {
  return {
    enabled: settings.provenance_enabled !== false && settings.provenance_enabled !== "false",
    displayPublic: settings.provenance_display_public !== false && settings.provenance_display_public !== "false",
  };
}
export function displayProvenance(policy, provenance) {
  return policy?.displayPublic !== false && provenance?.display !== false;
}
export function provenanceClaimsText(policy) {
  return `Provenance policy (explicit opt-out): enabled=${policy.enabled}; displayPublic=${policy.displayPublic}. Declared authorship verifiable by key, not an AI detector or a truth guarantee.`;
}
