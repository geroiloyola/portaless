// Admin item CRUD API for Publications:
//   GET    /admin/api/publications/:slug
//   PUT    /admin/api/publications/:slug
//   DELETE /admin/api/publications/:slug

import { withSecurityHeaders } from "../../../_shared/security-headers.js";
import { readBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import { PUBLICATION_SLUG_RE, validatePublicationInput } from "../../../_shared/publications.js";
import { createPublicationsStore } from "../../../_shared/publications-store.js";

const MAX_BODY_BYTES = 256 * 1024;

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    })
  );
}

function parseSlug(params) {
  const slug = typeof params?.slug === "string" ? params.slug.trim().toLowerCase() : "";
  if (!slug || !PUBLICATION_SLUG_RE.test(slug)) return null;
  return slug;
}

export async function onRequestGet(context) {
  const { data, env, params } = context;
  if (!data?.user) return json({ error: "unauthenticated" }, 401);

  const slug = parseSlug(params);
  if (!slug) return json({ error: "invalid_slug" }, 400);

  const store = await createPublicationsStore(env);
  if (!store) return json({ error: "storage_not_configured" }, 503);

  try {
    const publication = await store.getBySlug(slug);
    if (!publication) return json({ error: "not_found" }, 404);
    return json({ publication }, 200);
  } finally {
    store.db?.close?.();
  }
}

export async function onRequestPut(context) {
  const { request, data, env, params } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (user.role !== "admin") {
    return json({ error: "forbidden", message: "Se requiere rol 'admin' para editar publicaciones." }, 403);
  }

  const slug = parseSlug(params);
  if (!slug) return json({ error: "invalid_slug" }, 400);

  let body;
  try {
    body = JSON.parse(await readBodyLimited(request, MAX_BODY_BYTES));
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) {
      return json({ error: "request_too_large" }, 413);
    }
    return json({ error: "invalid_json_body" }, 400);
  }

  const check = validatePublicationInput(body, { partial: true, fixedSlug: slug });
  if (!check.valid) {
    return json({ error: "validation_error", message: check.error }, 400);
  }

  const store = await createPublicationsStore(env);
  if (!store) return json({ error: "storage_not_configured" }, 503);

  try {
    const publication = await store.update(slug, {
      ...check.value,
      updatedAt: new Date().toISOString(),
      updatedBy: user.username ?? user.email ?? null,
    });
    if (!publication) return json({ error: "not_found" }, 404);
    return json({ ok: true, publication }, 200);
  } finally {
    store.db?.close?.();
  }
}

export async function onRequestDelete(context) {
  const { data, env, params } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (user.role !== "admin") {
    return json({ error: "forbidden", message: "Se requiere rol 'admin' para eliminar publicaciones." }, 403);
  }

  const slug = parseSlug(params);
  if (!slug) return json({ error: "invalid_slug" }, 400);

  const store = await createPublicationsStore(env);
  if (!store) return json({ error: "storage_not_configured" }, 503);

  try {
    const removed = await store.remove(slug);
    return json({ ok: true, removed }, 200);
  } finally {
    store.db?.close?.();
  }
}
