// Public DID-signed content votes endpoint:
//   GET  /api/votes?target=/ruta/ -> { target, upvotes, downvotes, score }
//   POST /api/votes               -> verifies Ed25519 did:key signature, anti-replay jti,
//                                    target visibility, and upserts vote (+1 / -1 / 0).
//   v0.9.0 PQC: el cuerpo puede declarar un sobre hibrido
//   body.pqc = { alg: "ed25519+ml-dsa-65", ed25519, mlDsa65, mlDsa65PublicKey }
//   sobre el MISMO mensaje canonico del voto (dominio apw-vote). Fail-closed:
//   si el sobre declara hibrido, AMBAS firmas deben verificar; sin sobre pqc
//   el voto Ed25519 clasico sigue verificando igual (retrocompatible).
//   v0.13.0: con clave ML-DSA-65 pineada para el DID (PORTALESS_PQC_KEY_PINS)
//   la mitad PQC es obligatoria y se verifica contra la clave registrada.

import { isPubliclyPublishable } from "@portaless/deploy-engine/draft-filter";
import {
  base58Decode,
  canonicalVoteMessage,
  normalizeVoteTargetKey,
  verifySignedContentVote,
} from "../../src/lib/did-vote.ts";
import { isPublicationLive } from "../../src/lib/publications.ts";
import { createContentVotesStore } from "../_shared/content-votes-store.js";
import { checkPublicRateLimit, resetPublicRateLimitFallbackForTests } from "../_shared/public-rate-limit-store.js";
import { PQC_HYBRID_ALG, verifyHybrid } from "../_shared/pqc-hybrid.js";
import {
  PqcKeyPinConfigError,
  normalizeMlDsa65PublicKey,
  resolvePinnedMlDsa65PublicKey,
} from "../../src/lib/pqc-key-pins.mjs";
import { readBodyLimited, RequestBodyTooLargeError } from "../_shared/read-body-limited.js";
import { withSecurityHeaders } from "../_shared/security-headers.js";
import { dispatchWebhookEventInBackground } from "../_shared/webhooks.js";

// 16 KiB: los votos legados caben holgado en 4 KiB, pero el sobre PQC hibrido
// (Ed25519 + ML-DSA-65) anade ~7 KB (firma mlDsa65 ~4.4 KB b64u + clave
// publica ~2.6 KB b64u). El limite sigue siendo un tope anti-DoS duro.
const MAX_VOTE_BODY_BYTES = 16 * 1024;
const VOTE_RATE_WINDOW_MS = 15 * 60 * 1000;
const VOTE_RATE_BUCKET = "votes";

/** Clave publica Ed25519 (b64u) embebida en el did:key del votante. */
function ed25519PublicKeyB64uFromDidKey(voterDid) {
  if (typeof voterDid !== "string" || !voterDid.startsWith("did:key:z")) return null;
  try {
    const raw = base58Decode(voterDid.slice("did:key:z".length));
    if (!raw || raw.length !== 34 || raw[0] !== 0xed || raw[1] !== 0x01) return null;
    let binary = "";
    for (const b of raw.slice(2)) binary += String.fromCharCode(b);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  } catch {
    return null;
  }
}

/**
 * Verifica el sobre PQC hibrido del voto (fail-closed). Devuelve
 * { ok, hybridAlg, mlDsa65Signature, error } — sin sobre pqc es un voto
 * legado Ed25519 y pasa sin cambios.
 *
 * v0.13.0 pinning: si el DID del votante tiene una clave ML-DSA-65 pineada en
 * el trust anchor del nodo (`PORTALESS_PQC_KEY_PINS`), la firma se verifica
 * contra ESA clave y un voto sin mitad PQC se rechaza: un CRQC que rompa
 * Ed25519 no puede votar con una clave ML-DSA-65 auto-afirmada.
 */
