// Registro de eventos de provenance (v21) desde tools MCP.
// El firmante es la llave Ed25519 del nodo (resolveNodeSigner); actor_type
// "agent" clasifica la acción y metadata_json enlaza agent_key_id/revision_id.
// Degrada en silencio si no hay llave/DB (nunca rompe la tool).
import { createProvenanceStore } from "@portaless/trust-storage-adapters/provenance-store";
import { resolveNodeSigner } from "@portaless/trust-storage-adapters/provenance-signer";

export interface McpProvenanceInput {
  targetType: "publication" | "page" | "vote" | "webmention";
  targetKey: string;
  action: "create" | "edit" | "approve" | "publish" | "vote";
  agentKeyId: string;
  agentDisplayName?: string;
  metadata?: Record<string, unknown>;
}

export async function recordMcpProvenance(
  env: Record<string, any>,
  input: McpProvenanceInput
): Promise<unknown | null> {
  try {
    const signer = await resolveNodeSigner(env);
    if (!signer) return null;
    const store = await createProvenanceStore(env);
    if (!store) return null;
    try {
      await store.upsertActor({
        did: signer.did,
        type: "agent",
        displayName: input.agentDisplayName || `Agente MCP (${input.agentKeyId})`,
        verification: "mcp_token",
      });
      return await store.appendProvenanceEvent({
        targetType: input.targetType,
        targetKey: input.targetKey,
        actorDid: signer.did,
        actorType: "agent",
        action: input.action,
        signer,
        metadata: { agentKeyId: input.agentKeyId, siteDid: signer.siteDid, ...(input.metadata ?? {}) },
      });
    } finally {
      store.db?.close?.();
    }
  } catch {
    return null;
  }
}
