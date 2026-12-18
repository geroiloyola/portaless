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
//   v1.2.1: anti-downgrade estricto, el mismo patron que provenance-pqc.js.
//   Una identidad con clave PQC registrada en el Key Event Log del nodo
//   (did_key_events) o pineada en el trust anchor no puede degradar su voto:
//   un sobre {alg:"ed25519"}, una firma hibrida con la mitad ML-DSA-65
//   arrancada o una clave que no corresponde al registro se rechazan. El
//   voto legado Ed25519-only sigue verificando solo cuando el DID no tiene
//   ninguna clave PQC registrada ni pineada (retrocompatible, sin downgrade
//   silencioso de identidades ya hibridas).

import { isPubliclyPublishable } from "@portaless/deploy-engine/draft-filter";
import {
  base58Decode,
  canonicalVoteMessage,
  normalizeVoteTargetKey,
  verifySignedContentVote,
} from "../../src/lib/did-vote.ts";
import { isPublicationLive } from "../../src/lib/publications.ts";
import { createContentVotesStore } from "../_shared/content-votes-store.js";
import { getClientIp } from "../_shared/client-ip.js";
import { checkPublicRateLimit, resetPublicRateLimitFallbackForTests } from "../_shared/public-rate-limit-store.js";
import { readDidKeyState } from "../_shared/did-key-log.js";
import { PQC_HYBRID_ALG, verifyHybrid } from "../_shared/pqc-hybrid.js";
import { PQC_HYBRID_V2_CUTOVER_AT } from "../_shared/provenance-pqc.js";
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
 * Claves ML-DSA-65 REGISTRADAS del votante en el Key Event Log del nodo
 * (v1.2.1). Devuelve `null` cuando el nodo no tiene log, `{ invalid: true }`
 * cuando el log del DID no verifica (fail-closed) y, si no,
 * `{ invalid: false, keys: [{ keyId, mlDsa65PublicKey }] }`.
 *
 * Es la mitad "registrada" del patron anti-downgrade de provenance-pqc.js: una
 * identidad que ya publico su clave PQC no puede votar con un sobre degradado.
 */
