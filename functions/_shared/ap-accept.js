// Entrega del Accept firmado al inbox del seguidor (v0.12.0).
//
// Cuando llega un Follow valido, el nodo debe confirmar con un Accept firmado
// para que el actor remoto quede como seguidor. Reglas:
//   - Solo firma si el nodo tiene una clave de firma ACTIVA cuyo material
//     publico coincide EXACTAMENTE con el que publica /ap/actor. Firmar con una
//     clave que el actor no publica seria enviar una firma que el receptor no
//     puede verificar; en ese caso no se entrega y se reporta honestamente.
//   - La entrega es no bloqueante y best-effort: un fallo nunca cambia la
//     respuesta 202 al seguidor ni expone material de clave.
//   - La URL del inbox del seguidor pasa por la guarda anti-SSRF compartida.

import { randomUUID } from "node:crypto";
import { createSiteIdentityStore } from "@portaless/trust-storage-adapters";
import { publicJwkMembers } from "@verared/apw/did-apw";
import { AP_REMOTE_FETCH_TIMEOUT_MS } from "../../src/lib/federation-caps.ts";
import { signHttpRequest } from "./ap-http-signature.js";
import { UnsafeUrlError, assertSafeHttpsUrl } from "./url-guard.js";

export const AP_SITE_ID = "default";
export const ACTIVITYSTREAMS_CONTEXT = "https://www.w3.org/ns/activitystreams";

function rawPublicKey(jwk) {
  if (!jwk || jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string") return null;
  return jwk.x;
}

/**
 * Resuelve el firmante del nodo para ActivityPub.
 *
 * Devuelve `{ keyId, actorUrl, privateKey }` o null. Null es el resultado
 * correcto cuando no hay identidad, no hay clave activa, o la clave activa no
 * es la misma que el actor document publica (rotacion a medias): en los tres
 * casos firmar produciria un Accept que el receptor no puede verificar.
 */
export async function resolveApSigner(env, origin) {
  const base = String(origin ?? "").replace(/\/+$/, "");
  if (!base) return null;
  const actorUrl = `${base}/ap/actor`;

  try {
    const store = await createSiteIdentityStore(env);
    if (!store) return null;
    const identity = await store.get(AP_SITE_ID);
    if (!identity?.publicKeyJwk) return null;

    let activeKey = null;
    try {
      activeKey = await store.getActiveSigningKey(AP_SITE_ID);
    } catch {
      activeKey = null;
    }
    if (!activeKey?.privateKeyJwk) return null;

    const published = rawPublicKey(publicJwkMembers(identity.publicKeyJwk));
    const active = rawPublicKey(activeKey.publicKeyJwk);
    if (!published || !active || published !== active) return null;

    const privateKey = await crypto.subtle.importKey(
      "jwk",
      activeKey.privateKeyJwk,
      { name: "Ed25519" },
      false,
      ["sign"]
    );

    return { keyId: `${actorUrl}#main-key`, actorUrl, privateKey };
  } catch {
    return null;
  }
}

/** Construye la actividad Accept del Follow recibido. */
export function buildAcceptActivity({ origin, followActivity }) {
  const base = String(origin ?? "").replace(/\/+$/, "");
  const followId =
    typeof followActivity?.id === "string" && followActivity.id ? followActivity.id : `${base}/ap/follows/${randomUUID()}`;
  return {
    "@context": ACTIVITYSTREAMS_CONTEXT,
    id: `${base}/ap/accepts/${randomUUID()}`,
    type: "Accept",
    actor: `${base}/ap/actor`,
    object: {
      id: followId,
      type: "Follow",
      actor: followActivity?.actor,
      object: followActivity?.object,
    },
  };
}

/**
 * Entrega el Accept al inbox del seguidor. Nunca lanza.
 * Devuelve `{ delivered, error? }` con motivos estables.
 */
export async function deliverAccept({
  env,
  origin,
  followActivity,
  inboxUri,
  fetchImpl = fetch,
  allowInsecure = false,
  timeoutMs = AP_REMOTE_FETCH_TIMEOUT_MS,
}) {
  if (typeof inboxUri !== "string" || !inboxUri) return { delivered: false, error: "missing_inbox" };

  let safeInbox;
  try {
    safeInbox = assertSafeHttpsUrl(inboxUri, { allowInsecure });
  } catch (error) {
    return { delivered: false, error: error instanceof UnsafeUrlError ? error.reason : "invalid_inbox" };
  }

  const signer = await resolveApSigner(env, origin);
  if (!signer) return { delivered: false, error: "no_signing_key" };

  const accept = buildAcceptActivity({ origin, followActivity });
  const body = JSON.stringify(accept);

  let signed;
  try {
    signed = await signHttpRequest({
      method: "POST",
      url: safeInbox,
      body,
      keyId: signer.keyId,
      privateKey: signer.privateKey,
      algorithm: "ed25519",
      extraHeaders: { accept: "application/activity+json" },
    });
  } catch {
    return { delivered: false, error: "signing_failed" };
  }

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetchImpl(safeInbox, {
      method: "POST",
      headers: signed.headers,
      body,
      redirect: "error",
      signal: controller?.signal,
    });
    if (!response || !response.ok) {
      return { delivered: false, error: `inbox_http_${response?.status ?? "error"}` };
    }
    return { delivered: true };
  } catch (error) {
    return { delivered: false, error: error?.name === "AbortError" ? "inbox_timeout" : "inbox_unreachable" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
