// Motor anti-Sybil F4 (v22): peso de reputacion deterministico de cada did,
// acotado en [0.05, 1.0], calculado SOLO a partir de evidencia verificable:
//   - conducta del lector (reader_conduct_jti): penaliza abuso/spam,
//   - testigos distintos (witness_observations): saturacion asintotica,
//   - verificacion de identidad/grupo (actors: node_key, org, comunidad).
//
// Regla anti-Sybil clave: un did:key recien creado con 0 testigos y sin
// historial de conducta recibe peso <= NEW_DID_WEIGHT_CAP (0.15), de modo que
// 5 did:key desechables NO alcanzan el umbral minimo de reputacion para
// auto-certificar un contenido.
//
// Modulo PURO: sin imports, sin I/O, deterministico (mismos inputs -> mismo
// peso, redondeado a 4 decimales).

export const REPUTATION_WEIGHT_MIN = 0.05;
export const REPUTATION_WEIGHT_MAX = 1.0;
export const NEW_DID_WEIGHT_CAP = 0.15;
export const DEFAULT_REPUTATION_WEIGHT = 0.1;

/** Categorias de reader_conduct_jti que cuentan como abuso (spam/abuse). */
export const ABUSE_CONDUCT_CATS = Object.freeze(["spam", "abuse", "harassment", "scam", "deceptive"]);

/** Jti de abuso a partir de los cuales la conducta cae al piso (peso minimo). */
export const ABUSE_JTI_FLOOR_AT = 4;

function round4(value) {
  return Math.round(value * 10_000) / 10_000;
}

export function clampWeight(w) {
  if (!Number.isFinite(w)) return REPUTATION_WEIGHT_MIN;
  return round4(Math.min(REPUTATION_WEIGHT_MAX, Math.max(REPUTATION_WEIGHT_MIN, w)));
}

/**
 * conduct_score en [0, 1]. Sin historial de conducta no se acredita ni se
 * castiga: 0.5 (neutral). Cada jti de abuso resta 0.25; con >= ABUSE_JTI_FLOOR_AT
 * jti de abuso la conducta cae a 0.
 */
export function computeConductScore({ abuseJtiCount = 0, totalJtiCount = 0 } = {}) {
  const total = Math.max(0, Math.trunc(Number(totalJtiCount) || 0));
  const abuse = Math.max(0, Math.trunc(Number(abuseJtiCount) || 0));
  if (total === 0) return 0.5; // sin historial: neutral, no acreditado
  if (abuse >= ABUSE_JTI_FLOOR_AT) return 0;
  return round4(Math.max(0, 1 - 0.25 * abuse));
}

/** ¿Un cat de reader_conduct_jti cuenta como abuso? */
export function isAbuseConductCat(cat) {
  const c = String(cat ?? "").toLowerCase();
  return ABUSE_CONDUCT_CATS.some((a) => c.includes(a));
}

/** Saturacion asintotica del conteo de testigos distintos: 1 - e^(-n/3). */
export function witnessSaturation(witnessCount) {
  const n = Math.max(0, Math.trunc(Number(witnessCount) || 0));
  return round4(1 - Math.exp(-n / 3));
}

/**
 * Peso F4 de un did. Entradas:
 *   - actorType: 'human' | 'agent' | 'org' | 'community'
 *   - conductScore: de computeConductScore (0..1)
 *   - conductHistoryEmpty: true si el did no tiene ningun jti de conducta
 *   - witnessCount: testigos distintos que observaron al sujeto
 *   - verifiedGroup: 1 si org/comunidad verificada (actors.verification='verified')
 *   - hasNodeKey: 1 si el did es la llave del nodo (site_identity)
 */
export function computeReputationWeight({
  actorType = "human",
  conductScore = 0.5,
  conductHistoryEmpty = true,
  witnessCount = 0,
  verifiedGroup = 0,
  hasNodeKey = 0,
} = {}) {
  const conduct = Math.min(1, Math.max(0, Number(conductScore) || 0));
  const sat = witnessSaturation(witnessCount);
  const verified = verifiedGroup ? 1 : 0;
  const nodeKey = hasNodeKey ? 1 : 0;
  // Los agentes nunca pesan mas que un humano verificado: tope propio.
  const typeCap = actorType === "agent" ? 0.6 : REPUTATION_WEIGHT_MAX;
  let raw = 0.1 + 0.4 * conduct + 0.3 * sat + 0.15 * verified + 0.05 * nodeKey;
  // Regla anti-Sybil: did nuevo sin testigos, sin grupo verificado y sin
  // historial de conducta queda en el tope NEW_DID_WEIGHT_CAP.
  if (witnessCount <= 0 && !verified && !nodeKey && conductHistoryEmpty) {
    raw = Math.min(raw, NEW_DID_WEIGHT_CAP);
  }
  // Abuso severo: al piso.
  if (conduct <= 0 && !conductHistoryEmpty) raw = Math.min(raw, REPUTATION_WEIGHT_MIN);
  return clampWeight(Math.min(raw, typeCap));
}

/** Suma de pesos F4 de un conjunto de dids (para umbrales anti-Sybil). */
export function totalReputationWeight(weightsByDid, dids) {
  let total = 0;
  for (const did of Array.isArray(dids) ? dids : []) {
    const w = Number(weightsByDid?.[did] ?? weightsByDid?.get?.(did) ?? 0);
    if (Number.isFinite(w)) total += w;
  }
  return round4(total);
}
