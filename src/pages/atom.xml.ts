// GET /atom.xml -- Atom 1.0 (RFC 4287) feed with full sanitized HTML <content type="html">.
// Uses publishedPosts() so draft/private/scheduled posts are excluded fail-closed.

import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { getSiteUrl } from "../lib/seo";
import { buildAtomXml } from "../lib/feeds";
import { joinSiteUrl, publishedPosts } from "../lib/llms-txt";
import { publicBodyForAccess } from "../lib/post-access";
import { getSiteProfileConfig } from "../lib/site-profile.mjs";
import { SITE_LANG } from "../lib/site-lang";

export const GET: APIRoute = async ({ site }) => {
  const profile = getSiteProfileConfig(process.env);
  const siteUrl = getSiteUrl(site);
  const url = (path: string) => joinSiteUrl(siteUrl, import.meta.env.BASE_URL, path);

  const posts = publishedPosts(await getCollection("posts"));

  const body = buildAtomXml({
    siteTitle: process.env.PORTALESS_SITE_NAME || profile.defaultSiteName,
    siteDescription: process.env.PORTALESS_SITE_DESCRIPTION || profile.defaultSiteDescription,
    siteUrl: url("/"),
    feedUrl: url("/atom.xml"),
    lang: SITE_LANG,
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
        bodyMarkdown: publicBodyForAccess(post.data.access, post.body ?? "", post.data.teaser, post.data.description),
        flairs,
        pubDate: post.data.pubDate,
        repostOf: post.data.repostOf,
      };
    }),
  });

  return new Response(body, {
    headers: { "Content-Type": "application/atom+xml; charset=utf-8" },
  });
};
