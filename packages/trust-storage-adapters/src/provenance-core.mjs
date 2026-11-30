// Provenance declarada (Fase 2, esquema v21): motor PURO e isomorfo de la
// cadena de eventos firmada con Ed25519. Reutiliza EXCLUSIVAMENTE
// ./ed25519-signing-core.mjs para canonical JSON, SHA-256, did:key y
// firma/verificacion Ed25519 (cero primitivas duplicadas).
//
// Semantica: cada evento declara QUE LLAVE (did:key) firmo un cambio
// (create/edit/approve/publish/vote) sobre un target. Es provenance
// declarada y verificable offline -- nunca un "detector de IA" ni garantia
// de veracidad.
import {
  canonicalJson,
  encodeBase64Url,
  sha256Hex,
  timingSafeEqualHex,
  verifyEd25519Signature,
} from "./ed25519-signing-core.mjs";

export const PROVENANCE_TARGET_TYPES = ["publication", "page", "vote", "webmention"];
export const PROVENANCE_ACTIONS = ["create", "edit", "approve", "publish", "vote"];
export const ACTOR_TYPES = ["human", "agent", "org", "community"];
export const PROVENANCE_STATES = ["manual", "auto", "revisada", "organizacion", "comunidad"];

/** Acciones que cambian el estado de provenance de un target. */
const STATE_RELEVANT_ACTIONS = ["create", "edit", "approve", "publish"];

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** Payload canonico de un evento: todo menos event_hash y signature. */
export function provenanceEventPayload(event) {
  if (!event || typeof event !== "object") throw new Error("provenance event must be an object");
  const { event_hash, signature, ...rest } = event;
  return rest;
}

/** event_hash = sha256 del JSON canonico del payload (sin event_hash/signature). */
export async function computeProvenanceEventHash(payload) {
  return sha256Hex(new TextEncoder().encode(canonicalJson(payload)));
}

/** Firma el payload canonico INCLUYENDO event_hash (la firma cubre el hash). */
export async function signProvenancePayload(payloadWithHash, signer) {
  const bytes = new TextEncoder().encode(canonicalJson(payloadWithHash));
  return encodeBase64Url(await signer.signBytes(bytes));
}

/**
 * Construye y firma un evento de provenance.
 * input: { eventId?, targetType, targetKey, actorDid, actorType, action, prevHash, metadata?, createdAt? }
 * signer: { did, signBytes } — signer.did DEBE ser actorDid (la firma verifica
 * contra actor_did).
 */
export async function signProvenanceEvent(input, signer) {
  const targetType = String(input?.targetType ?? "");
  const targetKey = String(input?.targetKey ?? "").trim();
  const actorDid = String(input?.actorDid ?? "");
  const actorType = String(input?.actorType ?? "");
  const action = String(input?.action ?? "");
  if (!PROVENANCE_TARGET_TYPES.includes(targetType)) throw new Error(`invalid target_type: ${targetType}`);
  if (!targetKey) throw new Error("target_key is required");
  if (!actorDid.startsWith("did:")) throw new Error(`invalid actor_did: ${actorDid || "(empty)"}`);
  if (!ACTOR_TYPES.includes(actorType)) throw new Error(`invalid actor_type: ${actorType}`);
  if (!PROVENANCE_ACTIONS.includes(action)) throw new Error(`invalid action: ${action}`);
  if (!signer || signer.did !== actorDid || typeof signer.signBytes !== "function") {
    throw new Error("signer.did must equal actor_did and provide signBytes");
  }
  const payload = {
    event_id: input.eventId || crypto.randomUUID(),
    target_type: targetType,
    target_key: targetKey,
    actor_did: actorDid,
    actor_type: actorType,
    action,
    prev_hash: input.prevHash ?? null,
    metadata: input.metadata ?? null,
    created_at: input.createdAt || new Date().toISOString(),
  };
  const event_hash = await computeProvenanceEventHash(payload);
  const signature = await signProvenancePayload({ ...payload, event_hash }, signer);
  return { ...payload, event_hash, signature };
}

