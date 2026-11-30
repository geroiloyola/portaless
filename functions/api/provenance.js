// Public read-only provenance API (v21): GET /api/provenance?target=<type:key>
//   ej. /api/provenance?target=publication:mi-post
//
// Fail-closed absoluto:
//   - target desconocido, draft, privado o programado a futuro -> 404.
//   - author_id interno NUNCA se expone aqui.
//   - sin DB (sitio estatico puro) -> 404 (degradacion silenciosa).
// Cada evento incluye event_id/prev_hash/event_hash/signature/actor_did/
// actor_type/action/created_at para verificacion 100 % offline del cliente.

import { withSecurityHeaders } from "../_shared/security-headers.js";
import { createPublicationsStore } from "../_shared/publications-store.js";
import { createProvenanceStore } from "../_shared/provenance-store.js";
import { isPublicationLive } from "../_shared/publications.js";
import { parseProvenanceTarget, verifyProvenanceChain } from "../../src/lib/provenance-core.mjs";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function json(body, status = 200, extraHeaders = {}) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "public, max-age=60",
        ...extraHeaders,
      },
    })
  );
}

function notFound() {
  return withSecurityHeaders(
    new Response(JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    })
  );
}

async function isPublicationTargetLive(env, slug) {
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

async function isPageTargetLive(env, slug) {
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
      return isPubliclyPublishable({
        slug: row.slug,
        draft: Boolean(layout?.status === "draft" || layout?.draft),
        visibility: layout?.status === "private" || layout?.private ? "private" : "public",
      });
    }
    if (env?.PORTALESS_SQLITE_PATH) {
      const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
      try {
        const row = db.prepare("SELECT slug, layout_json FROM pages WHERE slug = ? LIMIT 1").get(slug);
        if (!row) return false;
        let layout = null;
        try { layout = JSON.parse(row.layout_json || "{}"); } catch { layout = {}; }
        return isPubliclyPublishable({
          slug: row.slug,
          draft: Boolean(layout?.status === "draft" || layout?.draft),
          visibility: layout?.status === "private" || layout?.private ? "private" : "public",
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

export async function onRequestGet(context) {
  const { env = {}, request } = context;
  const url = new URL(request.url);
  const targetParam = url.searchParams.get("target") ?? "";
  const parsed = parseProvenanceTarget(targetParam);
  if (!parsed) {
    return json({ error: "invalid_target", message: "target debe ser <type:key>, ej. publication:mi-post" }, 400, { "cache-control": "no-store" });
  }

  const limitParam = Number(url.searchParams.get("limit") ?? DEFAULT_LIMIT);
  const offsetParam = Number(url.searchParams.get("offset") ?? 0);
  const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), MAX_LIMIT) : DEFAULT_LIMIT;
  const offset = Number.isFinite(offsetParam) ? Math.max(Math.trunc(offsetParam), 0) : 0;

  // Fail-closed: el target debe existir y ser publico/visible AHORA.
  let live = false;
  if (parsed.type === "publication") {
    live = await isPublicationTargetLive(env, parsed.key);
  } else if (parsed.type === "page") {
    live = await isPageTargetLive(env, parsed.key);
  } else {
    live = false;
  }
  if (!live) return notFound();

  const store = await createProvenanceStore(env);
  if (!store) return notFound();

  try {
    const total = await store.countEvents(parsed.type, parsed.key);
    const events = await store.listEvents(parsed.type, parsed.key, { limit, offset });
    const actors = await store.listActorsForEvents(events);
    const chain = await verifyProvenanceChain(events);
    // chainValid se calcula sobre la cadena COMPLETA, no solo la pagina.
    const allEvents = total <= MAX_LIMIT ? await store.listEvents(parsed.type, parsed.key, { limit: MAX_LIMIT, offset: 0 }) : events;
    const fullChain = total <= MAX_LIMIT ? chain : await verifyProvenanceChain(allEvents);

    const head = events.length > 0 ? events[events.length - 1].event_hash : null;

    return json({
      target: { type: parsed.type, key: parsed.key },
      head,
      total,
      chainValid: fullChain.valid,
      ...(fullChain.valid ? {} : { chainError: { reason: fullChain.reason, brokenAtIndex: fullChain.brokenAtIndex } }),
      actors: actors.map((a) => ({
        did: a.did,
        type: a.type,
        displayName: a.displayName,
        verification: a.verification,
      })),
      events: events.map((e) => ({
        event_id: e.event_id,
        prev_hash: e.prev_hash,
        event_hash: e.event_hash,
        signature: e.signature,
        actor_did: e.actor_did,
        actor_type: e.actor_type,
        action: e.action,
        created_at: e.created_at,
        ...(e.metadata ? { metadata: e.metadata } : {}),
      })),
      pagination: { limit, offset, total },
    });
  } finally {
    store.db?.close?.();
  }
}
