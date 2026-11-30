// Certificacion comunitaria (v22, Fase 4): eje ORTOGONAL a la provenance.
// Consume atestaciones de `community_attestations` (categoria de veracidad
// `content_accuracy`, val 1-5; escala visual /10 = val * 2), testigos de
// `witness_observations` y pesos F4 de `voter_reputation`.
//
// Reglas honestas (verify:claims):
//   - "Certificada" es un NIVEL DE REVISION COMUNITARIO VERIFICABLE, nunca
//     un oraculo de verdad: jamas se presenta como "100 % verdadero".
//   - Candado anti-Sybil: sin suficiente peso F4 (totalReputationWeight) no
//     hay badge "Certificada"; solo se expone el conteo crudo de emisores.
//   - Los agentes se muestran siempre como `agent`, nunca como humanos.
//
// Modulo PURO (solo reutiliza wilsonLowerBound de explore-ranking): sin I/O.

import { wilsonLowerBound } from "../../functions/_shared/explore-ranking.js";
import { DEFAULT_CERTIFICATION_THRESHOLDS } from "./trust-policy-core.mjs";

/** Categoria de community_attestations que puntua veracidad (val 1-5). */
export const CERTIFICATION_CATEGORY = "content_accuracy";
/** Escala visual: /10 = val * 2 (val 1-5 -> 2-10). */
export const SCORE_OUT_OF_10_FACTOR = 2;
/** val >= POSITIVE_VAL_THRESHOLD cuenta como senal positiva para Wilson. */
export const POSITIVE_VAL_THRESHOLD = 4;

function round4(value) {
  return Math.round(value * 10_000) / 10_000;
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

/** Variantes de `sub` en community_attestations para un target <type:key>. */
export function targetSubVariants(type, key) {
  const k = String(key ?? "").trim();
  if (!k) return [];
  if (type === "publication") return [`publication:${k}`, `/blog/${k}/`, k];
  if (type === "page") return [`page:${k}`, `/pages/${k}/`, `/${k}/`, k];
  return [`${type}:${k}`, k];
}

/**
 * Calcula la certificacion de un target. Entradas:
 *   - attestations: filas de community_attestations (iss, sub, category, val, iat)
 *   - weights: mapa did -> reputation_weight (F4) de voter_reputation
 *   - actors: mapa did -> { type, displayName } de actors
 *   - witnessCount: testigos distintos que re-verificaron el target
 *   - thresholds: umbrales (default DEFAULT_CERTIFICATION_THRESHOLDS)
 *
 * Devuelve { certified, scoreOutOf10, meanVal, wilsonScore, distinctIssuers,
 * witnessCount, totalReputationWeight, attestations }.
 * NUNCA incluye author_id: solo dids publicos de emisores.
 */
export function computeCertification({
  attestations = [],
  weights = {},
  actors = {},
  witnessCount = 0,
  thresholds = DEFAULT_CERTIFICATION_THRESHOLDS,
} = {}) {
  const t = { ...DEFAULT_CERTIFICATION_THRESHOLDS, ...(thresholds ?? {}) };
  // Dedup por emisor distinto (Set de iss): se toma la atestacion vigente
  // (mayor iat) por emisor.
  const byIssuer = new Map();
  for (const a of Array.isArray(attestations) ? attestations : []) {
    if (!a || typeof a !== "object") continue;
    if (a.category !== CERTIFICATION_CATEGORY) continue;
    const iss = typeof a.iss === "string" ? a.iss.trim() : "";
    if (!iss) continue;
    const val = Number(a.val);
    if (!Number.isFinite(val) || val < 1 || val > 5) continue;
    const iat = Number(a.iat ?? 0);
    const prev = byIssuer.get(iss);
    if (!prev || iat >= prev.iat) byIssuer.set(iss, { iss, val, iat });
  }

  const weightOf = (did) => {
    const w = weights instanceof Map ? weights.get(did) : weights?.[did];
    const n = Number(w);
    return Number.isFinite(n) ? n : 0;
  };

  const entries = [...byIssuer.values()].map((e) => {
    const weight = weightOf(e.iss);
    const actor = actors instanceof Map ? actors.get(e.iss) : actors?.[e.iss];
    return {
      iss: e.iss,
      val: e.val,
      scoreOutOf10: e.val * SCORE_OUT_OF_10_FACTOR,
      iat: e.iat,
      weight: round4(weight),
      actorType: actor?.type ?? "human",
      displayName: actor?.displayName ?? null,
    };
  });
  entries.sort((a, b) => b.weight - a.weight || a.iss.localeCompare(b.iss));

  const distinctIssuers = entries.length;
  const totalReputationWeight = round4(entries.reduce((acc, e) => acc + e.weight, 0));
  const weightedSumVal = round4(entries.reduce((acc, e) => acc + e.weight * e.val, 0));
  const meanVal = totalReputationWeight > 0 ? round4(weightedSumVal / totalReputationWeight) : 0;
  const scoreOutOf10 = round1(meanVal * SCORE_OUT_OF_10_FACTOR);
  // Wilson ponderado sobre la escala 1-5: cada atestacion aporta weight*val
  // "exitos" sobre weight*5 ensayos (p̂ = meanVal/5), asi el intervalo refleja
  // tanto la cantidad de emisores como su peso F4 y su nota.
  const weightedPositives = round4(entries.reduce((acc, e) => acc + e.weight * e.val, 0));
  const weightedTotal = round4(entries.reduce((acc, e) => acc + e.weight * 5, 0));
  const wilsonScore = wilsonLowerBound(weightedPositives, weightedTotal);

  const certified =
    distinctIssuers >= t.minDistinctIssuers &&
    meanVal >= t.minAverageVal &&
    wilsonScore >= t.minWilsonScore &&
    totalReputationWeight >= t.minReputationWeight;

  return {
    certified,
    scoreOutOf10,
    meanVal,
    wilsonScore,
    distinctIssuers,
    witnessCount: Math.max(0, Math.trunc(Number(witnessCount) || 0)),
    totalReputationWeight,
    attestations: entries,
  };
}

/** Forma publica resumida (para badges y APIs): nunca lleva author_id. */
export function certificationSummary(cert) {
  if (!cert) return null;
  return {
    certified: cert.certified === true,
    scoreOutOf10: cert.scoreOutOf10,
    meanVal: cert.meanVal,
    wilsonScore: cert.wilsonScore,
    distinctIssuers: cert.distinctIssuers,
    attestationCount: cert.distinctIssuers,
    witnessCount: cert.witnessCount,
    totalReputationWeight: cert.totalReputationWeight,
  };
}
