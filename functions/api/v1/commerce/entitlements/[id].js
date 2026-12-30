// M-20A — DELETE /api/v1/commerce/entitlements/:id (commerce:write):
// revoca un entitlement (status = "revoked") para reembolsos o cancelaciones
// procesadas externamente. Con trust layer habilitado se regenera el
// trustReceipt reflejando la revocacion. No borra la fila (auditoria).

import {
  commerceGate,
  commerceJson,
  requireCommerceActor,
  resolveCommerceSiteInfo,
} from "../../../../_shared/commerce-http.js";
import { createCommerceStore } from "../../../../_shared/commerce-store.js";
import { issueTrustReceipt, resolveCommerceTrustMode } from "../../../../_shared/commerce-trust.js";

export async function onRequestDelete(context) {
  const { env = {}, params, request } = context;
  const gate = commerceGate(env);
  if (gate) return gate;

  const auth = await requireCommerceActor(context, "commerce:write");
  if (!auth.ok) return auth.response;

  const id = String(params?.id ?? "");
  if (!id) return commerceJson({ error: "invalid_entitlement_id" }, 400);

  const store = await createCommerceStore(env);
  try {
    const existing = await store.getEntitlementById(id);
    if (!existing) return commerceJson({ error: "entitlement_not_found" }, 404);
    if (existing.status === "revoked") {
      return commerceJson({ ok: true, idempotent: true, entitlement: existing });
    }

    const offer = await store.getOfferById(existing.offerId);
    const now = new Date();
    const revoked = { ...existing, status: "revoked" };

    let trustReceiptJson = existing.trustReceipt ? JSON.stringify(existing.trustReceipt) : null;
    const trustMode = resolveCommerceTrustMode(env, offer);
    if (trustMode !== "off") {
      const site = await resolveCommerceSiteInfo(env, request);
      const receipt = await issueTrustReceipt({
        env,
        offer,
        entitlement: revoked,
        siteDid: site.did,
        now,
      });
      trustReceiptJson = JSON.stringify(receipt);
    }

    const updated = await store.updateEntitlement(id, {
      status: "revoked",
      trustReceiptJson,
      updatedAt: now.toISOString(),
    });
    return commerceJson({ ok: true, entitlement: updated });
  } finally {
    await store.close?.();
  }
}
