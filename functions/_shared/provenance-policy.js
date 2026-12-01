import { createSiteSettingsStore } from "./site-settings.js";
import { provenancePolicy } from "../../src/lib/provenance-policy-core.mjs";
export async function readProvenancePolicy(env) {
  const store = await createSiteSettingsStore(env);
  if (!store) return provenancePolicy();
  try {
    const settings = {};
    for (const key of ["provenance_enabled", "provenance_display_public"]) settings[key] = (await store.get(key))?.value;
    return provenancePolicy(settings);
  } finally { store.db?.close?.(); }
}
export async function readPublicationProvenance(env, slug) {
  const store = await createSiteSettingsStore(env);
  if (!store) return null;
  try { return JSON.parse((await store.get(`provenance:publication:${slug}`))?.value || "null"); }
  finally { store.db?.close?.(); }
}
export async function savePublicationProvenance(env, slug, provenance) {
  if (provenance === undefined) return;
  const store = await createSiteSettingsStore(env);
  if (!store) return;
  try { await store.set(`provenance:publication:${slug}`, JSON.stringify(provenance)); }
  finally { store.db?.close?.(); }
}
