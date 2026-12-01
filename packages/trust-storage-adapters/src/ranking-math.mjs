// Matematica de ranking compartida (Node-L0): wilsonLowerBound vive aca para
// que tanto functions/ (L5, via re-export en _shared/explore-ranking.js) como
// certification-core (este paquete) y mcp-server (L4) la reutilicen sin
// duplicarla. Pura, sin imports.

export const WILSON_Z = 1.96;

export function round4(value) {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * Lower bound of Wilson score confidence interval for Bernoulli parameter.
 * Ensures an item with 1/1 positive signals ranks below 20/21 or 50/50.
 */
export function wilsonLowerBound(positives, total, z = WILSON_Z) {
  if (!Number.isFinite(positives) || !Number.isFinite(total) || total <= 0) return 0;
  const clampedPos = Math.max(0, Math.min(positives, total));
  const p = clampedPos / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = p + z2 / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
  const lower = (center - margin) / denom;
  return round4(Math.max(0, Math.min(1, lower)));
}
