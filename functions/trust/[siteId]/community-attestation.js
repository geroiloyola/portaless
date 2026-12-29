// Endpoint de atestacion comunitaria firmada (APW v1.3, 5.3 y ERRATA E-13).
// POST /trust/:siteId/community-attestation
//
// Reemplaza al voto anonimo como fuente que PUNTUA. El cuerpo trae la
// atestacion JWS; el emisor (el Veracier) es un did:apw:<dominio> cuya
// identidad se resuelve con 5.1 (TXT `_apw.<dominio>` con `k` + did.json) y
// cuya firma se verifica con el mismo `verifyAttestation` que usa 5.3 para
// las demas fuentes. `val` es un entero 1..5 porque `src` es `community`.
//
// Sin firma valida no se registra nada: el criterio de salida de la Fase 8 es
// que ningun voto se emita sin firma, y hoy lo unico que acotaba al votante era
// un rate-limit por IP hasheada.
//
// E-13 (emisor distinto, antiguedad minima y min_weight) se aplica al PUNTUAR,
// no al registrar: aca solo se captura `emitterFirstSeenIat` (la primera entrada
// verificada del historial del emisor, 5.4) para que el scoring sea puro.

import { DUPLICATE_COMMUNITY_JTI } from "@verared/trust-layer/site-trust";
import { createCommunityAttestationsStore } from "@portaless/trust-storage-adapters";
import { verifyAttestation } from "@verared/trust-layer/site-trust";
import { resolveApwIdentity } from "@verared/apw/resolver";
import { resolveApwHistory } from "@verared/apw/did-apw";
import { emitActivity } from "@portaless/dashboard/activity";
import { readJsonBodyLimited } from "../../_shared/public-body.js";
import { allowPublicEgress, createBoundedPublicFetch } from "../../_shared/public-egress.js";
import {
  domainSeparatedMessage,
  verifyDidKeyLog,
  verifyHybrid,
  verifyMlDsa65,
} from "../../_shared/pqc-hybrid.js";

const COMMUNITY_CATEGORIES = [
  "perceived_trustworthiness",
  "content_accuracy",
  "spam_or_deceptive",
  "responsiveness",
];

const RATE_LIMIT_WINDOW_MS = 24 * 60 * 60 * 1000;
const APW_DID_PREFIX = "did:apw:";
const COMMUNITY_PQC_DOMAIN = "apw-vote";

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Resuelve las claves efectivas del emisor respetando su Key Event Log (KEL)
 * publicado en didDocument.keyHistory (rotación y revocación) y extrae su
 * clave pública ML-DSA-65 si existe (modo híbrido obligatorio, fail-closed).
 */
async function resolveEffectiveIssuerKeys(didDocument) {
  if (!didDocument || typeof didDocument !== "object") {
    return { ok: false, status: 403, error: "issuer_unresolvable", reason: "missing_did_document" };
  }
  if (didDocument.revoked === true) {
    return { ok: false, status: 403, error: "issuer_key_revoked", reason: "key_revoked" };
  }

  let effectiveEdJwk =
    didDocument.verificationMethod?.find((vm) => vm?.publicKeyJwk?.crv === "Ed25519")?.publicKeyJwk ??
    didDocument.verificationMethod?.[0]?.publicKeyJwk ??
    null;
  let effectiveMlDsa65 =
    didDocument.verificationMethod?.find(
      (vm) => vm?.type === "ML-DSA-65" && typeof vm?.publicKeyBase64url === "string" && vm.publicKeyBase64url.trim()
    )?.publicKeyBase64url?.trim() ?? null;

  const keyHistory = didDocument.keyHistory;
  if (keyHistory && typeof keyHistory === "object") {
    let activeKeys = Array.isArray(keyHistory.activeKeys) ? keyHistory.activeKeys : null;
    let revokedKeys = Array.isArray(keyHistory.revokedKeys) ? keyHistory.revokedKeys : [];

    // Si el documento incluye los eventos crudos del KEL, verificar la cadena entera fail-closed.
    if (Array.isArray(keyHistory.events) && keyHistory.events.length > 0) {
      const kelState = await verifyDidKeyLog(keyHistory.events);
      if (!kelState.valid) {
        return { ok: false, status: 403, error: "issuer_kel_invalid", reason: kelState.reason };
      }
      activeKeys = kelState.activeKeys;
      revokedKeys = kelState.revokedKeys;
    }

    const historyLength = typeof keyHistory.historyLength === "number"
      ? keyHistory.historyLength
      : Array.isArray(keyHistory.events)
        ? keyHistory.events.length
        : (activeKeys?.length ?? 0) + revokedKeys.length;

    if (historyLength > 0) {
      if (!activeKeys || activeKeys.length === 0) {
        return { ok: false, status: 403, error: "issuer_key_revoked", reason: "key_revoked" };
      }
      const revokedEdSet = new Set(revokedKeys.map((k) => k?.ed25519PublicKey).filter(Boolean));
      const revokedMlSet = new Set(revokedKeys.map((k) => k?.mlDsa65PublicKey).filter(Boolean));
      const active = activeKeys[activeKeys.length - 1];

      if (active?.ed25519PublicKey) {
        if (revokedEdSet.has(active.ed25519PublicKey)) {
          return { ok: false, status: 403, error: "issuer_key_revoked", reason: "key_revoked" };
        }
        effectiveEdJwk = { kty: "OKP", crv: "Ed25519", x: active.ed25519PublicKey };
      } else if (effectiveEdJwk?.x && revokedEdSet.has(effectiveEdJwk.x)) {
        return { ok: false, status: 403, error: "issuer_key_revoked", reason: "key_revoked" };
      }

      if (active?.mlDsa65PublicKey) {
        if (revokedMlSet.has(active.mlDsa65PublicKey)) {
          return { ok: false, status: 403, error: "issuer_key_revoked", reason: "key_revoked" };
        }
        effectiveMlDsa65 = active.mlDsa65PublicKey;
      } else if (effectiveMlDsa65 && revokedMlSet.has(effectiveMlDsa65)) {
        effectiveMlDsa65 = null;
      }
    }
  }

  if (!effectiveEdJwk) {
    return { ok: false, status: 403, error: "issuer_key_revoked", reason: "no_active_keys" };
  }
  return { ok: true, publicKeyJwk: effectiveEdJwk, mlDsa65PublicKey: effectiveMlDsa65 };
}

