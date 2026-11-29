// Public DID-signed content votes endpoint:
//   GET  /api/votes?target=/ruta/ -> { target, upvotes, downvotes, score }
//   POST /api/votes               -> verifies Ed25519 did:key signature, anti-replay jti,
//                                    target visibility, and upserts vote (+1 / -1 / 0).

import { isPubliclyPublishable } from "@portaless/deploy-engine/draft-filter";
import { normalizeVoteTargetKey, verifySignedContentVote } from "../../src/lib/did-vote.ts";
import { isPublicationLive } from "../../src/lib/publications.ts";
import { createContentVotesStore } from "../_shared/content-votes-store.js";
import { readBodyLimited, RequestBodyTooLargeError } from "../_shared/read-body-limited.js";
import { withSecurityHeaders } from "../_shared/security-headers.js";

const MAX_VOTE_BODY_BYTES = 4 * 1024;
const VOTE_RATE_WINDOW_MS = 15 * 60 * 1000;

// Best-effort per-isolate rate limiter in edge Workers; process-global on self-hosted Node.
const voteRateBuckets = new Map();

export function resetVoteRateLimitForTests() {
  voteRateBuckets.clear();
}

function checkVoteRateLimit(ip, maxRequests = 60, windowMs = VOTE_RATE_WINDOW_MS) {
  const now = Date.now();
  const key = ip || "local";
  const entry = voteRateBuckets.get(key);
  if (!entry || now - entry.windowStart >= windowMs) {
    voteRateBuckets.set(key, { windowStart: now, count: 1 });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (entry.count >= maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((entry.windowStart + windowMs - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  entry.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

function json(body, status = 200, cacheControl = "no-store", extraHeaders = {}) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": cacheControl,
        ...extraHeaders,
      },
    })
  );
}

async function queryOne(store, sql, params) {
  const db = store?.db;
  if (!db || typeof db.prepare !== "function") return null;
  try {
    const stmt = db.prepare(sql);
    if (typeof stmt.bind === "function") {
      const res = await stmt.bind(...params).all();
      return Array.isArray(res) ? (res[0] ?? null) : (res?.results?.[0] ?? null);
    }
    return stmt.get(...params) ?? null;
  } catch {
    return null;
  }
}

async function isTargetHiddenInDb(store, targetKey) {
  if (!store?.db) return false;

  const blogMatch = targetKey.match(/^\/blog\/([^/]+)\/$/);
  if (blogMatch) {
    const slug = decodeURIComponent(blogMatch[1]);
    const row = await queryOne(
      store,
      "SELECT slug, status, publish_at FROM publications WHERE slug = ? LIMIT 1",
      [slug]
    );
    if (row && !isPublicationLive({ status: row.status, publishAt: row.publish_at })) {
      return true;
    }
    return false;
  }

  const pageMatch = targetKey.match(/^\/(?:(?:en|es)\/)?(?:pages|paginas)\/([^/]+)\/$/);
  const slugCandidate = pageMatch
    ? decodeURIComponent(pageMatch[1])
    : targetKey.replace(/^\/|\/$/g, "");
  if (slugCandidate && !slugCandidate.includes("/")) {
    const pageRow = await queryOne(
      store,
      "SELECT slug, layout_json FROM pages WHERE slug = ? LIMIT 1",
      [slugCandidate]
    );
    if (pageRow) {
      let layout = null;
      try {
        layout =
          typeof pageRow.layout_json === "string"
            ? JSON.parse(pageRow.layout_json)
            : pageRow.layout_json;
      } catch {
        layout = null;
      }
      if (!layout || !isPubliclyPublishable({ ...layout, slug: layout.slug || slugCandidate })) {
        return true;
      }
    }
  }

  return false;
}

export async function onRequestGet(context) {
  const { request, env = {} } = context;
  const url = new URL(request.url);
  const targetKey = normalizeVoteTargetKey(url.searchParams.get("target"));
  if (!targetKey) {
    return json(
      { error: "invalid_target", message: "El parámetro target debe ser una ruta relativa válida." },
      400
    );
  }

  const store = await createContentVotesStore(env);
  if (!store) {
    return json({ target: targetKey, upvotes: 0, downvotes: 0, score: 0 }, 200, "public, max-age=15");
  }

  try {
    if (await isTargetHiddenInDb(store, targetKey)) {
      return json({ error: "not_found" }, 404);
    }
    const summary = await store.getVoteSummary(targetKey);
    return json(summary, 200, "public, max-age=15");
  } finally {
    store.db?.close?.();
  }
}

export async function onRequestPost(context) {
  const { request, env = {} } = context;

  const clientIp =
    request.headers.get("x-portaless-client-ip") ||
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "local";
  const maxReqs = Math.max(1, Number(env.VOTES_RATE_LIMIT_MAX || 60));
  const rl = checkVoteRateLimit(clientIp, maxReqs);
  if (!rl.allowed) {
    return json(
      { error: "rate_limited", message: "Demasiados votos desde esta IP. Intenta más tarde." },
      429,
      "no-store",
      { "retry-after": String(rl.retryAfterSec) }
    );
  }

  let body;
  try {
    const raw = await readBodyLimited(request, MAX_VOTE_BODY_BYTES);
    body = JSON.parse(raw);
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) {
      return json({ error: "request_too_large", message: "El payload supera el límite de 4 KiB." }, 413);
    }
    return json({ error: "invalid_json_body", message: "JSON inválido." }, 400);
  }

  const check = await verifySignedContentVote(body);
  if (!check.valid) {
    return json({ error: check.error, message: check.message }, check.status);
  }

  const store = await createContentVotesStore(env);
  if (!store) {
    return json(
      { error: "NOT_CONFIGURED", message: "El almacenamiento de votos no está configurado en este nodo." },
      501
    );
  }

  try {
    if (await isTargetHiddenInDb(store, check.value.targetKey)) {
      return json({ error: "not_found", message: "No se puede votar contenido privado o no publicado." }, 404);
    }
    const res = await store.upsertContentVote(check.value);
    if (!res.ok) {
      return json({ error: res.error, message: res.message }, res.status);
    }
    return json({ ok: true, ...res.summary }, 200);
  } finally {
    store.db?.close?.();
  }
}
