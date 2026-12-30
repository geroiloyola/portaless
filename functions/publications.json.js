// Public read-only JSON endpoint: GET /publications.json
// Lists only `status = 'published'` publications from the node database,
// optionally enriched with synced POSSE syndication mirrors.
// Returns 200 OK with { source: "node", publications: [] } when empty or unconfigured.

import { withSecurityHeaders } from "./_shared/security-headers.js";
import { isPublicationLive } from "./_shared/publications.js";
import { isProtectedAccess, normalizePostAccess } from "../src/lib/post-access.ts";
import { createPublicationsStore } from "./_shared/publications-store.js";
import { createPosseSyndicationStore } from "./_shared/posse-store.js";
import { computeCertificationSummaryForTarget } from "./_shared/certification-runtime.js";
import { readPublicationProvenance, readProvenancePolicy } from "./_shared/provenance-policy.js";

export async function onRequestGet(context) {
  const { env } = context;
  let publications = [];

  const store = await createPublicationsStore(env);
  let posseStore = null;
  if (store) {
    try {
      const rows = (await store.listPublished()).filter((p) => isPublicationLive(p));
      try {
        posseStore = await createPosseSyndicationStore(env);
      } catch {
        posseStore = null;
      }
      publications = await Promise.all(
        rows.map(async (p) => {
          let syndications = [];
          if (posseStore) {
            try {
              const mirrors = await posseStore.listBySlug(p.slug);
              syndications = mirrors
                .filter((m) => m.status === "synced" && m.remoteUrl)
                .map((m) => ({
                  provider: m.provider,
                  remoteUri: m.remoteUri,
                  remoteUrl: m.remoteUrl,
                }));
            } catch {
              syndications = [];
            }
          }
          return {
            slug: p.slug,
            title: p.title,
            description: p.description,
            flairs: p.flairs,
            lang: p.lang,
            pubDate: p.pubDate,
            updatedAt: p.updatedAt,
            href: `/blog/${p.slug}/`,
            // M-20A: metadatos de acceso; si la fila declara access protegido,
            // solo teaser/offerSlug (el cuerpo NUNCA se emite por este endpoint).
            access: normalizePostAccess(p.access),
            ...(isProtectedAccess(p.access) && p.offerSlug ? { offerSlug: p.offerSlug } : {}),
            ...(isProtectedAccess(p.access) && p.teaser ? { teaser: p.teaser } : {}),
            ...(p.repostOf ? { repostOf: p.repostOf } : {}),
            // v21: resumen de provenance declarada (author_id jamas se expone).
            provenance: {
              ...(await readPublicationProvenance(env, p.slug) ?? {}),
              status: p.provenance ?? "manual",
              ...(p.lastActorDid ? { lastActorDid: p.lastActorDid } : {}),
              ...(p.lastActorType ? { lastActorType: p.lastActorType } : {}),
              ...(p.provenanceHead ? { head: p.provenanceHead } : {}),
            },
            ...(syndications.length > 0 ? { syndications } : {}),
            // v22: resumen de certificacion comunitaria (eje ortogonal a
            // provenance; author_id jamas se expone).
            ...(await (async () => {
              try {
                const cert = await computeCertificationSummaryForTarget(env, "publication", p.slug);
                return cert ? { certification: cert } : {};
              } catch {
                return {};
              }
            })()),
          };
        })
      );
    } catch {
      publications = [];
    } finally {
      store.db?.close?.();
      posseStore?.db?.close?.();
    }
  }

  return withSecurityHeaders(
    new Response(JSON.stringify({ source: "node", provenancePolicy: await readProvenancePolicy(env), publications }), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    })
  );
}