/** Lee el `iss` del payload SIN verificar la firma: solo para saber a quien resolver. */
function peekIssuer(jws) {
  const payloadPart = String(jws).split(".")[1];
  if (!payloadPart) return null;
  const base64 = payloadPart.split("-").join("+").split("_").join("/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const payload = JSON.parse(atob(padded));
  return typeof payload?.iss === "string" ? payload.iss : null;
}

/**
 * Primera entrada verificada del historial del emisor, en segundos (5.4).
 * Devuelve null si no se puede resolver: el emisor entonces no acredita
 * antiguedad (fail-closed, E-13).
 */
async function emitterFirstSeenIat(domain, fetchImpl) {
  try {
    const history = await resolveApwHistory(domain, fetchImpl, { includeEntries: true });
    if (!history?.verified || !Array.isArray(history.attestations) || history.attestations.length === 0) return null;
    let earliest = null;
    for (const ref of history.attestations) {
      const t = Date.parse(ref?.ts);
      if (Number.isFinite(t) && (earliest === null || t < earliest)) earliest = t;
    }
    return earliest === null ? null : Math.floor(earliest / 1000);
  } catch {
    return null;
  }
}

export async function onRequestPost(context) {
  const { request, env, params } = context;

  const siteId = params?.siteId;
  if (!siteId) return json({ error: "missing_site_id" }, 400);

  if (!(await allowPublicEgress(env, request, {
    action: "trust:community-attestation:ip",
    ipLimit: 10,
    actorLimit: 10,
  }))) {
    return json({ error: "rate_limited", message: "Demasiadas solicitudes. Reintenta mas tarde." }, 429);
  }

  const bodyResult = await readJsonBodyLimited(request, 64 * 1024);
  if (!bodyResult.ok) {
    return json({ error: bodyResult.error }, bodyResult.status);
  }
  const body = bodyResult.value;

  const jws = body?.attestation;
  if (typeof jws !== "string" || !jws.trim()) {
    return json(
      { error: "missing_attestation", message: "Se requiere `attestation`: el JWS firmado por el emisor (did:apw)." },
      401
    );
  }

  let iss;
  try {
    iss = peekIssuer(jws.trim());
  } catch {
    return json({ error: "malformed_attestation" }, 400);
  }
  if (typeof iss !== "string" || !iss.startsWith(APW_DID_PREFIX)) {
    return json({ error: "invalid_issuer", message: "`iss` debe ser un did:apw:<dominio>." }, 400);
  }
  const emitterDomain = iss.slice(APW_DID_PREFIX.length);
  const fetchImpl = createBoundedPublicFetch(env, { maxRequests: 10, deadlineMs: 6000 });

  const identity = await resolveApwIdentity(emitterDomain, fetchImpl);
  if (!identity.verified || !identity.didDocument) {
    return json({ error: "issuer_unresolvable", reason: identity.reason }, 403);
  }

  const effectiveKeys = await resolveEffectiveIssuerKeys(identity.didDocument);
  if (!effectiveKeys.ok) {
    return json({ error: effectiveKeys.error, reason: effectiveKeys.reason }, effectiveKeys.status);
  }
  const { publicKeyJwk, mlDsa65PublicKey } = effectiveKeys;

  const trimmedJws = jws.trim();
  const sub = `${APW_DID_PREFIX}${siteId}`;
  const verified = await verifyAttestation(trimmedJws, publicKeyJwk, { sub, src: "community", iss: identity.did });
  if (!verified.ok) {
    return json({ error: "invalid_attestation", reason: verified.reason }, 400);
  }

  // v2.3.2 (VERAPQC): cuando el emisor publica clave ML-DSA-65 (en didDocument o KEL),
  // exigir verificacion PQC hibrida fail-closed (anti-downgrade obligatorio).
  if (mlDsa65PublicKey) {
    const pqcEnvelope = body?.pqcEnvelope ?? body?.pqc ?? null;
    const rawMlSig =
      typeof body?.mlDsa65Signature === "string" && body.mlDsa65Signature.trim()
        ? body.mlDsa65Signature.trim()
        : typeof body?.pqcSignature === "string" && body.pqcSignature.trim()
          ? body.pqcSignature.trim()
          : null;

    if (pqcEnvelope && typeof pqcEnvelope === "object") {
      const hybridCheck = await verifyHybrid({
        domain: COMMUNITY_PQC_DOMAIN,
        payload: trimmedJws,
        envelope: pqcEnvelope,
        ed25519PublicKey: publicKeyJwk,
        mlDsa65PublicKeyB64u: mlDsa65PublicKey,
        requirePqc: true,
      });
      if (!hybridCheck.valid) {
        const errCode = hybridCheck.reason === "pqc_downgrade_rejected"
          ? "pqc_downgrade_rejected"
          : "invalid_attestation";
        return json({ error: errCode, reason: hybridCheck.reason }, 400);
      }
    } else if (rawMlSig) {
      const mlOk = await verifyMlDsa65(
        domainSeparatedMessage(COMMUNITY_PQC_DOMAIN, trimmedJws),
        rawMlSig,
        mlDsa65PublicKey
      );
      if (mlOk === null) {
        return json({ error: "invalid_attestation", reason: "pqc_unavailable" }, 400);
      }
      if (mlOk !== true) {
        return json({ error: "invalid_attestation", reason: "hybrid_ml_dsa65_invalid" }, 400);
      }
    } else {
      return json({ error: "pqc_downgrade_rejected", reason: "pqc_downgrade_rejected" }, 400);
    }
  }

  const claims = verified.claims;
  if (!COMMUNITY_CATEGORIES.includes(claims.cat)) {
    return json(
      { error: "invalid_category", message: `cat debe ser una de: ${COMMUNITY_CATEGORIES.join(", ")}.` },
      400
    );
  }

  const receivedAt = new Date().toISOString();
  const store = await createCommunityAttestationsStore(env);

  // 5.3 paso 6: `jti` unico por emisor. Se chequea ANTES del rate-limit: un
  // reenvio exacto es un duplicado (409), no un abuso de frecuencia (429).
  if (await store.has(claims.iss, claims.jti)) {
    return json(
      { error: "duplicate_attestation", message: "Ese `jti` ya fue registrado por este emisor (5.3, paso 6)." },
      409
    );
  }

  // Rate-limit por identidad, no por IP: un emisor puede actualizar su voto,
  // pero no inundar la tabla (1 por categoria cada 24h).
  const previous = await store.listByEmitter(claims.iss, siteId);
  const now = Date.parse(receivedAt);
  const tooSoon = previous.some(
    (row) => row.category === claims.cat && now - Date.parse(row.receivedAt) < RATE_LIMIT_WINDOW_MS
  );
  if (tooSoon) {
    return json(
      { error: "rate_limited", message: "Ya emitiste una atestacion para esta categoria en las ultimas 24 horas." },
      429
    );
  }

  const firstSeen = await emitterFirstSeenIat(emitterDomain, fetchImpl);

  try {
    await store.record({
      iss: claims.iss,
      jti: claims.jti,
      siteId,
      sub,
      category: claims.cat,
      val: claims.val,
      iat: claims.iat,
      jws: jws.trim(),
      emitterFirstSeenIat: firstSeen,
      receivedAt,
    });
  } catch (err) {
    if (String(err?.message) === DUPLICATE_COMMUNITY_JTI) {
      return json(
        { error: "duplicate_attestation", message: "Ese `jti` ya fue registrado por este emisor (5.3, paso 6)." },
        409
      );
    }
    throw err;
  }

  // Fase 10: se registra en el feed de actividad del sitio. El actor es el
  // emisor (did:apw), no una IP; no se guarda el texto de nada.
  await emitActivity(env, {
    kind: "community.attestation",
    actor: claims.iss,
    subject: siteId,
    detail: claims.cat,
  });

  return json(
    {
      ok: true,
      attestation: {
        iss: claims.iss,
        jti: claims.jti,
        category: claims.cat,
        val: claims.val,
        iat: claims.iat,
        emitterFirstSeenIat: firstSeen,
      },
    },
    200
  );
}