/**
 * Verifica un evento individual offline: shape + event_hash recalculado
 * (comparacion en tiempo constante) + firma Ed25519 contra actor_did.
 */
export async function verifyProvenanceEvent(event) {
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    return { valid: false, reason: "not_an_object" };
  }
  const required = ["event_id", "target_type", "target_key", "actor_did", "actor_type", "action", "event_hash", "signature", "created_at"];
  for (const key of required) {
    if (event[key] === undefined || event[key] === null || event[key] === "") {
      return { valid: false, reason: `missing_${key}` };
    }
  }
  if (!PROVENANCE_TARGET_TYPES.includes(event.target_type)) return { valid: false, reason: "invalid_target_type" };
  if (!ACTOR_TYPES.includes(event.actor_type)) return { valid: false, reason: "invalid_actor_type" };
  if (!PROVENANCE_ACTIONS.includes(event.action)) return { valid: false, reason: "invalid_action" };
  if (typeof event.event_hash !== "string" || !SHA256_HEX_RE.test(event.event_hash.toLowerCase())) {
    return { valid: false, reason: "invalid_event_hash" };
  }
  let payload;
  try {
    payload = provenanceEventPayload(event);
  } catch {
    return { valid: false, reason: "invalid_payload" };
  }
  const recomputed = await computeProvenanceEventHash(payload);
  if (!timingSafeEqualHex(recomputed, String(event.event_hash).toLowerCase())) {
    return { valid: false, reason: "hash_mismatch", expected: recomputed };
  }
  let sigOk = false;
  try {
    sigOk = await verifyEd25519Signature(
      event.actor_did,
      new TextEncoder().encode(canonicalJson({ ...payload, event_hash: event.event_hash })),
      event.signature
    );
  } catch {
    sigOk = false;
  }
  if (!sigOk) return { valid: false, reason: "invalid_signature" };
  return { valid: true, reason: "ok" };
}

function sortEvents(events) {
  return [...(events ?? [])].sort(
    (a, b) =>
      String(a?.created_at ?? "").localeCompare(String(b?.created_at ?? "")) ||
      String(a?.event_id ?? "").localeCompare(String(b?.event_id ?? ""))
  );
}

/**
 * Verifica la cadena completa: continuidad (events[i].prev_hash ===
 * events[i-1].event_hash; el primero debe tener prev_hash null), hash de cada
 * eslabon y firma valida en cada eslabon. 100 % offline.
 */
export async function verifyProvenanceChain(events) {
  if (!Array.isArray(events)) return { valid: false, head: null, brokenAtIndex: null, reason: "not_an_array" };
  const sorted = sortEvents(events);
  let prev = null;
  for (let i = 0; i < sorted.length; i++) {
    const ev = sorted[i];
    const expectedPrev = i === 0 ? null : prev;
    const actualPrev = ev?.prev_hash ?? null;
    if (actualPrev !== expectedPrev) {
      return { valid: false, head: prev, brokenAtIndex: i, reason: "prev_hash_mismatch" };
    }
    const v = await verifyProvenanceEvent(ev);
    if (!v.valid) {
      return { valid: false, head: prev, brokenAtIndex: i, reason: v.reason };
    }
    prev = ev.event_hash;
  }
  return { valid: true, head: prev, brokenAtIndex: null, reason: "ok" };
}

/**
 * Maquina de estados de provenance a partir de los eventos de un target:
 *   - sin eventos -> manual (primaryDid null)
 *   - ultimo evento relevante de agent -> auto (primaryDid/agentDid = agente),
 *     aunque haya habido una revision humana antes (>=2 ediciones de agente
 *     tras una revision humana vuelven a auto)
 *   - ultimo evento human con action approve, o un edit/create humano
 *     inmediatamente posterior a evento(s) de agente -> revisada (expone
 *     agentDid del ultimo agente + reviewerDid del humano)
 *   - ultimo evento human sin agentes previos -> manual
 *   - ultimo actor org/community -> organizacion/comunidad (conserva
 *     reviewedBy si hubo aprobacion humana previa)
 */
