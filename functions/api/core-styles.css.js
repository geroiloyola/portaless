import { coreStyles } from "../pages/[slug].js";
export async function onRequestGet() {
  return new Response(await coreStyles(), { headers: { "content-type": "text/css; charset=utf-8", "cache-control": "public, max-age=300" } });
}