async function resolveRegisteredVoterPqcKeys(env, voterDid) {
  if (typeof voterDid !== "string" || !voterDid.trim()) return null;
  let state;
  try {
    state = await readDidKeyState(env, voterDid);
  } catch {
    // Un log ilegible no se interpreta como "sin clave registrada": mismo
    // criterio que una configuracion de pins rota (503 fail-closed).
    return { unavailable: true, keys: [] };
  }
  if (!state) return null;
  if (state.valid !== true) return { invalid: true, keys: [] };
  const keys = (state.activeKeys ?? [])
    .filter((key) => typeof key?.mlDsa65PublicKey === "string" && key.mlDsa65PublicKey)
    .map((key) => ({
      keyId: typeof key.keyId === "string" ? key.keyId : null,
      mlDsa65PublicKey: key.mlDsa65PublicKey,
    }));
  return { invalid: false, keys };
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
 *
 * v1.2.1 anti-downgrade estricto: el mismo requisito vale para una clave PQC
 * registrada en el Key Event Log del nodo. Con clave registrada o pineada:
 *   - sin sobre pqc                 -> rechazado (no hay downgrade a Ed25519);
 *   - sobre {alg:"ed25519"}         -> rechazado (mitad PQC degradada);
 *   - mitad ML-DSA-65 arrancada     -> rechazado (sobre incompleto);
 *   - clave publica o keyId que no
 *     corresponde al registro        -> rechazado (clave sustituida).
 */

/** ISO-8601 estricto (fecha + hora + segundos, TZ `Z` o `±HH:MM`). */
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Resuelve el cutover v2 fail-closed: el override de entorno
 * (`__PORTALESS_PQC_V2_CUTOVER_AT`, hook de test) solo se acepta si es una
 * fecha ISO-8601 válida; ausente o malformado cae SIEMPRE al default seguro
 * PQC_HYBRID_V2_CUTOVER_AT (nunca degrada a minVersion: 1).
 */
function resolveV2CutoverAt(env) {
  const raw = env?.__PORTALESS_PQC_V2_CUTOVER_AT;
  if (typeof raw !== "string") return PQC_HYBRID_V2_CUTOVER_AT;
  const trimmed = raw.trim();
  if (!ISO_DATETIME_RE.test(trimmed)) return PQC_HYBRID_V2_CUTOVER_AT;
  if (Number.isNaN(Date.parse(trimmed))) return PQC_HYBRID_V2_CUTOVER_AT;
  return trimmed;
}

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

  const registered = await resolveRegisteredVoterPqcKeys(env, vote.voterDid);
  if (registered?.unavailable) {
    return { ok: false, status: 503, error: "pqc_did_key_log_unavailable" };
  }
  if (registered?.invalid) {
    // Un log de claves que no verifica no habilita un voto: fail-closed.
    return { ok: false, status: 401, error: "pqc_did_key_log_invalid" };
  }
  const registeredKeys = registered?.keys ?? [];
  const requiresPqc = Boolean(pinned) || registeredKeys.length > 0;

  if (pqc === undefined || pqc === null) {
    if (pinned) return { ok: false, status: 401, error: "pqc_required_for_pinned_did" };
    if (registeredKeys.length > 0) return { ok: false, status: 401, error: "pqc_required_for_registered_did" };
    return { ok: true, hybridAlg: null, mlDsa65Signature: null };
  }
  if (!pqc || typeof pqc !== "object") {
    return { ok: false, error: "invalid_pqc_envelope" };
  }

  const declaredKey = normalizeMlDsa65PublicKey(pqc.mlDsa65PublicKey);
  if (pinned && declaredKey && declaredKey !== pinned) {
    return { ok: false, status: 401, error: "pqc_pinned_key_mismatch" };
  }

  // Clave registrada: la declarada debe ser una de las vigentes del DID.
  let registeredKey = null;
  if (registeredKeys.length > 0) {
    if (declaredKey) {
      registeredKey = registeredKeys.find((key) => key.mlDsa65PublicKey === declaredKey) ?? null;
      if (!registeredKey) return { ok: false, status: 401, error: "pqc_registered_key_mismatch" };
    } else if (registeredKeys.length === 1) {
      registeredKey = registeredKeys[0];
    } else {
      // Varias claves vigentes y ninguna declarada: no hay forma de elegir.
      return { ok: false, status: 401, error: "pqc_registered_key_mismatch" };
    }
    const declaredKeyId = typeof pqc.keyId === "string" && pqc.keyId ? pqc.keyId : null;
    if (declaredKeyId && registeredKey.keyId && declaredKeyId !== registeredKey.keyId) {
      return { ok: false, status: 401, error: "pqc_key_id_mismatch" };
    }
  }

  // Un sobre que declara hibrido (o un DID con clave pineada o registrada)
  // exige AMBAS mitades: un `{alg:"ed25519"}` no puede colarse como PQC.
  const requirePqc = pqc.alg === PQC_HYBRID_ALG || requiresPqc;

  const message = canonicalVoteMessage({
    targetKey: vote.targetKey,
    vote: vote.vote,
    voterDid: vote.voterDid,
    issuedAt: vote.issuedAt,
    jti: vote.jti,
  });
  // Fase 3 / Lote 3.1: identidad enrolada/pineada (requirePqc) con firma
  // emitida tras el cutover exige sobre v2 (minVersion: 2); los votos
  // históricos anteriores al corte siguen aceptando v1. Votantes externos
  // no enrolados siguen en Ed25519-only (requirePqc false). Sin flag global
  // allowLegacyV1.
  //
  // H-3: `vote.issuedAt` llega aquí ya autenticado (firma Ed25519) y acotado
  // a ±5 min del reloj del servidor por verifySignedContentVote.
  const effectiveCutoverAt = resolveV2CutoverAt(env);
  const cutoverMs = Date.parse(effectiveCutoverAt);
  const issuedAtMs = typeof vote.issuedAt === "string" ? Date.parse(vote.issuedAt) : Number.NaN;
  // Fail-closed: una fecha de voto no parseable nunca relaja la política.
  const minVersion = !requirePqc ? 1 : Number.isNaN(issuedAtMs) || issuedAtMs >= cutoverMs ? 2 : 1;
  const result = await verifyHybrid({
    domain: "apw-vote",
    payload: message,
    envelope: pqc,
    ed25519PublicKey: ed25519PublicKeyB64uFromDidKey(vote.voterDid),
    mlDsa65PublicKeyB64u: pinned ?? registeredKey?.mlDsa65PublicKey ?? declaredKey,
    requirePqc,
    minVersion,
  });
  if (!result.valid || result.reason !== "ok") {
    // El downgrade explicito se nombra una sola vez (`pqc_downgrade_rejected`)
    // en lugar de arrastrar el prefijo interno de verifyHybrid.
    const reason = result.reason === "pqc_downgrade_rejected" ? "downgrade_rejected" : result.reason;
    return { ok: false, status: 401, error: `pqc_${reason}` };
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

  // SEC-10b: un solo helper de IP (x-portaless-client-ip > cf-connecting-ip >
  // x-forwarded-for > "unknown"); misma prioridad que tenia esta funcion.
  const clientIp = getClientIp(request);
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
  // v1.2.1: lo mismo para una clave PQC registrada en el Key Event Log.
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
