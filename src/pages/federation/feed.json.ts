import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { isPubliclyPublishable } from "@portaless/deploy-engine/draft-filter";
import { FEDERATION_FEED_SCHEMA, sanitizePlainText } from "../../lib/content-federation";
import { isPublicationLive } from "../../lib/publications";

export const GET: APIRoute = async ({ site }) => {
  const now = new Date();
  const origin = (site ? site.toString() : "https://example.com").replace(/\/+$/, "");
  const posts = await getCollection("posts", ({ id, data }) =>
    isPubliclyPublishable({
      slug: id,
      draft: data.draft,
      visibility: data.private ? "private" : "public",
    }) && isPublicationLive({ status: "published", publishAt: data.pubDate?.toISOString?.() }, now),
  );

  const items = posts
    .sort((a, b) => b.data.pubDate.getTime() - a.data.pubDate.getTime())
    .slice(0, 50)
    .map((p) => ({
      slug: p.id,
      url: `${origin}/blog/${encodeURIComponent(p.id)}/`,
      title: sanitizePlainText(p.data.title || p.id, 200),
      description: sanitizePlainText(p.data.description || "", 400),
      flairs: Array.isArray((p.data as any).flairs)
        ? (p.data as any).flairs.slice(0, 8).map((f: unknown) => sanitizePlainText(f, 32)).filter(Boolean)
        : [],
      publishedAt: p.data.pubDate.toISOString(),
    }));

  return new Response(
    JSON.stringify({
      schema: FEDERATION_FEED_SCHEMA,
      issuerDid: "",
      origin,
      generatedAt: now.toISOString(),
      items,
      signature: null,
    }),
    {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
      },
    },
  );
};
