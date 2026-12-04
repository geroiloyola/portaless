import type { APIRoute } from "astro";
import siteSkinJson from "../../config/site-skin.json";
import { normalizeSiteSkinConfig, resolveStaticSiteSkinCss } from "../../lib/site-skin-config";

export const GET: APIRoute = async () => {
  const config = normalizeSiteSkinConfig(siteSkinJson);
  const css = await resolveStaticSiteSkinCss(config);
  return new Response(css, {
    headers: { "Content-Type": "text/css; charset=utf-8" },
  });
};
