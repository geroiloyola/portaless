// Public read-only JSON endpoint: GET /publications.json
// Lists only `status = 'published'` publications from the node database.
// Returns 200 OK with { source: "node", publications: [] } when empty or unconfigured.

import { withSecurityHeaders } from "./_shared/security-headers.js";
import { createPublicationsStore } from "./_shared/publications-store.js";

export async function onRequestGet(context) {
  const { env } = context;
  let publications = [];

  const store = await createPublicationsStore(env);
  if (store) {
    try {
      const rows = await store.listPublished();
      publications = rows.map((p) => ({
        slug: p.slug,
        title: p.title,
        description: p.description,
        flairs: p.flairs,
        lang: p.lang,
        pubDate: p.pubDate,
        updatedAt: p.updatedAt,
        href: `/blog/${p.slug}/`,
      }));
    } catch {
      publications = [];
    } finally {
      store.db?.close?.();
    }
  }

  return withSecurityHeaders(
    new Response(JSON.stringify({ source: "node", publications }), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "public, max-age=60",
      },
    })
  );
}
