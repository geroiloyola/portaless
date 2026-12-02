// Hooks de escritura para provenance declarada (v21). Registran un evento
// firmado (Ed25519, did:key del nodo) en provenance_events y actualizan las
// columnas de publications. Degradación SILENCIOSA: si no hay llave del nodo
// o no hay DB (sitio estático), no se registra nada y el flujo principal
// nunca se rompe. El firmante es SIEMPRE la llave del nodo; actor_type
// distingue human/agent y metadata_json enlaza agent_key_id/revision_id.
import { createProvenanceStore } from "./provenance-store.js";
import { resolveNodeSigner } from "./provenance-signer.js";
import { readProvenancePolicy } from "./provenance-policy.js";
import { anchorProvenanceHead } from "@portaless/trust-storage-adapters/provenance-anchor";

/**
 * @returns evento registrado o null si se degradó en silencio.
 */
export async function recordProvenanceEvent(env, {
  targetType,
  targetKey,
  action,
  actorType = "human",
  actorDisplayName,
  metadata = {},
}) {
  try {
    if (!(await readProvenancePolicy(env)).enabled) return null;
    const signer = await resolveNodeSigner(env);
    if (!signer) return null;
    const store = await createProvenanceStore(env);
    if (!store) return null;
    try {
      await store.upsertActor({
        did: signer.did,
        type: actorType === "agent" ? "agent" : actorType === "org" ? "org" : actorType === "community" ? "community" : "human",
        displayName: actorDisplayName || (actorType === "agent" ? "Agente MCP" : "Nodo Portaless"),
        verification: "node_key",
      });
      const event = await store.appendProvenanceEvent({
        targetType,
        targetKey,
        actorDid: signer.did,
        actorType,
        action,
        signer,
        metadata: { siteDid: signer.siteDid, kid: signer.kid, ...metadata },
      });
      // Anclaje en site_attestation_log (si está disponible) con el head nuevo.
      if (event) await anchorProvenanceHead(env, targetType, targetKey, event.event_hash);
      return event;
    } finally {
      store.db?.close?.();
    }
  } catch {
    return null;
  }
}

/** Azúcar para publicaciones del nodo (target publication:<slug>). */
export async function recordPublicationProvenance(env, slug, action, extra = {}) {
  return recordProvenanceEvent(env, {
    targetType: "publication",
    targetKey: slug,
    action,
    actorType: extra.actorType ?? "human",
    actorDisplayName: extra.actorDisplayName,
    metadata: extra.metadata ?? {},
  });
}
