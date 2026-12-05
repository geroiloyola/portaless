// Content API v1 (v0.11.0, Fase 1B):
//   GET /api/v1/content/:slug  -- un contenido publicado
//   PUT /api/v1/content/:slug  -- actualiza y dispara el webhook update
//
// Autorizacion: sesion de editor/admin, o API key con `content:read` /
// `content:write`. Un borrador solo es visible para una sesion con permiso de
// publicacion; por API key responde 404 igual que si no existiera.

import { createPublicationsStore } from "../../../_shared/publications-store.js";
import { requireContentActor } from "../../../_shared/api-auth.js";
import { readJsonBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";
import { dispatchWebhookEventInBackground } from "../../../_shared/webhooks.js";
import { toPublicContent, validateContentPayload } from "./index.js";

const MAX_BODY_BYTES = 64 * 1024;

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

function readSlug(context) {
  const raw = context?.params?.slug;
  if (typeof raw !== "string") return null;
  const slug = raw.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,119}$/.test(slug) ? slug : null;
}

export async function onRequestGet(context) {
  const auth = await requireContentActor(context, "content:read");
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const slug = readSlug(context);
  if (!slug) return json({ error: "invalid_slug" }, 400);

  const { env = {} } = context;
  const store = await createPublicationsStore(env);
  if (!store) return json({ error: "not_configured" }, 501);

  try {
    const pub = await store.getBySlug(slug);
    const includeDrafts = auth.actor?.type === "session";
    if (!pub || (!includeDrafts && pub.status !== "published")) {
      return json({ error: "not_found" }, 404);
    }
    return json(toPublicContent(pub, { includeDrafts }));
  } finally {
    store.db?.close?.();
  }
}

export async function onRequestPut(context) {
  const auth = await requireContentActor(context, "content:write");
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const slug = readSlug(context);
  if (!slug) return json({ error: "invalid_slug" }, 400);

  const { request, env = {} } = context;
  let body;
  try {
    body = await readJsonBodyLimited(request, MAX_BODY_BYTES, { requireObject: true });
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return json({ error: "request_too_large" }, 413);
    return json({ error: "invalid_json_body" }, 400);
  }

  const parsed = validateContentPayload(body, { requireSlug: false });
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  // El slug del path manda: un slug distinto en el cuerpo es un error.
  if (parsed.value.slug && parsed.value.slug !== slug) return json({ error: "slug_mismatch" }, 400);

  const store = await createPublicationsStore(env);
  if (!store) return json({ error: "not_configured" }, 501);

  try {
    const existing = await store.getBySlug(slug);
    if (!existing) return json({ error: "not_found" }, 404);

    const updated = await store.update(slug, {
      title: parsed.value.title,
      description: parsed.value.description,
      body: parsed.value.body,
      lang: parsed.value.lang,
      status: parsed.value.status,
      flairs: parsed.value.flairs,
      pubDate: parsed.value.pubDate,
      updatedAt: new Date().toISOString(),
      updatedBy: auth.actor?.type === "session" ? (auth.actor.username ?? null) : existing.updatedBy,
    });
    if (!updated) return json({ error: "not_found" }, 404);

    dispatchWebhookEventInBackground(context, env, "update", {
      slug: updated.slug,
      title: updated.title,
      status: updated.status,
      lang: updated.lang,
      updatedAt: updated.updatedAt,
    });

    return json(toPublicContent(updated, { includeDrafts: auth.actor?.type === "session" }));
  } finally {
    store.db?.close?.();
  }
}
