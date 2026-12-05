// Public read-only node ranking endpoint: GET /explore.json
// Aggregates verified signals from community_attestations and witness_observations
// in D1 (Cloudflare) or SQLite (self-hosted Node), excluding draft/private pages.
// Always returns 200 OK with hasSignals: false when empty or unconfigured.

import { openSqlite } from "@portaless/sqlite-driver";
import { isPubliclyPublishable } from "@portaless/deploy-engine/draft-filter";
import { isPublicationLive } from "../src/lib/publications.ts";
import { ROUTES } from "../src/lib/routes.ts";
import { computeExploreRanking, normalizeExploreKey } from "./_shared/explore-ranking.js";
import { computeCertification, certificationSummary, targetSubVariants } from "@portaless/trust-storage-adapters/certification-core";
import { withSecurityHeaders } from "./_shared/security-headers.js";
import { publicOriginFromEnv } from "./_shared/public-origin.js";
import { paginateExplorePayload, readExplorePageParams } from "../src/lib/explore-pagination.ts";
import { readProvenancePolicy, readPublicationProvenance } from "./_shared/provenance-policy.js";
import { readNodeTrust } from "./_shared/node-certificates.js";

const MAX_SIGNAL_ROWS = 2000;
const MAX_VOTE_ROWS = 5000;
const MAX_PAGE_ROWS = 500;

async function queryD1(db, sql, params = []) {
  try {
    const res = await db.prepare(sql).bind(...params).all();
    return Array.isArray(res?.results) ? res.results : [];
  } catch {
    return [];
  }
}

