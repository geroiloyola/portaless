// Dynamic WebFinger endpoint: GET /.well-known/webfinger (RFC 7033)
// Validates ?resource=acct:<handle>@<domain> against the node's configured
// handle and origin domain.

import { buildWebFinger, parseWebFingerResource, resolveActorHandle } from "../../src/lib/activitypub.ts";
import { publicOriginFromEnv } from "../_shared/public-origin.js";
import { withSecurityHeaders } from "../_shared/security-headers.js";

export async function onRequestGet(context) {
  const { request, env = {} } = context;
  const reqUrl = new URL(request.url);
  const resource = reqUrl.searchParams.get("resource");

  if (!resource || !resource.trim()) {
    return withSecurityHeaders(
      new Response(JSON.stringify({ error: "missing_resource" }), {
        status: 400,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "access-control-allow-origin": "*",
        },
      })
    );
  }

  const origin = (publicOriginFromEnv(env) || reqUrl.origin).replace(/\/+$/, "");
  const siteName = env?.PORTALESS_SITE_NAME || "Portaless";
  const { handle, domain } = resolveActorHandle({
    handle: env?.PORTALESS_AP_HANDLE,
    siteName,
    siteUrl: origin,
  });

  const parsed = parseWebFingerResource(resource, domain);
  if (!parsed || parsed.handle !== handle) {
    return withSecurityHeaders(
      new Response(JSON.stringify({ error: "resource_not_found" }), {
        status: 404,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "access-control-allow-origin": "*",
        },
      })
    );
  }

  const jrd = buildWebFinger({
    handle,
    domain,
    actorUrl: `${origin}/ap/actor`,
    profileUrl: `${origin}/`,
  });

  return withSecurityHeaders(
    new Response(JSON.stringify(jrd), {
      status: 200,
      headers: {
        "content-type": "application/jrd+json; charset=utf-8",
        "cache-control": "public, max-age=300",
        "access-control-allow-origin": "*",
      },
    })
  );
}
