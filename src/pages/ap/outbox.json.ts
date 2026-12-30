// Static prerendered ActivityPub Outbox endpoint: GET /ap/outbox.json
// Uses publishedPosts() so draft/private/scheduled posts are excluded fail-closed.

import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { buildOutboxCollection } from "../../lib/activitypub";
import { joinSiteUrl, publishedPosts } from "../../lib/llms-txt";
import { publicBodyForAccess } from "../../lib/post-access";
import { getSiteUrl } from "../../lib/seo";

export const GET: APIRoute = async ({ site }) => {
  const siteUrl = getSiteUrl(site);
  const url = (path: string) => joinSiteUrl(siteUrl, import.meta.env.BASE_URL, path);

  const posts = publishedPosts(await getCollection("posts"));

  const outbox = buildOutboxCollection({
    outboxUrl: url("/ap/outbox.json"),
    actorUrl: url("/ap/actor.json"),
    siteUrl: url("/"),
    items: posts.map((post) => {
      const flairs = Array.isArray(post.data.flairs)
        ? post.data.flairs
        : Array.isArray(post.data.tags)
          ? post.data.tags
          : post.data.flair
            ? [post.data.flair]
            : [];
      return {
        slug: post.id,
        title: post.data.title,
        description: post.data.description,
        url: url(`/blog/${post.id}/`),
        // M-20A: el outbox ActivityPub es superficie publica — un post
        // protegido lleva solo teaser ?? description, nunca el cuerpo.
        bodyMarkdown: publicBodyForAccess(post.data.access, post.body ?? "", post.data.teaser, post.data.description),
        flairs,
        pubDate: post.data.pubDate,
        updatedAt: post.data.pubDate,
        repostOf: post.data.repostOf,
      };
    }),
  });

  return new Response(JSON.stringify(outbox, null, 2), {
    headers: {
      "Content-Type": "application/activity+json; charset=utf-8",
    },
  });
};