function querySqlite(db, sql, params = []) {
  try {
    const rows = db.prepare(sql).all(...params);
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

function collectExcludedKeys(pageRows, pubRows = [], nowMs = Date.now()) {
  const excluded = new Set();
  const now = new Date(nowMs);
  for (const row of pageRows) {
    if (!row || typeof row.slug !== "string" || !row.slug.trim()) continue;
    let layout = null;
    try {
      layout = typeof row.layout_json === "string" ? JSON.parse(row.layout_json) : row.layout_json;
    } catch {
      layout = null;
    }
    const slug = row.slug.trim();
    if (!layout || layout.private === true || !isPubliclyPublishable({ ...layout, slug: layout.slug || slug }) || (layout.publishAt && (!Number.isFinite(Date.parse(layout.publishAt)) || Date.parse(layout.publishAt) > nowMs))) {
      for (const variant of targetSubVariants("page", slug)) excluded.add(normalizeExploreKey(variant));
      excluded.add(`/${ROUTES.PAGES}/${slug}/`);
      excluded.add(`/${ROUTES.PAGES_LEGACY}/${slug}/`);
      excluded.add(`/${slug}/`);
    }
  }
  for (const pub of pubRows) {
    if (!pub || typeof pub.slug !== "string" || !pub.slug.trim()) continue;
    if (!isPublicationLive({ status: pub.status, publishAt: pub.publish_at }, now)) {
      for (const variant of targetSubVariants("publication", pub.slug.trim())) excluded.add(normalizeExploreKey(variant));
      excluded.add(`/blog/${pub.slug.trim()}/`);
    }
  }
  return excluded;
}

export async function buildExploreRankingPayload(env = {}, nowMs = Date.now()) {
  let attestations = [];
  let observations = [];
  let contentVotes = [];
  let pageRows = [];
  let pubRows = [];
  let fedRows = [];
  let repRows = [];
  let actorRows = [];
  let certAttRows = [];

  if (env?.DB) {
    [attestations, observations, contentVotes, pageRows, pubRows, repRows, actorRows, fedRows, certAttRows] = await Promise.all([
      queryD1(
        env.DB,
        "SELECT iss, site_id, sub, category, val, iat, received_at FROM community_attestations ORDER BY iat DESC LIMIT ?",
        [MAX_SIGNAL_ROWS]
      ),
      queryD1(
        env.DB,
        "SELECT site_id, subject_did, witness_did, observed_seq, anchored_ts, updated_at FROM witness_observations ORDER BY anchored_ts DESC LIMIT ?",
        [MAX_SIGNAL_ROWS]
      ),
      queryD1(
        env.DB,
        "SELECT target_key, voter_did, vote, issued_at, updated_at FROM content_votes ORDER BY issued_at DESC LIMIT ?",
        [MAX_VOTE_ROWS]
      ),
      queryD1(env.DB, "SELECT slug, layout_json FROM pages LIMIT ?", [MAX_PAGE_ROWS]),
      queryD1(env.DB, "SELECT slug, status, publish_at, provenance, provenance_head, last_actor_type FROM publications LIMIT ?", [MAX_PAGE_ROWS]),
      queryD1(env.DB, "SELECT did, reputation_weight FROM voter_reputation LIMIT ?", [5000]),
      queryD1(env.DB, "SELECT did, type, display_name, verification FROM actors LIMIT ?", [2000]),
      queryD1(
        env.DB,
        "SELECT i.id, i.peer_origin, i.peer_did, i.slug, i.url, i.title, i.description, i.flairs_json, i.published_at, i.verified_at, p.display_name AS peer_name FROM federated_items i JOIN federated_peers p ON p.id = i.peer_id WHERE p.status = 'active' ORDER BY i.published_at DESC LIMIT 50",
        []
      ),
      queryD1(env.DB, "SELECT iss, jti, sub, category, val, iat FROM community_attestations WHERE category = 'content_accuracy' ORDER BY iat DESC, jti DESC, iss ASC LIMIT ?", [MAX_SIGNAL_ROWS]),
    ]);
  } else if (env?.PORTALESS_SQLITE_PATH) {
    let db = null;
    try {
      db = await openSqlite(env.PORTALESS_SQLITE_PATH);
      attestations = querySqlite(
        db,
        "SELECT iss, site_id, sub, category, val, iat, received_at FROM community_attestations ORDER BY iat DESC LIMIT ?",
        [MAX_SIGNAL_ROWS]
      );
      observations = querySqlite(
        db,
        "SELECT site_id, subject_did, witness_did, observed_seq, anchored_ts, updated_at FROM witness_observations ORDER BY anchored_ts DESC LIMIT ?",
        [MAX_SIGNAL_ROWS]
      );
      contentVotes = querySqlite(
        db,
        "SELECT target_key, voter_did, vote, issued_at, updated_at FROM content_votes ORDER BY issued_at DESC LIMIT ?",
        [MAX_VOTE_ROWS]
      );
      pageRows = querySqlite(db, "SELECT slug, layout_json FROM pages LIMIT ?", [MAX_PAGE_ROWS]);
      pubRows = querySqlite(db, "SELECT slug, status, publish_at, provenance, provenance_head, last_actor_type FROM publications LIMIT ?", [MAX_PAGE_ROWS]);
      repRows = querySqlite(db, "SELECT did, reputation_weight FROM voter_reputation LIMIT ?", [5000]);
      actorRows = querySqlite(db, "SELECT did, type, display_name, verification FROM actors LIMIT ?", [2000]);
      fedRows = querySqlite(
        db,
        "SELECT i.id, i.peer_origin, i.peer_did, i.slug, i.url, i.title, i.description, i.flairs_json, i.published_at, i.verified_at, p.display_name AS peer_name FROM federated_items i JOIN federated_peers p ON p.id = i.peer_id WHERE p.status = 'active' ORDER BY i.published_at DESC LIMIT 50",
        []
      );
      certAttRows = querySqlite(db, "SELECT iss, jti, sub, category, val, iat FROM community_attestations WHERE category = 'content_accuracy' ORDER BY iat DESC, jti DESC, iss ASC LIMIT ?", [MAX_SIGNAL_ROWS]);
    } catch {
      attestations = [];
      observations = [];
      contentVotes = [];
      pageRows = [];
      pubRows = [];
      fedRows = [];
      repRows = [];
      actorRows = [];
      certAttRows = [];
    } finally {
      try {
        db?.close?.();
      } catch {
        // ignore close errors on read-only path
      }
    }
  }

  const excludedKeys = collectExcludedKeys(pageRows, pubRows, nowMs);

  // v22: señales de confianza verificable (F4 + certification + provenance).
  const weights = {};
  for (const r of repRows) if (r?.did) weights[r.did] = Number(r.reputation_weight ?? 0.1);
  const actorMap = {};
  for (const a of actorRows) if (a?.did) actorMap[a.did] = { type: a.type, displayName: a.display_name, verification: a.verification };
  const provenanceByKey = {};
  const nodeTrust = await readNodeTrust(env, nowMs);
  const nodeTrustByKey = {};
  const apwcByKey = {};
  for (const page of pageRows) {
    if (!page?.slug) continue;
    let layoutApwc = null;
    try {
      const parsed = typeof page.layout_json === "string" ? JSON.parse(page.layout_json) : page.layout_json;
      if (parsed?.apwc && typeof parsed.apwc === "object" && typeof parsed.apwc.code === "string") {
        layoutApwc = {
          code: parsed.apwc.code,
          subjectDid: parsed.apwc.subjectDid,
          version: parsed.apwc.version,
          ...(parsed.apwc.parentApwc ? { parentApwc: parsed.apwc.parentApwc } : {}),
          contentHash: parsed.apwc.contentHash,
        };
      }
    } catch {
      layoutApwc = null;
    }
    for (const variant of targetSubVariants("page", page.slug)) {
      const key = normalizeExploreKey(variant);
      if (key && !excludedKeys.has(key)) {
        nodeTrustByKey[key] = nodeTrust;
        if (layoutApwc) apwcByKey[key] = layoutApwc;
      }
    }
  }
  const certifications = {};
  let certBudget = 50;
  for (const pub of pubRows) {
    if (!pub?.slug || !isPublicationLive({ status: pub.status, publishAt: pub.publish_at }, new Date(nowMs))) continue;
    const variants = targetSubVariants("publication", pub.slug);
    const keys = variants.map((v) => normalizeExploreKey(v)).filter(Boolean);
    if (keys.length === 0) continue;
    for (const key of keys) {
      nodeTrustByKey[key] = nodeTrust;
      provenanceByKey[key] = { ...(await readPublicationProvenance(env, pub.slug) ?? {}), status: pub.provenance ?? "manual", head: pub.provenance_head ?? null };
    }
    if (certBudget > 0) {
      certBudget -= 1;
      const subAtt = certAttRows.filter((a) => a && variants.includes(String(a.sub ?? "")));
      const cert = computeCertification({ attestations: subAtt, weights, actors: actorMap, witnessCount: 0 });
      const summary = certificationSummary(cert);
      for (const key of keys) certifications[key] = summary;
    }
  }

  const ranking = computeExploreRanking({
    attestations,
    observations,
    contentVotes,
    excludedKeys,
    nowMs,
    reputations: repRows,
    certifications,
    provenanceByKey,
    nodeTrustByKey,
  });

  const federatedItems = fedRows.map((row) => {
    let flairs = [];
    try {
      const parsed = JSON.parse(row.flairs_json || "[]");
      if (Array.isArray(parsed)) flairs = parsed;
    } catch {
      flairs = [];
    }
    return {
      id: row.id,
      peerOrigin: row.peer_origin,
      peerDid: row.peer_did,
      peerName: row.peer_name || "",
      slug: row.slug,
      url: row.url,
      title: row.title,
      description: row.description,
      flairs,
      publishedAt: row.published_at,
      verifiedAt: row.verified_at,
    };
  });

  return {
    ...ranking,
    provenancePolicy: await readProvenancePolicy(env),
    nodeTrust,
    apwcByKey,
    federatedItems,
  };
}

export async function onRequestGet(context) {
  const env = context?.env || {};
  const url = new URL(context?.request?.url ?? "https://example.invalid/explore.json");
  const sort = url.searchParams.get("sort");

  const payload = await buildExploreRankingPayload(env);
  if (sort === "trusted" || sort === "best") {
    payload.sort = "trusted";
    payload.order = payload.trustedOrder ?? [];
  }

  // v0.12.0: paginacion acotada. `page`/`limit` se recortan al cap duro
  // (EXPLORE_PAGE_SIZE) de forma fail-closed: limit=999999 se sirve como 100 y
  // page fuera de rango como la ultima pagina con hasNext=false. La forma del
  // payload no cambia: items/trustedOrder/order siguen arriba y solo se anade
  // `pagination`. Nunca entran borradores, publishAt futuros ni author_id
  // porque el filtrado ocurre antes, en collectExcludedKeys().
  const { page, pageSize } = readExplorePageParams(url.searchParams);
  const origin = (publicOriginFromEnv(env, context?.request) || url.origin).replace(/\/+$/, "");
  const paginated = paginateExplorePayload(payload, { page, pageSize }, (nextPage) => {
    return `${origin}/explore.json?page=${nextPage}&limit=${pageSize}`;
  });

  const response = new Response(JSON.stringify(paginated), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=60",
    },
  });
  return withSecurityHeaders(response);
}