export function deriveProvenanceState(events) {
  const sorted = sortEvents(events);
  const relevant = sorted.filter((e) => e && STATE_RELEVANT_ACTIONS.includes(e.action));
  if (relevant.length === 0) {
    return { status: "manual", primaryDid: null, agentDid: null, reviewerDid: null, reviewedBy: null };
  }
  const last = relevant[relevant.length - 1];
  const prior = relevant.slice(0, -1);
  const lastAgentPrior = [...prior].reverse().find((e) => e.actor_type === "agent") ?? null;
  const lastHumanApprovePrior =
    [...prior].reverse().find((e) => e.actor_type === "human" && e.action === "approve") ?? null;

  if (last.actor_type === "agent") {
    return {
      status: "auto",
      primaryDid: last.actor_did,
      agentDid: last.actor_did,
      reviewerDid: lastHumanApprovePrior?.actor_did ?? null,
      reviewedBy: lastHumanApprovePrior?.actor_did ?? null,
    };
  }
  if (last.actor_type === "org") {
    return {
      status: "organizacion",
      primaryDid: last.actor_did,
      agentDid: null,
      reviewerDid: lastHumanApprovePrior?.actor_did ?? null,
      reviewedBy: lastHumanApprovePrior?.actor_did ?? null,
    };
  }
  if (last.actor_type === "community") {
    return {
      status: "comunidad",
      primaryDid: last.actor_did,
      agentDid: null,
      reviewerDid: lastHumanApprovePrior?.actor_did ?? null,
      reviewedBy: lastHumanApprovePrior?.actor_did ?? null,
    };
  }
  // human
  if (last.action === "approve" || lastAgentPrior) {
    return {
      status: "revisada",
      primaryDid: last.actor_did,
      agentDid: lastAgentPrior?.actor_did ?? null,
      reviewerDid: last.actor_did,
      reviewedBy: last.actor_did,
    };
  }
  return { status: "manual", primaryDid: last.actor_did, agentDid: null, reviewerDid: null, reviewedBy: null };
}

/** Parsea "publication:mi-post" / "page:profile" -> { type, key } o null. */
export function parseProvenanceTarget(raw) {
  const m = /^([a-z]+):([A-Za-z0-9._~/-]{1,256})$/.exec(String(raw ?? "").trim());
  if (!m || !PROVENANCE_TARGET_TYPES.includes(m[1])) return null;
  return { type: m[1], key: m[2] };
}

/** did abreviado para UI: did:key:z6Mk…xY12 (el did completo va en title/tooltip). */
export function shortenDid(did) {
  const s = String(did ?? "");
  if (s.length <= 18) return s;
  return `${s.slice(0, 14)}…${s.slice(-6)}`;
}

/**
 * Etiqueta semantica del badge (provenance declarada por llave, nunca
 * "detector de IA"): Manual / Auto / Revisada / Organizacion / Comunidad.
 */
export function provenanceBadgeLabel(state, { agentName, lang } = {}) {
  const l = lang === "en" ? "en" : "es";
  const status = state?.status ?? "manual";
  const did = state?.primaryDid ? shortenDid(state.primaryDid) : "";
  switch (status) {
    case "auto": {
      const model = agentName ? ` · ${agentName}` : "";
      return l === "en" ? `Auto${model} · ${did}` : `Auto${model} · ${did}`;
    }
    case "revisada": {
      const reviewer = state?.reviewerDid ? shortenDid(state.reviewerDid) : "";
      const agent = state?.agentDid ? shortenDid(state.agentDid) : "";
      return l === "en"
        ? `Reviewed · human:${reviewer} · auto:${agent}`
        : `Revisada · humano:${reviewer} · auto:${agent}`;
    }
    case "organizacion":
      return l === "en" ? `Organization · ${did}` : `Organización · ${did}`;
    case "comunidad":
      return l === "en" ? `Community · ${did}` : `Comunidad · ${did}`;
    case "manual":
    default:
      return l === "en" ? `Manual · ${did}` : `Manual · ${did}`;
  }
}
