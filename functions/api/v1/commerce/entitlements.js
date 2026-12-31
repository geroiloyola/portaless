// M-20A — GET /api/v1/commerce/entitlements (commerce:read) y
// POST /api/v1/commerce/entitlements (commerce:write).
//
// El POST otorgante EXIGE cabecera Idempotency-Key (1..128 chars):
//   - clave nueva                        -> crea/actualiza member + entitlement (201);
//   - clave reutilizada con MISMO
//     (email, offerSlug, status)          -> 200 idempotente con el registro existente;
//   - clave reutilizada con OTRO payload  -> 409 { error: "idempotency_conflict" }.
// El UNIQUE(idempotency_key) de la tabla es el anti-replay atomico de fondo.
// Con trust layer habilitado se adjunta/persiste un trustReceipt firmable.

import { readBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import {
  commerceGate,
  commerceGrantSource,
  commerceJson,
  requireCommerceActor,
} from "../../../_shared/commerce-http.js";
import {
  COMMERCE_ENTITLEMENT_STATUSES,
  createCommerceStore,
  isValidIdempotencyKey,
  newCommerceId,
  normalizeCommerceEmail,
} from "../../../_shared/commerce-store.js";
import { issueTrustReceipt, resolveCommerceTrustMode } from "../../../_shared/commerce-trust.js";
import { resolveCommerceSiteInfo } from "../../../_shared/commerce-http.js";

const MAX_BODY_BYTES = 32 * 1024;

export async function onRequestGet(context) {
  const { env = {} } = context;
  const gate = commerceGate(env);
  if (gate) return gate;

  const auth = await requireCommerceActor(context, "commerce:read");
  if (!auth.ok) return auth.response;

  const url = new URL(context.request.url);
  const email = url.searchParams.get("email");
  const memberId = url.searchParams.get("memberId");
  const offerSlug = url.searchParams.get("offerSlug");
  const limit = url.searchParams.get("limit");

  const store = await createCommerceStore(env);
  try {
    const entitlements = await store.listEntitlements({
      email: email || null,
      memberId: memberId || null,
      offerSlug: offerSlug || null,
      limit: limit ? Number(limit) : 200,
    });
    return commerceJson({ ok: true, entitlements });
  } finally {
    await store.close?.();
  }
}

export async function onRequestPost(context) {
  const { request, env = {} } = context;
  const gate = commerceGate(env);
  if (gate) return gate;

  const auth = await requireCommerceActor(context, "commerce:write");
  if (!auth.ok) return auth.response;

  const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
  if (!isValidIdempotencyKey(idempotencyKey)) {
    return commerceJson({ error: "invalid_idempotency_key", message: "Cabecera Idempotency-Key requerida (1..128 chars)." }, 400);
  }

  let body;
  try {
    const raw = await readBodyLimited(request, MAX_BODY_BYTES);
    body = raw ? JSON.parse(raw) : {};
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) {
      return commerceJson({ error: "payload_too_large" }, 413);
    }
    return commerceJson({ error: "invalid_json" }, 400);
  }

  const email = normalizeCommerceEmail(body.email);
  if (!email) return commerceJson({ error: "invalid_email" }, 400);
  const offerSlug = typeof body.offerSlug === "string" ? body.offerSlug.trim() : "";
  if (!offerSlug) return commerceJson({ error: "invalid_offer_slug" }, 400);
  const status = body.status ?? "active";
  if (!COMMERCE_ENTITLEMENT_STATUSES.includes(status)) {
    return commerceJson({ error: "invalid_status" }, 400);
  }
  let currentPeriodEnd = null;
  if (body.currentPeriodEnd !== undefined && body.currentPeriodEnd !== null && body.currentPeriodEnd !== "") {
    const parsed = Date.parse(String(body.currentPeriodEnd));
    if (!Number.isFinite(parsed)) return commerceJson({ error: "invalid_current_period_end" }, 400);
    currentPeriodEnd = new Date(parsed).toISOString();
  }
  const externalRef = typeof body.externalRef === "string" && body.externalRef.trim() !== ""
    ? body.externalRef.trim().slice(0, 200)
    : null;

  const store = await createCommerceStore(env);
  try {
    const offer = await store.getOfferBySlug(offerSlug);
    if (!offer) return commerceJson({ error: "offer_not_found" }, 404);

    // Idempotencia: la misma clave con el mismo payload devuelve el registro
    // existente (200); con otro payload, conflicto (409). Nunca duplica.
    const existing = await store.getEntitlementByIdempotencyKey(idempotencyKey);
    if (existing) {
      const existingMember = await store.getMemberById(existing.memberId);
      const samePayload =
        existingMember?.email === email &&
        offer.id === existing.offerId &&
        existing.status === status;
      if (!samePayload) {
        return commerceJson({ error: "idempotency_conflict" }, 409);
      }
      return commerceJson({ ok: true, idempotent: true, entitlement: existing });
    }

    // Member get-or-create por email.
    let member = await store.getMemberByEmail(email);
    const now = new Date().toISOString();
    if (!member) {
      member = await store.createMember({
        id: newCommerceId("member"),
        email,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    }

    const trustMode = resolveCommerceTrustMode(env, offer);
    let trustReceiptJson = null;
    const entitlementDraft = {
      id: newCommerceId("ent"),
      memberId: member.id,
      offerId: offer.id,
      grantSource: commerceGrantSource(auth.actor),
      externalRef,
      idempotencyKey,
      status,
      currentPeriodEnd,
      createdAt: now,
      updatedAt: now,
    };
    if (trustMode !== "off") {
      const site = await resolveCommerceSiteInfo(env, request);
      const receipt = await issueTrustReceipt({
        env,
        offer,
        entitlement: entitlementDraft,
        siteDid: site.did,
        now: new Date(),
      });
      trustReceiptJson = JSON.stringify(receipt);
    }

    const entitlement = await store.createEntitlement({ ...entitlementDraft, trustReceiptJson });
    return commerceJson({ ok: true, entitlement }, 201);
  } catch (err) {
    if (String(err?.message).includes("duplicate_idempotency_key")) {
      // Carrera de concurrencia: otro request ganó el INSERT único. F-17:
      // re-leer el registro existente y re-ejecutar la verificación
      // samePayload completa (200 solo si coincide; 409 si el payload difiere;
      // nunca 500 ni 200 ciego).
      const existing = await store.getEntitlementByIdempotencyKey(idempotencyKey);
      if (existing) {
        const existingMember = await store.getMemberById(existing.memberId);
        const offerNow = await store.getOfferBySlug(offerSlug);
        const samePayload =
          existingMember?.email === email &&
          offerNow !== null &&
          offerNow.id === existing.offerId &&
          existing.status === status;
        if (!samePayload) {
          return commerceJson({ error: "idempotency_conflict" }, 409);
        }
        return commerceJson({ ok: true, idempotent: true, entitlement: existing });
      }
      return commerceJson({ error: "idempotency_conflict" }, 409);
    }
    throw err;
  } finally {
    await store.close?.();
  }
}
