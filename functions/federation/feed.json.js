// Public signed federation feed: GET /federation/feed.json
// Emits ONLY live Publications (never drafts, scheduled, or author_id),
// signed with the node's did:apw Ed25519 key from site_identity.

import { createSiteIdentityStore } from "@portaless/trust-storage-adapters";
import { publicJwkMembers } from "@verared/apw/did-apw";
import {
  FEDERATION_FEED_SCHEMA,
  sanitizePlainText,
  signFederationFeed,
} from "../../src/lib/content-federation.ts";
import { isPublicationLive } from "../../src/lib/publications.ts";
import { signFederationFeedHybrid } from "../_shared/federation-pqc.js";
import { createPublicationsStore } from "../_shared/publications-store.js";
import { publicOriginFromEnv } from "../_shared/public-origin.js";
import { withSecurityHeaders } from "../_shared/security-headers.js";

const SITE_ID = "default";
const MAX_FEED_ITEMS = 50;

export async function onRequestGet(context) {
  const { request, env = {} } = context;
  const reqUrl = new URL(request.url);
  const origin = (publicOriginFromEnv(env, request) || reqUrl.origin).replace(/\/+$/, "");

  const pubStore = await createPublicationsStore(env);
  let livePubs = [];
  try {
    if (pubStore) {
      const all = await pubStore.listAll();
      const now = new Date();
      livePubs = all
        .filter((p) => p && p.status === "published" && isPublicationLive(p, now))
        .sort((a, b) => {
          const da = Date.parse(a.publishAt || a.pubDate || a.updatedAt || "") || 0;
          const db = Date.parse(b.publishAt || b.pubDate || b.updatedAt || "") || 0;
          return db - da;
        })
        .slice(0, MAX_FEED_ITEMS);
    }
  } finally {
    pubStore?.db?.close?.();
  }

  const items = livePubs.map((pub) => ({
    slug: pub.slug,
    url: `${origin}/blog/${encodeURIComponent(pub.slug)}/`,
    title: sanitizePlainText(pub.title || pub.slug, 200),
    description: sanitizePlainText(pub.description || "", 400),
    flairs: Array.isArray(pub.flairs)
      ? pub.flairs.slice(0, 8).map((f) => sanitizePlainText(f, 32)).filter(Boolean)
      : [],
    publishedAt: new Date(pub.publishAt || pub.pubDate || pub.updatedAt || Date.now()).toISOString(),
    ...(pub.repostOf ? { repostOf: pub.repostOf } : {}),
  }));

  let issuerDid = "";
  let signingKey = null;
  let publicKeyB64 = "";

  try {
    const idStore = await createSiteIdentityStore(env);
    const identity = await idStore.get(SITE_ID);
    const key = identity ? await idStore.getActiveSigningKey(SITE_ID) : null;
    if (identity && key) {
      issuerDid = identity.did;
      signingKey = key.privateKeyJwk;
      publicKeyB64 = publicJwkMembers(identity.publicKeyJwk).x;
    }
  } catch {
    issuerDid = "";
    signingKey = null;
  }

  const feedBody = {
    schema: FEDERATION_FEED_SCHEMA,
    issuerDid,
    origin,
    generatedAt: new Date().toISOString(),
    items,
  };

  const finalFeed =
    signingKey && publicKeyB64
      ? env.PORTALESS_PQC_ML_DSA_SECRET_KEY
        ? // v0.9.0: sobre hibrido Ed25519 + ML-DSA-65 cuando el operador
          // configuro la clave PQC del nodo (PORTALESS_PQC_ML_DSA_SECRET_KEY).
          await signFederationFeedHybrid({
            feedBody,
            ed25519PrivateKeyJwk: signingKey,
            publicKeyB64,
            mlDsa65SecretKeyB64u: env.PORTALESS_PQC_ML_DSA_SECRET_KEY,
          })
        : await signFederationFeed(feedBody, signingKey, publicKeyB64)
      : { ...feedBody, signature: null };

  return withSecurityHeaders(
    new Response(JSON.stringify(finalFeed), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "public, max-age=300",
        "access-control-allow-origin": "*",
      },
    }),
  );
}