async function verifyVotePqcEnvelope(body, vote, env = {}) {
  const pqc = body?.pqc;
  let pinned = null;
  try {
    pinned = resolvePinnedMlDsa65PublicKey(env, vote.voterDid);
  } catch (error) {
    if (error instanceof PqcKeyPinConfigError) {
      return { ok: false, status: 503, error: "pqc_key_pins_misconfigured" };
    }
    throw error;
  }

  if (pqc === undefined || pqc === null) {
    if (pinned) return { ok: false, status: 401, error: "pqc_required_for_pinned_did" };
    return { ok: true, hybridAlg: null, mlDsa65Signature: null };
  }
  if (!pqc || typeof pqc !== "object") {
    return { ok: false, error: "invalid_pqc_envelope" };
  }

  const declaredKey = normalizeMlDsa65PublicKey(pqc.mlDsa65PublicKey);
  if (pinned && declaredKey && declaredKey !== pinned) {
    return { ok: false, status: 401, error: "pqc_pinned_key_mismatch" };
  }
  // Un sobre que declara hibrido (o un DID con clave pineada) exige AMBAS
  // mitades: un `{alg:"ed25519"}` no puede colarse como PQC.
  const requirePqc = pqc.alg === PQC_HYBRID_ALG || Boolean(pinned);

  const message = canonicalVoteMessage({
    targetKey: vote.targetKey,
    vote: vote.vote,
    voterDid: vote.voterDid,
    issuedAt: vote.issuedAt,
    jti: vote.jti,
  });
  const result = await verifyHybrid({
    domain: "apw-vote",
    payload: message,
    envelope: pqc,
    ed25519PublicKey: ed25519PublicKeyB64uFromDidKey(vote.voterDid),
    mlDsa65PublicKeyB64u: pinned ?? declaredKey,
    requirePqc,
  });
  if (!result.valid || result.reason !== "ok") {
    return { ok: false, error: `pqc_${result.reason}` };
  }
  return {
    ok: true,
    hybridAlg: pqc.alg,
    mlDsa65Signature: typeof pqc.mlDsa65 === "string" ? pqc.mlDsa65 : null,
  };
}

// El limitador vive en D1/SQLite (public_rate_limits): los contadores se
// comparten entre isolates. Sin storage configurado degrada a un limitador
// en memoria por isolate (fallback honesto, ver public-rate-limit-store.js).
export function resetVoteRateLimitForTests() {
  resetPublicRateLimitFallbackForTests();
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
  const rl = await checkPublicRateLimit({
    env,
    bucket: VOTE_RATE_BUCKET,
    key: clientIp,
    max: maxReqs,
    windowMs: VOTE_RATE_WINDOW_MS,
  });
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
      return json({ error: "request_too_large", message: "El payload supera el límite de 16 KiB." }, 413);
    }
    return json({ error: "invalid_json_body", message: "JSON inválido." }, 400);
  }

  const check = await verifySignedContentVote(body);
  if (!check.valid) {
    return json({ error: check.error, message: check.message }, check.status);
  }

  // v0.9.0: sobre PQC hibrido opcional (Ed25519 + ML-DSA-65, fail-closed).
  // v0.13.0: si el DID tiene clave ML-DSA-65 pineada, la mitad PQC es
  // obligatoria y se verifica contra la clave registrada.
  const pqcCheck = await verifyVotePqcEnvelope(body, check.value, env);
  if (!pqcCheck.ok) {
    return json(
      {
        error: pqcCheck.error,
        message:
          "El sobre PQC del voto es inválido o incompleto: una firma híbrida declarada exige ambas mitades válidas.",
      },
      pqcCheck.status ?? 401
    );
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
    const res = await store.upsertContentVote({
      ...check.value,
      hybridAlg: pqcCheck.hybridAlg,
      mlDsa65Signature: pqcCheck.mlDsa65Signature,
    });
    if (!res.ok) {
      return json({ error: res.error, message: res.message }, res.status);
    }
    // v0.11.0: el voto se despacha a los webhooks suscritos sin bloquear la
    // respuesta del votante (waitUntil en Cloudflare, promesa suelta en Node).
    dispatchWebhookEventInBackground(context, env, "vote", {
      target: res.summary?.target ?? check.value.targetKey,
      upvotes: res.summary?.upvotes ?? null,
      downvotes: res.summary?.downvotes ?? null,
      score: res.summary?.score ?? null,
    });
    return json({ ok: true, ...res.summary }, 200);
  } finally {
    store.db?.close?.();
  }
}
