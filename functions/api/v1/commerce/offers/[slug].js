// M-20A — PUT /api/v1/commerce/offers/:slug (commerce:write): actualizacion
// validada de una oferta declarativa neutral (mismos gates que offers.js).

import { readBodyLimited, RequestBodyTooLargeError } from "../../../../_shared/read-body-limited.js";
import {
  commerceGate,
  commerceJson,
  requireCommerceActor,
} from "../../../../_shared/commerce-http.js";
import {
  createCommerceStore,
  validateOfferInput,
} from "../../../../_shared/commerce-store.js";

const MAX_BODY_BYTES = 32 * 1024;

export async function onRequestPut(context) {
  const { request, env = {}, params } = context;
  const gate = commerceGate(env);
  if (gate) return gate;

  const auth = await requireCommerceActor(context, "commerce:write");
  if (!auth.ok) return auth.response;

  const slug = String(params?.slug ?? "");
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

  const validated = validateOfferInput(body, { partial: true });
  if (!validated.ok) return commerceJson({ error: validated.error }, 400);
  // El slug de la ruta manda: no se puede renombrar una oferta por PUT.
  delete validated.value.slug;

  const store = await createCommerceStore(env);
  try {
    const updated = await store.updateOffer(slug, {
      ...validated.value,
      updatedAt: new Date().toISOString(),
    });
    if (!updated) return commerceJson({ error: "offer_not_found" }, 404);
    return commerceJson({ ok: true, offer: updated });
  } finally {
    await store.close?.();
  }
}
