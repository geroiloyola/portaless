// Runtime de certificacion (v22): cablea los stores (D1/SQLite) + settings +
// el motor puro (src/lib/certification-core.mjs). Degrada en silencio (null)
// en sitios estaticos puros sin DB.
import { createCertificationStore } from "./certification-store.js";
import { createVoterReputationStore } from "./voter-reputation-store.js";
import { createSiteSettingsStore } from "./site-settings.js";
import { parseTrustSettings, TRUST_SETTING_KEYS } from "../../src/lib/trust-policy-core.mjs";
import { computeCertification, certificationSummary } from "../../src/lib/certification-core.mjs";

/**
 * Calcula la certificacion completa de un target. Devuelve null si no hay DB.
 */
export async function computeCertificationForTarget(env, type, key) {
  const certStore = await createCertificationStore(env);
  if (!certStore) return null;
  try {
    const [attestations, repStore, settingsStore] = await Promise.all([
      certStore.listAttestationsForTarget(type, key),
      createVoterReputationStore(env),
      createSiteSettingsStore(env),
    ]);
    const issuers = [...new Set(attestations.map((a) => a?.iss).filter(Boolean))];
    const [weights, actors, witnessCount, settingsRows] = await Promise.all([
      repStore ? repStore.weightsForDids(issuers) : {},
      certStore.actorsMapForDids(issuers),
      certStore.witnessCountForTarget(type, key),
      settingsStore ? settingsStore.list() : [],
    ]);
    const { certificationThresholds } = parseTrustSettings(settingsRows);
    return computeCertification({ attestations, weights, actors, witnessCount, thresholds: certificationThresholds });
  } finally {
    certStore.db?.close?.();
  }
}

/** Resumen publico embebible (sin detalle de atestaciones). */
export async function computeCertificationSummaryForTarget(env, type, key) {
  const cert = await computeCertificationForTarget(env, type, key);
  return cert ? certificationSummary(cert) : null;
}

export { TRUST_SETTING_KEYS };
