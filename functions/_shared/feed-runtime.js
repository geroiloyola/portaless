// Shared D1/SQLite dynamic feed builder for /rss.xml and /atom.xml.
import { buildAtomXml, buildRssXml } from "../../src/lib/feeds.ts";
import { isPublicationLive } from "../../src/lib/publications.ts";
import { publicBodyForAccess } from "../../src/lib/post-access.ts";
import { SITE_LANG } from "../../src/lib/site-lang.ts";
import { publicOriginFromEnv } from "./public-origin.js";
import { createPublicationsStore } from "./publications-store.js";
import { withSecurityHeaders } from "./security-headers.js";

export async function serveDynamicFeed(context, format, now = new Date()) {
  const { env = {}, request, next } = context;
  const store = await createPublicationsStore(env);
  if (!store) {
    return typeof next === "function" ? next() : new Response("Not Found", { status: 404 });
  }

  let liveRows = [];
  try {
    const rows = await store.listPublished(now);
    liveRows = rows.filter((p) => isPublicationLive(p, now));
  } catch {
    return typeof next === "function" ? next() : new Response("Not Found", { status: 404 });
  } finally {
    store.db?.close?.();
  }

  if (liveRows.length === 0) {
    return typeof next === "function" ? next() : new Response("Not Found", { status: 404 });
  }

  const origin = (publicOriginFromEnv(env, request) || new URL(request.url).origin).replace(/\/+$/, "");
  const siteTitle = env?.PORTALESS_SITE_NAME || "Portaless";
  const siteDescription = env?.PORTALESS_SITE_DESCRIPTION || "";
  const isAtom = format === "atom";
  const feedUrl = `${origin}/${isAtom ? "atom.xml" : "rss.xml"}`;

  const items = liveRows.map((p) => ({
    slug: p.slug,
    title: p.title,
    description: p.description ?? "",
    url: `${origin}/blog/${encodeURIComponent(p.slug)}/`,
    // M-20A: si la fila declara access !== "public", el feed NUNCA lleva el
    // cuerpo — solo teaser ?? description (fail-closed; hoy las filas de la
    // tabla publications no tienen access, asi que se leen como publicas).
    bodyMarkdown: publicBodyForAccess(p.access, p.body ?? "", p.teaser, p.description),
    flairs: Array.isArray(p.flairs) ? p.flairs : [],
    pubDate: p.pubDate,
    updatedAt: p.updatedAt ?? p.pubDate,
    lang: p.lang ?? SITE_LANG,
  }));

  const xml = isAtom
    ? buildAtomXml({ siteTitle, siteDescription, siteUrl: origin, feedUrl, lang: SITE_LANG, items })
    : buildRssXml({ siteTitle, siteDescription, siteUrl: origin, feedUrl, lang: SITE_LANG, items });

  return withSecurityHeaders(
    new Response(xml, {
      status: 200,
      headers: {
        "content-type": isAtom ? "application/atom+xml; charset=utf-8" : "application/rss+xml; charset=utf-8",
        "cache-control": "public, max-age=300",
      },
    })
  );
}
