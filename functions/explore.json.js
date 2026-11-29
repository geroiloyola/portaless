// Public read-only node ranking endpoint: GET /explore.json
// Aggregates verified signals from community_attestations and witness_observations
// in D1 (Cloudflare) or SQLite (self-hosted Node), excluding draft/private pages.
// Always returns 200 OK with hasSignals: false when empty or unconfigured.

import { openSqlite } from "@portaless/sqlite-driver";
import { isPubliclyPublishable } from "@portaless/deploy-engine/draft-filter";
import { isPublicationLive } from "../src/lib/publications.ts";
import { ROUTES } from "../src/lib/routes.ts";
import { computeExploreRanking } from "./_shared/explore-ranking.js";
import { withSecurityHeaders } from "./_shared/security-headers.js";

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
    if (!layout || !isPubliclyPublishable({ ...layout, slug: layout.slug || slug })) {
      excluded.add(`/${ROUTES.PAGES}/${slug}/`);
      excluded.add(`/${ROUTES.PAGES_LEGACY}/${slug}/`);
      excluded.add(`/${slug}/`);
    }
  }
  for (const pub of pubRows) {
    if (!pub || typeof pub.slug !== "string" || !pub.slug.trim()) continue;
    if (!isPublicationLive({ status: pub.status, publishAt: pub.publish_at }, now)) {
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

  if (env?.DB) {
    [attestations, observations, contentVotes, pageRows, pubRows, fedRows] = await Promise.all([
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
      queryD1(env.DB, "SELECT slug, status, publish_at FROM publications LIMIT ?", [MAX_PAGE_ROWS]),
      queryD1(
        env.DB,
        "SELECT i.id, i.peer_origin, i.peer_did, i.slug, i.url, i.title, i.description, i.flairs_json, i.published_at, i.verified_at, p.display_name AS peer_name FROM federated_items i JOIN federated_peers p ON p.id = i.peer_id WHERE p.status = 'active' ORDER BY i.published_at DESC LIMIT 50",
        []
      ),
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
      pubRows = querySqlite(db, "SELECT slug, status, publish_at FROM publications LIMIT ?", [MAX_PAGE_ROWS]);
      fedRows = querySqlite(
        db,
        "SELECT i.id, i.peer_origin, i.peer_did, i.slug, i.url, i.title, i.description, i.flairs_json, i.published_at, i.verified_at, p.display_name AS peer_name FROM federated_items i JOIN federated_peers p ON p.id = i.peer_id WHERE p.status = 'active' ORDER BY i.published_at DESC LIMIT 50",
        []
      );
    } catch {
      attestations = [];
      observations = [];
      contentVotes = [];
      pageRows = [];
      pubRows = [];
      fedRows = [];
    } finally {
      try {
        db?.close?.();
      } catch {
        // ignore close errors on read-only path
      }
    }
  }

  const excludedKeys = collectExcludedKeys(pageRows, pubRows, nowMs);
  const ranking = computeExploreRanking({
    attestations,
    observations,
    contentVotes,
    excludedKeys,
    nowMs,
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
    federatedItems,
  };
}

export async function onRequestGet(context) {
  const payload = await buildExploreRankingPayload(context?.env || {});
  const response = new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=60",
    },
  });
  return withSecurityHeaders(response);
}
