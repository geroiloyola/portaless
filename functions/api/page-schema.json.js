import { createPageStore } from "@portaless/visual-elements/store-factory";
import { isProvenanceTargetLive } from "../_shared/target-liveness.js";
import { publicOriginFromEnv } from "../_shared/public-origin.js";
import { withSecurityHeaders } from "../_shared/security-headers.js";
export async function onRequestGet({ env = {}, request }) {
  const slug = new URL(request.url).searchParams.get("slug") || "";
  if (!slug || slug.includes("/") || slug.includes("..") || !(await isProvenanceTargetLive(env, { type: "page", key: slug }))) {
    return withSecurityHeaders(new Response("Not Found", { status: 404, headers: { "cache-control": "no-store" } }));
  }
  const store = await createPageStore(env);
  try {
    const layout = await store.load(slug);
    const origin = publicOriginFromEnv(env, request) || new URL(request.url).origin;
    return withSecurityHeaders(new Response(JSON.stringify({ "@context": "https://schema.org", "@type": "WebPage", name: layout.title || slug, description: layout.description || "", url: `${origin}/pages/${encodeURIComponent(slug)}` }), { headers: { "content-type": "application/ld+json", "cache-control": "no-store" } }));
  } finally { store.close?.(); }
}
