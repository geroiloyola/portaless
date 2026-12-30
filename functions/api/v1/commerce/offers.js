// M-20A — GET /api/v1/commerce/offers (commerce:read) y
// POST /api/v1/commerce/offers (commerce:write): CRUD validado de ofertas
// declarativas neutrales. Todo bajo ENABLE_COMMERCE (404 commerce_disabled si
// esta apagado). Cero pasarelas: checkout_url es la URL externa del dueño.

import { readBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import {
  commerceGate,
  commerceJson,
  requireCommerceActor,
} from "../../../_shared/commerce-http.js";
import {
  createCommerceStore,
  newCommerceId,
  validateOfferInput,
} from "../../../_shared/commerce-store.js";

const MAX_BODY_BYTES = 32 * 1024;

export async function onRequestGet(context) {
  const { env = {} } = context;
  const gate = commerceGate(env);
  if (gate) return gate;

  const auth = await requireCommerceActor(context, "commerce:read");
  if (!auth.ok) return auth.response;

  const store = await createCommerceStore(env);
  try {
    const url = new URL(context.request.url);
    const includeInactive = url.searchParams.get("includeInactive") === "1";
    const offers = await store.listOffers({ includeInactive });
    return commerceJson({ ok: true, offers });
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

  const validated = validateOfferInput(body, { partial: false });
  if (!validated.ok) return commerceJson({ error: validated.error }, 400);

  const store = await createCommerceStore(env);
  try {
    const existing = await store.getOfferBySlug(validated.value.slug);
    if (existing) return commerceJson({ error: "duplicate_offer_slug" }, 409);

    const now = new Date().toISOString();
    const offer = await store.createOffer({
      id: newCommerceId("offer"),
      slug: validated.value.slug,
      name: validated.value.name,
      summary: validated.value.summary,
      kind: validated.value.kind,
      displayPrice: validated.value.displayPrice ?? null,
      currency: validated.value.currency ?? null,
      billingInterval: validated.value.billingInterval ?? null,
      checkoutUrl: validated.value.checkoutUrl,
      termsUrl: validated.value.termsUrl ?? null,
      fulfillmentSummary: validated.value.fulfillmentSummary ?? null,
      trustMode: validated.value.trustMode ?? "optional",
      metadataJson: validated.value.metadataJson ?? null,
      active: validated.value.active ?? 1,
      createdAt: now,
      updatedAt: now,
    });
    return commerceJson({ ok: true, offer }, 201);
  } catch (err) {
    if (String(err?.message).includes("duplicate")) {
      return commerceJson({ error: "duplicate_offer_slug" }, 409);
    }
    throw err;
  } finally {
    await store.close?.();
  }
}
