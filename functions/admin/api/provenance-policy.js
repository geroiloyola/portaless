import { createSiteSettingsStore } from "../../_shared/site-settings.js";
import { readProvenancePolicy } from "../../_shared/provenance-policy.js";
import { readBodyLimited } from "../../_shared/read-body-limited.js";
import { withSecurityHeaders } from "../../_shared/security-headers.js";
const json = (body, status = 200) => withSecurityHeaders(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } }));
export async function onRequestGet({ env, data }) {
  if (!data?.user) return json({ error: "unauthenticated" }, 401);
  if (data.user.role !== "admin") return json({ error: "forbidden" }, 403);
  return json({ provenancePolicy: await readProvenancePolicy(env) });
}
export async function onRequestPut({ env, data, request }) {
  if (!data?.user) return json({ error: "unauthenticated" }, 401);
  if (data.user.role !== "admin") return json({ error: "forbidden" }, 403);
  let body;
  try { body = JSON.parse(await readBodyLimited(request, 2048)); } catch { return json({ error: "invalid_body" }, 400); }
  if (typeof body?.enabled !== "boolean" || typeof body?.displayPublic !== "boolean") return json({ error: "invalid_policy" }, 400);
  const store = await createSiteSettingsStore(env);
  if (!store) return json({ error: "storage_not_configured" }, 503);
  try {
    await store.set("provenance_enabled", String(body.enabled));
    await store.set("provenance_display_public", String(body.displayPublic));
    return json({ provenancePolicy: { enabled: body.enabled, displayPublic: body.displayPublic } });
  } finally { store.db?.close?.(); }
}
