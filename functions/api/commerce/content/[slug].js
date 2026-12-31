// M-20A — GET /api/commerce/content/:slug
// Entrega protegida de contenido para lectores autenticados (Modo Nodo).
//
// Flujo fail-closed:
//   1. Sin cookie de sesion valida            -> 401 { error: "auth_required" }.
//   2. Sesion valida, post "members"          -> cuerpo (miembro activo basta).
//   3. Sesion valida, post "paid" sin derecho  -> 403 { error: "entitlement_required",
//      offer, checkoutUrl } para desbloquear.
//   4. Sesion valida + entitlement vigente     -> cuerpo completo con
//      Cache-Control: private, no-store.
//   5. Post "public"                           -> cuerpo (endpoint util tambie
//      para contenido abierto en nodo).
// El cuerpo NUNCA sale por las superficies publicas (feeds, indice, .md, HTML
// estatico, proyeccion Dual-Repo): solo por aqui, con sesion y derecho vigente.

import { getCookie } from "../../../_shared/request-security.js";
import { commerceGate, commerceJson } from "../../../_shared/commerce-http.js";
import {
  createCommerceStore,
  hashCommerceToken,
  isEntitlementCurrent,
} from "../../../_shared/commerce-store.js";
import { createPublicationsStore } from "../../../_shared/publications-store.js";
import { isPublicationLive } from "../../../_shared/publications.js";
import { MEMBER_SESSION_COOKIE } from "../auth/verify.js";

async function readActiveMember(store, request, nowIso) {
  const token = getCookie(request, MEMBER_SESSION_COOKIE);
  if (!token) return null;
  const session = await store.getSessionByTokenHash(hashCommerceToken(token));
  if (!session || session.purpose !== "session" || session.revokedAt) return null;
  const expires = Date.parse(session.expiresAt);
  if (!Number.isFinite(expires) || expires <= Date.parse(nowIso)) return null;
  const member = await store.getMemberById(session.memberId);
  if (!member || member.status !== "active") return null;
  return member;
}

export async function onRequestGet(context) {
  const { request, env = {}, params } = context;
  const gate = commerceGate(env);
  if (gate) return gate;

  const slug = String(params?.slug ?? "");
  if (!slug) return commerceJson({ error: "invalid_slug" }, 400);

  const now = new Date();
  const nowIso = now.toISOString();
  const store = await createCommerceStore(env);
  const pubStore = await createPublicationsStore(env);
  try {
    const member = await readActiveMember(store, request, nowIso);
    if (!member) {
      return commerceJson({ error: "auth_required", message: "Inicia sesion con tu enlace de lector." }, 401);
    }

    if (!pubStore) return commerceJson({ error: "content_store_unavailable" }, 503);
    const pub = await pubStore.getBySlug(slug);
    if (!pub || !isPublicationLive(pub, now)) {
      return commerceJson({ error: "not_found" }, 404);
    }

    // Access defensivo: la fila puede declarar access/offerSlug/teaser (M-20B
    // agregara las columnas); ausente = publico (legado).
    const access = pub.access ?? "public";
    const privateHeaders = { "cache-control": "private, no-store" };

    if (access === "public") {
      return commerceJson(
        { ok: true, slug: pub.slug, title: pub.title, body: pub.body ?? "", access: "public" },
        200,
        privateHeaders
      );
    }

    if (access === "members") {
      return commerceJson(
        { ok: true, slug: pub.slug, title: pub.title, body: pub.body ?? "", access: "members" },
        200,
        privateHeaders
      );
    }

    // access === "paid" (o cualquier valor desconocido: fail-closed a paid).
    const offerSlug = pub.offerSlug ?? pub.offer_slug ?? null;
    const offer = offerSlug ? await store.getOfferBySlug(offerSlug) : null;
    // F-01: paywall fail-closed. Sin oferta resoluble (offerSlug ausente o
    // inexistente en commerce_offers) NO puede existir derecho vigente: 403
    // inmediado ANTES de consultar entitlements. Antes se listaba con
    // offerId null, lo que devolvía TODOS los entitlements del miembro y
    // cualquiera vigente abría el contenido pago.
    if (!offer) {
      return commerceJson(
        {
          error: "entitlement_required",
          message: "Este contenido requiere una oferta que no está disponible en este sitio.",
        },
        403,
        privateHeaders
      );
    }
    const entitlements = await store.listEntitlements({ memberId: member.id, offerId: offer.id });
    // F-01: exigir explícitamente e.offerId === offer.id además de vigente.
    const current = entitlements.find((e) => e.offerId === offer.id && isEntitlementCurrent(e, nowIso));
    if (!current) {
      return commerceJson(
        {
          error: "entitlement_required",
          message: "No tienes un derecho vigente para este contenido.",
          ...(offer
            ? {
                offer: {
                  slug: offer.slug,
                  name: offer.name,
                  summary: offer.summary,
                  displayPrice: offer.displayPrice,
                  currency: offer.currency,
                },
                checkoutUrl: offer.checkoutUrl,
              }
            : {}),
        },
        403,
        privateHeaders
      );
    }

    return commerceJson(
      { ok: true, slug: pub.slug, title: pub.title, body: pub.body ?? "", access: "paid" },
      200,
      privateHeaders
    );
  } finally {
    await store.close?.();
    await pubStore?.db?.close?.();
  }
}
