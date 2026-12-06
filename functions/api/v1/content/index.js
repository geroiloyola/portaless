// Content API v1 (v0.11.0, Fase 1B):
//   GET  /api/v1/content       -- lista contenido publicado (nunca borradores)
//   POST /api/v1/content       -- crea contenido y dispara el webhook publish
//
// Autorizacion: sesion de editor/admin del panel, o API key con el scope
// minimo `content:read` / `content:write`. Un borrador jamas se expone por API
// key: solo una sesion con permiso de publicacion puede pedirlo con
// `includeDrafts=1`.
//
// Paginacion acotada: `limit` 1..50 (cap duro) y `cursor` como offset numerico.
// El store ya limita a 200 filas, asi que la respuesta siempre esta acotada.

import { DUPLICATE_PUBLICATION_SLUG, createPublicationsStore } from "../../../_shared/publications-store.js";
import { requireContentActor } from "../../../_shared/api-auth.js";
import { readJsonBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";
import { dispatchWebhookEventInBackground } from "../../../_shared/webhooks.js";

export const CONTENT_API_MAX_LIMIT = 50;
export const CONTENT_API_DEFAULT_LIMIT = 20;
const MAX_BODY_BYTES = 64 * 1024;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,119}$/;
const LANGS = new Set(["es", "en"]);
const STATUSES = new Set(["published", "draft"]);

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    })
  );
}

/** Vista publica de una publicacion: nunca expone authorId. */
export function toPublicContent(pub, { includeDrafts = false } = {}) {
  if (!pub) return null;
  const view = {
    slug: pub.slug,
    title: pub.title,
    description: pub.description ?? "",
    body: pub.body ?? "",
    lang: pub.lang ?? "es",
    flairs: Array.isArray(pub.flairs) ? pub.flairs : [],
    pubDate: pub.pubDate,
    updatedAt: pub.updatedAt,
    status: pub.status,
  };
  if (includeDrafts) {
    view.publishAt = pub.publishAt ?? null;
    view.provenance = pub.provenance ?? "manual";
  }
  return view;
}

export function parseLimit(raw) {
  const parsed = Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return CONTENT_API_DEFAULT_LIMIT;
  return Math.min(CONTENT_API_MAX_LIMIT, parsed);
}

export function parseCursor(raw) {
  const parsed = Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(10_000, parsed);
}

/** Validacion fail-closed del payload de escritura. */
export function validateContentPayload(body, { requireSlug }) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "invalid_body" };
  }
  const slug = typeof body.slug === "string" ? body.slug.trim() : "";
  if (requireSlug && !SLUG_RE.test(slug)) return { ok: false, error: "invalid_slug" };
  if (!requireSlug && slug && !SLUG_RE.test(slug)) return { ok: false, error: "invalid_slug" };

  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title || title.length > 200) return { ok: false, error: "invalid_title" };

  if (body.description !== undefined && (typeof body.description !== "string" || body.description.length > 500)) {
    return { ok: false, error: "invalid_description" };
  }
  if (body.body !== undefined && typeof body.body !== "string") {
    return { ok: false, error: "invalid_body_text" };
  }
  if (body.lang !== undefined && !LANGS.has(body.lang)) return { ok: false, error: "invalid_lang" };
  if (body.status !== undefined && !STATUSES.has(body.status)) return { ok: false, error: "invalid_status" };
  if (body.flairs !== undefined) {
    if (!Array.isArray(body.flairs) || body.flairs.length > 20) return { ok: false, error: "invalid_flairs" };
    if (body.flairs.some((flair) => typeof flair !== "string" || flair.length > 60)) {
      return { ok: false, error: "invalid_flairs" };
    }
  }
  if (body.pubDate !== undefined && !Number.isFinite(Date.parse(body.pubDate))) {
    return { ok: false, error: "invalid_pub_date" };
  }

  return {
    ok: true,
    value: {
      slug,
      title,
      description: body.description ?? "",
      body: body.body ?? "",
      lang: body.lang ?? "es",
      status: body.status ?? "draft",
      flairs: body.flairs ?? [],
      pubDate: body.pubDate ?? new Date().toISOString(),
    },
  };
}

export async function onRequestGet(context) {
  const auth = await requireContentActor(context, "content:read");
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const { request, env = {} } = context;
  const url = new URL(request.url);
  const limit = parseLimit(url.searchParams.get("limit"));
  const offset = parseCursor(url.searchParams.get("cursor"));
  const lang = url.searchParams.get("lang");
  // Los borradores solo los ve una sesion con permiso de publicacion.
  const includeDrafts =
    url.searchParams.get("includeDrafts") === "1" && auth.actor?.type === "session";

  const store = await createPublicationsStore(env);
  if (!store) return json({ error: "not_configured" }, 501);

  try {
    const all = includeDrafts ? await store.listAll() : await store.listPublished();
    const filtered = lang ? all.filter((pub) => (pub.lang ?? "es") === lang) : all;
    const page = filtered.slice(offset, offset + limit);
    const nextOffset = offset + page.length;
    return json({
      items: page.map((pub) => toPublicContent(pub, { includeDrafts })),
      nextCursor: nextOffset < filtered.length ? String(nextOffset) : null,
      hasMore: nextOffset < filtered.length,
    });
  } finally {
    store.db?.close?.();
  }
}

export async function onRequestPost(context) {
  const auth = await requireContentActor(context, "content:write");
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const { request, env = {} } = context;
  let body;
  try {
    body = await readJsonBodyLimited(request, MAX_BODY_BYTES, { requireObject: true });
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return json({ error: "request_too_large" }, 413);
    return json({ error: "invalid_json_body" }, 400);
  }

  const parsed = validateContentPayload(body, { requireSlug: true });
  if (!parsed.ok) return json({ error: parsed.error }, 400);

  const store = await createPublicationsStore(env);
  if (!store) return json({ error: "not_configured" }, 501);

  const now = new Date().toISOString();
  try {
    const created = await store.create({
      ...parsed.value,
      authorId: auth.actor?.type === "session" ? (auth.actor.username ?? null) : null,
      updatedAt: now,
      updatedBy: auth.actor?.type === "session" ? (auth.actor.username ?? null) : null,
    });

    // El webhook no bloquea la respuesta del endpoint. v0.13.0: "publish" es un
    // evento de publicacion, asi que un alta en draft NO lo despacha (los
    // suscriptores recibirian como publicado algo que nadie puede ver).
    if (created.status === "published") {
      dispatchWebhookEventInBackground(context, env, "publish", {
        slug: created.slug,
        title: created.title,
        status: created.status,
        lang: created.lang,
        pubDate: created.pubDate,
      });
    }

    return json(toPublicContent(created), 201);
  } catch (error) {
    if (String(error?.message ?? "") === DUPLICATE_PUBLICATION_SLUG) {
      return json({ error: "duplicate_slug" }, 409);
    }
    throw error;
  } finally {
    store.db?.close?.();
  }
}
