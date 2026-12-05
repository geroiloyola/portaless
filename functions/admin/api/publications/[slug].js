// Admin item CRUD API for Publications:
//   GET    /admin/api/publications/:slug
//   PUT    /admin/api/publications/:slug
//   DELETE /admin/api/publications/:slug

import {
  canDeletePublication,
  canEditPublication,
  canPublishOrSchedule,
  canReadAdmin,
  resolveUserId,
} from "../../../../src/lib/rbac.ts";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";
import { readBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import { PUBLICATION_SLUG_RE, validatePublicationInput } from "../../../_shared/publications.js";
import { createPublicationsStore } from "../../../_shared/publications-store.js";
import { recordPublicationProvenance } from "../../../_shared/provenance-hooks.js";
import { readPublicationProvenance, savePublicationProvenance } from "../../../_shared/provenance-policy.js";
import { adminPublicationView } from "../../../_shared/admin-publication-view.js";
import { dispatchWebhookEventInBackground } from "../../../_shared/webhooks.js";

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
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canReadAdmin(user.role)) return json({ error: "forbidden" }, 403);

  const slug = parseSlug(params);
  if (!slug) return json({ error: "invalid_slug" }, 400);

  const store = await createPublicationsStore(env);
  if (!store) return json({ error: "storage_not_configured" }, 503);

  try {
    const publication = await store.getBySlug(slug);
    if (!publication) return json({ error: "not_found" }, 404);
    publication.provenanceMetadata = await readPublicationProvenance(env, slug);
    return json({ publication: adminPublicationView(publication, user) }, 200);
  } finally {
    store.db?.close?.();
  }
}

export async function onRequestPut(context) {
  const { request, data, env, params } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canReadAdmin(user.role) || user.role === "viewer") {
    return json({ error: "forbidden", message: "No tienes permisos para editar publicaciones." }, 403);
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

  if (!canPublishOrSchedule(user.role)) {
    const wantsPublish = body?.status === "published";
    const wantsSchedule =
      body?.publishAt !== undefined && body?.publishAt !== null && String(body.publishAt).trim() !== "";
    if (wantsPublish || wantsSchedule) {
      return json(
        {
          error: "forbidden_role_publish",
          message: "El rol 'author' no puede publicar ni programar publicaciones.",
        },
        403
      );
    }
  }

  const check = validatePublicationInput(body, { partial: true, fixedSlug: slug });
  if (!check.valid) {
    return json({ error: "validation_error", message: check.error }, 400);
  }

  const store = await createPublicationsStore(env);
  if (!store) return json({ error: "storage_not_configured" }, 503);

  try {
    const existing = await store.getBySlug(slug);
    if (!existing) {
      if (!canPublishOrSchedule(user.role)) return json({ error: "forbidden" }, 403);
      return json({ error: "not_found" }, 404);
    }
    const userId = resolveUserId(user);
    if (!canEditPublication(user.role, userId, existing)) {
      return json(
        { error: "forbidden", message: "Solo puedes editar tus propios borradores." },
        403
      );
    }
    const publication = await store.update(slug, {
      ...check.value,
      updatedAt: new Date().toISOString(),
      updatedBy: userId,
    });
    if (!publication) return json({ error: "not_found" }, 404);
    // v21: evento de provenance firmado por la llave del nodo.
    await savePublicationProvenance(env, slug, check.value.provenance);
    publication.provenanceMetadata = await readPublicationProvenance(env, slug);
    await recordPublicationProvenance(
      env,
      slug,
      publication.status === "published" && existing.status !== "published" ? "publish" : "edit",
      { metadata: publication.provenanceMetadata ?? {} }
    );
    // v0.11.0: edicion editorial -> webhook publish (si pasa a publicado) o
    // update. No bloquea la respuesta del panel.
    dispatchWebhookEventInBackground(
      context,
      env,
      publication.status === "published" && existing.status !== "published" ? "publish" : "update",
      {
        slug: publication.slug,
        title: publication.title,
        status: publication.status,
        lang: publication.lang,
        updatedAt: publication.updatedAt,
      }
    );
    return json({ ok: true, publication: adminPublicationView(publication, user) }, 200);
  } finally {
    store.db?.close?.();
  }
}

export async function onRequestDelete(context) {
  const { data, env, params } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canReadAdmin(user.role) || user.role === "viewer") {
    return json({ error: "forbidden", message: "No tienes permisos para eliminar publicaciones." }, 403);
  }

  const slug = parseSlug(params);
  if (!slug) return json({ error: "invalid_slug" }, 400);

  const store = await createPublicationsStore(env);
  if (!store) return json({ error: "storage_not_configured" }, 503);

  try {
    const existing = await store.getBySlug(slug);
    if (!existing) {
      if (!canPublishOrSchedule(user.role)) return json({ error: "forbidden" }, 403);
      return json({ ok: true, removed: false }, 200);
    }
    const userId = resolveUserId(user);
    if (!canDeletePublication(user.role, userId, existing)) {
      return json(
        { error: "forbidden", message: "Solo puedes eliminar tus propios borradores." },
        403
      );
    }
    const removed = await store.remove(slug);
    return json({ ok: true, removed }, 200);
  } finally {
    store.db?.close?.();
  }
}
