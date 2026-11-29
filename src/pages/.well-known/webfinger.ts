// Static prerendered WebFinger fallback: GET /.well-known/webfinger
// Used on static hosts (e.g. GitHub Pages) without Functions.

import type { APIRoute } from "astro";
import { buildWebFinger, resolveActorHandle } from "../../lib/activitypub";
import { DEFAULT_HEADER_CONFIG, normalizeHeaderConfig } from "../../lib/header-config";
import headerConfigJson from "../../config/header.json";
import { joinSiteUrl } from "../../lib/llms-txt";
import { getSiteUrl } from "../../lib/seo";
import { getSiteProfileConfig } from "../../lib/site-profile.mjs";

export const GET: APIRoute = async ({ site }) => {
  const profile = getSiteProfileConfig(process.env);
  const headerConfig = normalizeHeaderConfig(headerConfigJson);
  const siteUrl = getSiteUrl(site);
  const url = (path: string) => joinSiteUrl(siteUrl, import.meta.env.BASE_URL, path);

  const customSiteTitle =
    headerConfig.siteTitle !== DEFAULT_HEADER_CONFIG.siteTitle ? headerConfig.siteTitle : "";
  const siteName = process.env.PORTALESS_SITE_NAME || customSiteTitle || profile.defaultSiteName;
  const profileUrl = url("/");
  const { handle, domain } = resolveActorHandle({
    handle: process.env.PORTALESS_AP_HANDLE || headerConfig.siteHandle || undefined,
    siteName,
    siteUrl: profileUrl,
  });

  const jrd = buildWebFinger({
    handle,
    domain,
    actorUrl: url("/ap/actor.json"),
    profileUrl,
  });

  return new Response(JSON.stringify(jrd, null, 2), {
    headers: {
      "Content-Type": "application/jrd+json; charset=utf-8",
    },
  });
};
