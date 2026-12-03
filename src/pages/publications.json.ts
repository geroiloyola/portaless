import { getCollection } from "astro:content";
import { publishedPosts } from "../lib/llms-txt";
export async function GET() {
  const publications = publishedPosts(await getCollection("posts")).map(({ id, data }) => ({
    slug: id, title: data.title, description: data.description, href: `${import.meta.env.BASE_URL}blog/${id}/`,
    ...(data.provenance ? { provenance: data.provenance } : {}),
    ...(data.certification ? { certification: data.certification } : {}),
    ...(data.apwc ? { apwc: data.apwc } : {}),
  }));
  return new Response(JSON.stringify({ source: "static", publications }), { headers: { "content-type": "application/json" } });
}
