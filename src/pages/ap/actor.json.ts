// Static prerendered ActivityPub Actor endpoint: GET /ap/actor.json
// Compatible with GitHub Pages and other static hosts without Functions.

import type { APIRoute } from "astro";
import { buildActorDocument, resolveActorHandle } from "../../lib/activitypub";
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
  const siteDescription =
    process.env.PORTALESS_SITE_DESCRIPTION || headerConfig.siteSummary || profile.defaultSiteDescription;
  const profileUrl = url("/");
  const { handle } = resolveActorHandle({
    handle: process.env.PORTALESS_AP_HANDLE || headerConfig.siteHandle || undefined,
    siteName,
    siteUrl: profileUrl,
  });

  const actor = buildActorDocument({
    actorUrl: url("/ap/actor.json"),
    outboxUrl: url("/ap/outbox.json"),
    handle,
    name: siteName,
    summary: siteDescription,
    profileUrl,
  });

  return new Response(JSON.stringify(actor, null, 2), {
    headers: {
      "Content-Type": "application/activity+json; charset=utf-8",
    },
  });
};
