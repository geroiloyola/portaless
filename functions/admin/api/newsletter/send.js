// Admin/Editor Newsletter send API:
//   POST /admin/api/newsletter/send -> sends a live Publication to confirmed subscribers

import {
  buildPublicationNewsletterEmail,
  sendEmailViaProvider,
} from "../../../../src/lib/newsletter.ts";
import { isPublicationLive } from "../../../../src/lib/publications.ts";
import { canPublishOrSchedule, resolveUserId } from "../../../../src/lib/rbac.ts";
import {
  createNewsletterStore,
  createSignedUnsubscribeParam,
  getNewsletterProviderConfig,
} from "../../../_shared/newsletter-store.js";
import { createPublicationsStore } from "../../../_shared/publications-store.js";
import { readBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";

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
  const { request, data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canPublishOrSchedule(user.role)) {
    return json(
      { error: "forbidden", message: "Se requiere rol 'editor' o 'admin' para enviar boletines." },
      403,
    );
  }

  let body;
  try {
    const raw = await readBodyLimited(request, 8192);
    body = raw ? JSON.parse(raw) : {};
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) {
      return json({ error: "PAYLOAD_TOO_LARGE" }, 413);
    }
    return json({ error: "INVALID_JSON", message: "JSON inválido." }, 400);
  }

  const slug = typeof body.slug === "string" ? body.slug.trim() : "";
  const force = Boolean(body.force);
  if (!slug) {
    return json({ error: "INVALID_SLUG", message: "Debes indicar el slug de la publicación." }, 400);
  }

  const pubStore = await createPublicationsStore(env);
  if (!pubStore) {
    return json({ error: "NOT_CONFIGURED", message: "Almacenamiento de publicaciones no disponible." }, 501);
  }
  const pub = await pubStore.getBySlug(slug);
  if (!pub) {
    return json({ error: "NOT_FOUND", message: "Publicación no encontrada." }, 404);
  }

  if (pub.status !== "published" || !isPublicationLive(pub)) {
    return json(
      {
        error: "NOT_LIVE",
        message: "Solo se pueden enviar publicaciones en estado 'published' cuya fecha de publicación ya esté activa.",
      },
      409,
    );
  }

  let config;
  try {
    config = await getNewsletterProviderConfig(env);
  } catch (err) {
    return json({ error: "CONFIG_ERROR", message: err?.message || "Error de configuración." }, 500);
  }

  if (
    !config ||
    !config.provider ||
    !config.fromEmail ||
    (config.provider !== "webhook" && !config.apiKey)
  ) {
    return json(
      { error: "NOT_CONFIGURED", message: "El proveedor de newsletter no está configurado." },
      501,
    );
  }

  const store = createNewsletterStore(env);
  const existingDelivery = await store.getLatestDeliveryBySlug(slug);
  if (existingDelivery && !force) {
    return json(
      {
        error: "ALREADY_SENT",
        message: "Esta publicación ya fue enviada como boletín. Confirma el reenvío si deseas enviarla de nuevo.",
        delivery: existingDelivery,
      },
      409,
    );
  }

  const confirmed = await store.listConfirmedSubscribers();
  const reqUrl = new URL(request.url);
  const origin = (env.SITE_URL || reqUrl.origin).replace(/\/+$/, "");
  const siteTitle = env.SITE_TITLE || "Portaless";
  const fetchImpl = typeof env.__newsletterFetch === "function" ? env.__newsletterFetch : fetch;

  let sentCount = 0;
  let failedCount = 0;
  let lastSubject = `${pub.title || slug} — ${siteTitle}`;

  for (const sub of confirmed) {
    const signedParam = await createSignedUnsubscribeParam(sub.id, env);
    const unsubscribeUrl = `${origin}/api/newsletter/unsubscribe?u=${encodeURIComponent(signedParam)}`;
    const mail = buildPublicationNewsletterEmail({
      title: pub.title || slug,
      slug: pub.slug,
      description: pub.description || "",
      bodyMarkdown: pub.body || "",
      siteTitle,
      siteUrl: origin,
      unsubscribeUrl,
    });
    lastSubject = mail.subject;

    const result = await sendEmailViaProvider(
      config,
      {
        to: sub.email,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        headers: mail.headers,
      },
      fetchImpl,
    );
    if (result.ok) {
      sentCount += 1;
    } else {
      failedCount += 1;
    }
  }

  const actor = resolveUserId(user) || "admin";
  const delivery = await store.recordDelivery({
    slug: pub.slug,
    provider: config.provider,
    subject: lastSubject,
    recipientCount: confirmed.length,
    sentCount,
    failedCount,
    sentBy: actor,
  });

  return json({ ok: true, delivery }, 200);
}
