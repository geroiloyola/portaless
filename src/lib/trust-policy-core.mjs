// Trust policy: claves configurables en `site_settings` con defaults seguros
// en codigo (un sitio sin fila configurada se comporta como el default, nunca
// como "sin limite"). Modulo PURO: sin imports, sin I/O.
//
// Claves:
//   - "trust_certification_thresholds": JSON con umbrales de certificacion
//     comunitaria (Fase 4). Default DEFAULT_CERTIFICATION_THRESHOLDS.
//   - "trust_ledger_paywall": JSON con la politica pay-per-crawl del ledger
//     (Fase 5). Default DEFAULT_TRUST_PAYWALL (DESACTIVADO: no rompe nodos
//     ni sitios existentes).

export const TRUST_SETTING_KEYS = Object.freeze({
  certificationThresholds: "trust_certification_thresholds",
  ledgerPaywall: "trust_ledger_paywall",
});

/** Umbrales de certificacion comunitaria (nivel de revision, NO verdad). */
export const DEFAULT_CERTIFICATION_THRESHOLDS = Object.freeze({
  minDistinctIssuers: 4,
  minAverageVal: 4.5, // sobre 5 (se muestra como /10 = val * 2)
  minWilsonScore: 0.8,
  minReputationWeight: 2.0, // suma de pesos F4 de emisores distintos
});

/** Pay-per-crawl del ledger de confianza: apagado por defecto. */
export const DEFAULT_TRUST_PAYWALL = Object.freeze({
  enabled: false,
  priceSats: 0,
  scheme: "portaless-pay-per-crawl/v1",
});

function safeParseJson(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function clampThresholds(raw) {
  const d = DEFAULT_CERTIFICATION_THRESHOLDS;
  const num = (v, fallback, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
  };
  return {
    minDistinctIssuers: Math.max(1, Math.trunc(num(raw?.minDistinctIssuers, d.minDistinctIssuers, 1, 1000))),
    minAverageVal: num(raw?.minAverageVal, d.minAverageVal, 1, 5),
    minWilsonScore: num(raw?.minWilsonScore, d.minWilsonScore, 0, 1),
    minReputationWeight: num(raw?.minReputationWeight, d.minReputationWeight, 0, 1e9),
  };
}

function clampPaywall(raw) {
  const d = DEFAULT_TRUST_PAYWALL;
  const enabled = raw?.enabled === true;
  const priceSats = Number.isFinite(Number(raw?.priceSats)) ? Math.max(0, Math.trunc(Number(raw?.priceSats))) : d.priceSats;
  const scheme = typeof raw?.scheme === "string" && raw.scheme.trim() ? raw.scheme.trim().slice(0, 120) : d.scheme;
  return { enabled, priceSats, scheme };
}

/**
 * Convierte filas de site_settings ({ key, value }[]) en la politica
 * efectiva. Valores invalidos o ausentes caen en el default (fail-safe).
 */
export function parseTrustSettings(rows) {
  const map = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row && typeof row.key === "string") map.set(row.key, row.value);
  }
  return {
    certificationThresholds: clampThresholds(safeParseJson(map.get(TRUST_SETTING_KEYS.certificationThresholds))),
    paywall: clampPaywall(safeParseJson(map.get(TRUST_SETTING_KEYS.ledgerPaywall))),
  };
}
