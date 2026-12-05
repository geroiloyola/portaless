// Dynamic ActivityPub Actor endpoint: GET /ap/actor
// Emits ActivityStreams 2.0 Person JSON-LD with optional did:apw in alsoKnownAs
// and publicKeyMultibase from site_identity (never exposes private keys).

import { createSiteIdentityStore } from "@portaless/trust-storage-adapters";
import { publicJwkMembers } from "@verared/apw/did-apw";
import {
  buildActorDocument,
  ed25519JwkToMultibase,
  resolveActorHandle,
} from "../../src/lib/activitypub.ts";
import { publicOriginFromEnv } from "../_shared/public-origin.js";
import { withSecurityHeaders } from "../_shared/security-headers.js";

const SITE_ID = "default";

export async function onRequestGet(context) {
  const { request, env = {} } = context;
  const reqUrl = new URL(request.url);
  const origin = (publicOriginFromEnv(env) || reqUrl.origin).replace(/\/+$/, "");

  const siteName = env?.PORTALESS_SITE_NAME || "Portaless";
  const siteDescription = env?.PORTALESS_SITE_DESCRIPTION || "";
  const { handle } = resolveActorHandle({
    handle: env?.PORTALESS_AP_HANDLE,
    siteName,
    siteUrl: origin,
  });

  let did = undefined;
  let publicKeyMultibase = undefined;

  try {
    const idStore = await createSiteIdentityStore(env);
    const identity = await idStore.get(SITE_ID);
    if (identity?.did) {
      did = identity.did;
    }
    if (identity?.publicKeyJwk) {
      const publicOnly = publicJwkMembers(identity.publicKeyJwk);
      publicKeyMultibase = ed25519JwkToMultibase(publicOnly) ?? undefined;
    }
  } catch {
    did = undefined;
    publicKeyMultibase = undefined;
  }

  const actor = buildActorDocument({
    actorUrl: `${origin}/ap/actor`,
    outboxUrl: `${origin}/ap/outbox`,
    // v0.12.0: el inbox real (POST /ap/inbox) y el sharedInbox que las
    // instancias remotas usan para agrupar entregas.
    inboxUrl: `${origin}/ap/inbox`,
    sharedInboxUrl: `${origin}/ap/inbox`,
    handle,
    name: siteName,
    summary: siteDescription,
    profileUrl: `${origin}/`,
    did,
    publicKeyMultibase,
  });

  return withSecurityHeaders(
    new Response(JSON.stringify(actor), {
      status: 200,
      headers: {
        "content-type": "application/activity+json; charset=utf-8",
        "cache-control": "public, max-age=300",
        "access-control-allow-origin": "*",
      },
    })
  );
}
