import type { APIRoute } from "astro";
import { loadSiteSkinConfig, resolveStaticSiteSkinCss } from "../../lib/site-skin-config";

export const GET: APIRoute = async () => {
  const config = loadSiteSkinConfig();
  const css = await resolveStaticSiteSkinCss(config);
  return new Response(css, {
    headers: { "Content-Type": "text/css; charset=utf-8" },
  });
};
