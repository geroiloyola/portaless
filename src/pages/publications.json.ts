import { getCollection } from "astro:content";
import { publishedPosts } from "../lib/llms-txt";
import { isProtectedAccess, normalizePostAccess } from "../lib/post-access";
export async function GET() {
  const publications = publishedPosts(await getCollection("posts")).map(({ id, data }) => ({
    slug: id, title: data.title, description: data.description, href: `${import.meta.env.BASE_URL}blog/${id}/`,
    // M-20A: metadatos de acceso siempre visibles; en posts protegidos solo
    // teaser/offerSlug (0 caracteres del cuerpo — que aqui nunca se emitia).
    access: normalizePostAccess(data.access),
    ...(isProtectedAccess(data.access) && data.offerSlug ? { offerSlug: data.offerSlug } : {}),
    ...(isProtectedAccess(data.access) && data.teaser ? { teaser: data.teaser } : {}),
    ...(data.provenance ? { provenance: data.provenance } : {}),
    ...(data.certification ? { certification: data.certification } : {}),
    ...(data.apwc ? { apwc: data.apwc } : {}),
  }));
  return new Response(JSON.stringify({ source: "static", publications }), { headers: { "content-type": "application/json" } });
}
