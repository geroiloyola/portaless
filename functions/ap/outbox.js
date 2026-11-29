// Dynamic ActivityPub Outbox endpoint: GET /ap/outbox
// Emits OrderedCollection of Create -> Article for live Publications only
// (fail-closed: excludes drafts, scheduled posts, and never exposes author_id).

import { buildOutboxCollection } from "../../src/lib/activitypub.ts";
import { isPublicationLive } from "../../src/lib/publications.ts";
import { createPublicationsStore } from "../_shared/publications-store.js";
import { publicOriginFromEnv } from "../_shared/public-origin.js";
import { withSecurityHeaders } from "../_shared/security-headers.js";

export async function onRequestGet(context) {
  const { request, env = {}, next } = context;
  const reqUrl = new URL(request.url);
  const origin = (publicOriginFromEnv(env) || reqUrl.origin).replace(/\/+$/, "");

  const store = await createPublicationsStore(env);
  if (!store) {
    return typeof next === "function" ? next() : new Response("Not Found", { status: 404 });
  }

  const now = new Date();
  let liveRows = [];
  try {
    const rows = await store.listPublished(now);
    liveRows = rows.filter((p) => p && isPublicationLive(p, now));
  } catch {
    return typeof next === "function" ? next() : new Response("Not Found", { status: 404 });
  } finally {
    store.db?.close?.();
  }

  const items = liveRows.map((p) => ({
    slug: p.slug,
    title: p.title,
    description: p.description ?? "",
    url: `${origin}/blog/${encodeURIComponent(p.slug)}/`,
    bodyMarkdown: p.body ?? "",
    flairs: Array.isArray(p.flairs) ? p.flairs : [],
    pubDate: p.pubDate,
    updatedAt: p.updatedAt ?? p.pubDate,
    repostOf: p.repostOf ?? null,
  }));

  const outbox = buildOutboxCollection({
    outboxUrl: `${origin}/ap/outbox`,
    actorUrl: `${origin}/ap/actor`,
    siteUrl: origin,
    items,
  });

  return withSecurityHeaders(
    new Response(JSON.stringify(outbox), {
      status: 200,
      headers: {
        "content-type": "application/activity+json; charset=utf-8",
        "cache-control": "public, max-age=300",
        "access-control-allow-origin": "*",
      },
    })
  );
}
