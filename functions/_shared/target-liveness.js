// Liveness fail-closed de targets publicos (v21/v22): un target es visible
// solo si existe y esta publicado/visible AHORA. Drafts, privados y
// programados a futuro (publishAt) -> false (los endpoints devuelven 404).
// Compartido por /api/provenance, /api/certification y /api/votes.
import { createPublicationsStore } from "./publications-store.js";
import { isPublicationLive } from "./publications.js";

export async function isPublicationTargetLive(env, slug) {
  const store = await createPublicationsStore(env);
  if (!store) return false;
  try {
    const pub = await store.getBySlug(slug);
    if (!pub) return false;
    return isPublicationLive(pub);
  } finally {
    store.db?.close?.();
  }
}

export async function isPageTargetLive(env, slug) {
  const { openSqlite } = await import("@portaless/sqlite-driver");
  const { isPubliclyPublishable } = await import("@portaless/deploy-engine/draft-filter");
  try {
    if (env?.DB) {
      const { results } = await env.DB.prepare(
        "SELECT slug, layout_json FROM pages WHERE slug = ? LIMIT 1"
      ).bind(slug).all();
      const row = results?.[0];
      if (!row) return false;
      let layout = null;
      try { layout = JSON.parse(row.layout_json || "{}"); } catch { layout = {}; }
      if (!layout || typeof layout !== "object" || Array.isArray(layout)) return false;
      if (layout?.publishAt && (!Number.isFinite(Date.parse(layout.publishAt)) || Date.parse(layout.publishAt) > Date.now())) return false;
      return isPubliclyPublishable({
        ...layout,
        slug: row.slug,
        draft: Boolean(layout?.status === "draft" || layout?.draft),
        visibility: layout?.status === "private" || layout?.private ? "private" : layout.visibility,
      });
    }
    if (env?.PORTALESS_SQLITE_PATH) {
      const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
      try {
        const row = db.prepare("SELECT slug, layout_json FROM pages WHERE slug = ? LIMIT 1").get(slug);
        if (!row) return false;
        let layout = null;
        try { layout = JSON.parse(row.layout_json || "{}"); } catch { layout = {}; }
        if (!layout || typeof layout !== "object" || Array.isArray(layout)) return false;
        if (layout?.publishAt && (!Number.isFinite(Date.parse(layout.publishAt)) || Date.parse(layout.publishAt) > Date.now())) return false;
        return isPubliclyPublishable({
          ...layout,
          slug: row.slug,
          draft: Boolean(layout?.status === "draft" || layout?.draft),
          visibility: layout?.status === "private" || layout?.private ? "private" : layout.visibility,
        });
      } finally {
        db?.close?.();
      }
    }
    return false;
  } catch {
    return false;
  }
}

/** target <type:key> -> vivo ahora? (publication | page; otros -> false). */
export async function isProvenanceTargetLive(env, parsed) {
  if (!parsed) return false;
  if (parsed.type === "publication") return isPublicationTargetLive(env, parsed.key);
  if (parsed.type === "page") return isPageTargetLive(env, parsed.key);
  return false;
}
