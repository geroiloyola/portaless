import { createSiteSettingsStore } from "./site-settings.js";
import { provenancePolicy } from "../../src/lib/provenance-policy-core.mjs";
import { openSqlite } from "@portaless/sqlite-driver";
async function readSetting(env, key) {
  let db;
  try {
    if (env?.DB) return (await env.DB.prepare("SELECT value FROM site_settings WHERE key = ?").bind(key).all()).results?.[0]?.value ?? null;
    if (!env?.PORTALESS_SQLITE_PATH) return null;
    db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return db.prepare("SELECT value FROM site_settings WHERE key = ?").get(key)?.value ?? null;
  } catch (error) {
    if (/no such table.*site_settings/i.test(String(error?.message))) return null;
    throw error;
  } finally { db?.close?.(); }
}
export async function readProvenancePolicy(env) {
  const settings = {};
  for (const key of ["provenance_enabled", "provenance_display_public"]) settings[key] = await readSetting(env, key);
  return provenancePolicy(settings);
}
export async function readPublicationProvenance(env, slug) {
  return JSON.parse(await readSetting(env, `provenance:publication:${slug}`) || "null");
}
export async function savePublicationProvenance(env, slug, provenance) {
  if (provenance === undefined) return;
  const store = await createSiteSettingsStore(env);
  if (!store) return;
  try { await store.set(`provenance:publication:${slug}`, JSON.stringify(provenance)); }
  finally { store.db?.close?.(); }
}
