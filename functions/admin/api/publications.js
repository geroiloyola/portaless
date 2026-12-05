// Admin CRUD API for Publications:
//   GET  /admin/api/publications -> { publications } (admin or viewer)
//   POST /admin/api/publications -> { ok: true, publication } (admin only, 201 Created, 409 on duplicate slug)

import {
  canCreatePublicationDraft,
  canPublishOrSchedule,
  canReadAdmin,
  resolveUserId,
} from "../../../src/lib/rbac.ts";
import { withSecurityHeaders } from "../../_shared/security-headers.js";
import { dispatchWebhookEventInBackground } from "../../_shared/webhooks.js";
import { readBodyLimited, RequestBodyTooLargeError } from "../../_shared/read-body-limited.js";
import { validatePublicationInput } from "../../_shared/publications.js";
import { createPublicationsStore, DUPLICATE_PUBLICATION_SLUG } from "../../_shared/publications-store.js";
import { recordPublicationProvenance } from "../../_shared/provenance-hooks.js";
import { savePublicationProvenance, readPublicationProvenance } from "../../_shared/provenance-policy.js";
import { adminPublicationView } from "../../_shared/admin-publication-view.js";

const MAX_BODY_BYTES = 256 * 1024;

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    })
  );
}

export async function onRequestGet(context) {
  const { data, env } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canReadAdmin(user.role)) return json({ error: "forbidden" }, 403);

  const store = await createPublicationsStore(env);
  if (!store) return json({ error: "storage_not_configured" }, 503);

  try {
    const publications = await store.listAll();
    for (const publication of publications) publication.provenanceMetadata = await readPublicationProvenance(env, publication.slug);
    return json({ publications: publications.map((pub) => adminPublicationView(pub, user)) }, 200);
  } finally {
    store.db?.close?.();
  }
}

export async function onRequestPost(context) {
  const { request, data, env } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canCreatePublicationDraft(user.role)) {
    return json({ error: "forbidden", message: "Se requiere rol 'author', 'editor' o 'admin' para crear publicaciones." }, 403);
  }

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
          message: "El rol 'author' solo puede crear borradores; un 'editor' o 'admin' debe publicar o programar.",
        },
        403
      );
    }
    body = { ...body, status: "draft", publishAt: null };
  }

  const check = validatePublicationInput(body, { partial: false });
  if (!check.valid) {
    return json({ error: "validation_error", message: check.error }, 400);
  }

  const store = await createPublicationsStore(env);
  if (!store) return json({ error: "storage_not_configured" }, 503);

  try {
    const nowIso = new Date().toISOString();
    const authorId = resolveUserId(user);
    const publication = await store.create({
      ...check.value,
      authorId,
      updatedAt: nowIso,
      updatedBy: authorId,
    });
    await savePublicationProvenance(env, publication.slug, check.value.provenance);
    publication.provenanceMetadata = check.value.provenance ?? null;
    // v21: evento de provenance firmado por la llave del nodo (degrada en silencio).
    await recordPublicationProvenance(
      env,
      publication.slug,
      publication.status === "published" ? "publish" : "create",
      { metadata: check.value.provenance ?? {} }
    );
    // v0.11.0: alta editorial -> webhook publish/update (no bloqueante).
    dispatchWebhookEventInBackground(
      context,
      env,
      publication.status === "published" ? "publish" : "update",
      {
        slug: publication.slug,
        title: publication.title,
        status: publication.status,
        lang: publication.lang,
        updatedAt: publication.updatedAt,
      }
    );
    return json({ ok: true, publication: adminPublicationView(publication, user) }, 201);
  } catch (err) {
    if (err?.message === DUPLICATE_PUBLICATION_SLUG) {
      return json({ error: "slug_conflict", message: `Ya existe una publicación con slug '${check.value.slug}'.` }, 409);
    }
    throw err;
  } finally {
    store.db?.close?.();
  }
}
