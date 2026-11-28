// Prerendered static search index (/search-index.json) for 100% CSP A-07-safe
// client search on GitHub Pages, Cloudflare Pages, and self-hosted nodes.
// Excludes draft/private pages and draft posts.

import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { loadContentPages } from "../lib/content-pages";
import { buildSearchIndexItems } from "../lib/search-index";
import { getSiteProfileConfig } from "../lib/site-profile.mjs";

export const prerender = true;

export const GET: APIRoute = async () => {
  const profile = getSiteProfileConfig(process.env);
  const pages = loadContentPages(profile.id);
  const posts = await getCollection("posts");
  const basePath = import.meta.env.BASE_URL ?? "/";
  const entries = buildSearchIndexItems({ pages, posts, basePath });

  return new Response(JSON.stringify({ version: 1, entries }), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
};
