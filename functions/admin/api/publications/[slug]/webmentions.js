// Admin/Editor outgoing Webmentions sender:
//   POST /admin/api/publications/[slug]/webmentions

import { isPublicationLive } from "../../../../../src/lib/publications.ts";
import { canPublishOrSchedule } from "../../../../../src/lib/rbac.ts";
import { sendOutgoingWebmentions } from "../../../../../src/lib/webmentions.ts";
import { createPublicationsStore } from "../../../../_shared/publications-store.js";
import { publicOriginFromEnv } from "../../../../_shared/public-origin.js";
import { withSecurityHeaders } from "../../../../_shared/security-headers.js";

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    }),
  );
}

export async function onRequestPost(context) {
  const { params, request, data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canPublishOrSchedule(user.role)) {
    return json(
      { error: "forbidden", message: "Se requiere rol 'editor' o 'admin' para enviar webmentions." },
      403,
    );
  }

  const slug = String(params?.slug || "").trim().toLowerCase();
  if (!slug) return json({ error: "INVALID_SLUG" }, 400);

  const pubStore = await createPublicationsStore(env);
  if (!pubStore) {
    return json({ error: "NOT_CONFIGURED", message: "Almacenamiento no configurado." }, 501);
  }

  try {
    const pub = await pubStore.getBySlug(slug);
    if (!pub) return json({ error: "NOT_FOUND", message: "Publicación no encontrada." }, 404);

    if (pub.status !== "published" || !isPublicationLive(pub)) {
      return json(
        {
          error: "NOT_LIVE",
          message: "Solo se pueden enviar Webmentions de publicaciones activas ('published' y fecha activa).",
        },
        409,
      );
    }

    const reqUrl = new URL(request.url);
    const siteOrigin = (publicOriginFromEnv(env, request) || reqUrl.origin).replace(/\/+$/, "");
    const sourceUrl = `${siteOrigin}/blog/${encodeURIComponent(pub.slug)}/`;
    const fetchImpl = typeof env.__webmentionFetch === "function" ? env.__webmentionFetch : fetch;

    const combinedLinks = [pub.repostOf?.url || "", pub.body || ""].filter(Boolean).join("\n\n");
    const summary = await sendOutgoingWebmentions({
      sourceUrl,
      markdownOrHtml: combinedLinks,
      siteOrigin,
      fetchImpl,
    });

    return json({ ok: true, sourceUrl, ...summary }, 200);
  } finally {
    pubStore.db?.close?.();
  }
}
