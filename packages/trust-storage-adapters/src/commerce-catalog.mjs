// nucleo PURGO del catalogo "Agent-First Commerce" (M-20A/B) — paquete Node-L0
// para que functions/ (L5), plugin-sandbox (L3) y mcp-server (L4) compartan LA
// MISMA construccion del documento portaless-commerce-catalog/v1 (patron
// provenance-store.js; las fronteras de capas prohíben que los paquetes
// importen L5). Los handlers HTTP (gate, WBA, site info) siguen en L5
// (functions/_shared/commerce-catalog.js), que re-exporta estas funciones.
//
// Disenado para que cualquier agente (MCP, CLI, ChatGPT, Claude, Mistral,
// Gemini o un simple curl) entienda EN UNA peticion que vende el sitio, sus
// garantias de confianza y el enlace exacto de revision/compra humana. El Core
// NO procesa tarjetas: el cobro lo hace el sistema externo del dueno en
// reviewAndCheckoutUrl.

import { COMMERCE_TRUST_MODES } from "./commerce-store.mjs";

export const COMMERCE_CATALOG_SCHEMA = "portaless-commerce-catalog/v1";

/**
 * Resuelve el modo de trust layer efectivo: la variable de entorno
 * COMMERCE_TRUST_LAYER (off|optional|required) gana si es valida; si no, manda
 * offer.trust_mode; default "optional". Valores desconocidos de la env fallan
 * cerrado a "required" (nunca degradan silenciosamente a "off").
 */
export function resolveCommerceTrustMode(env = {}, offer = null) {
  const raw = String(env?.COMMERCE_TRUST_LAYER ?? "").trim().toLowerCase();
  if (raw !== "") {
    if (COMMERCE_TRUST_MODES.includes(raw)) return raw;
    return "required"; // fail-closed ante configuracion desconocida
  }
  const offerMode = String(offer?.trustMode ?? "").trim().toLowerCase();
  if (COMMERCE_TRUST_MODES.includes(offerMode)) return offerMode;
  return "optional";
}

/**
 * Construye el documento del catalogo. Entradas ya normalizadas:
 *   site:    { name, url, did }
 *   offers:  filas de commerce_offers (camelCase, solo activas)
 *   unlocks: [{ offerSlug, slug, title, teaser, url }] contenido protegido
 *   trust:   { layerMode, agentTrust? }
 * Devuelve el objeto JSON-serializable con schema "portaless-commerce-catalog/v1".
 */
export function buildCommerceCatalog({ site, offers = [], unlocks = [], trust = {}, generatedAt = new Date().toISOString(), basePath = "" }) {
  const base = String(basePath || "").replace(/\/$/, "");
  const unlocksByOffer = new Map();
  for (const unlock of unlocks) {
    if (!unlock || typeof unlock.offerSlug !== "string") continue;
    if (!unlocksByOffer.has(unlock.offerSlug)) unlocksByOffer.set(unlock.offerSlug, []);
    unlocksByOffer.get(unlock.offerSlug).push({
      slug: unlock.slug,
      title: unlock.title,
      ...(unlock.teaser ? { teaser: unlock.teaser } : {}),
      url: unlock.url,
    });
  }

  const layerMode = trust.layerMode ?? "optional";
  return {
    schema: COMMERCE_CATALOG_SCHEMA,
    generatedAt,
    site: {
      name: site?.name ?? "Portaless",
      url: site?.url ?? "",
      did: site?.did ?? null,
    },
    trust: {
      layerMode,
      didDocumentUrl: `${base}/.well-known/did.json`,
      agentPolicyUrl: `${base}/.well-known/portaless-agent-policy.json`,
      verifiableReceipts: layerMode !== "off",
      ...(trust.agentTrust ? { agentTrust: trust.agentTrust } : {}),
    },
    offers: offers.map((offer) => ({
      id: offer.id,
      slug: offer.slug,
      name: offer.name,
      summary: offer.summary,
      kind: offer.kind,
      ...(offer.displayPrice ? { displayPrice: offer.displayPrice } : {}),
      ...(offer.currency ? { currency: offer.currency } : {}),
      ...(offer.billingInterval ? { billingInterval: offer.billingInterval } : {}),
      ...(offer.fulfillmentSummary ? { fulfillmentSummary: offer.fulfillmentSummary } : {}),
      ...(offer.termsUrl ? { termsUrl: offer.termsUrl } : {}),
      reviewAndCheckoutUrl: offer.checkoutUrl,
      trustMode: offer.trustMode ?? "optional",
      unlocks: unlocksByOffer.get(offer.slug) ?? [],
    })),
    agentProtocol: {
      humanReviewRequired: true,
      directPurchaseNote:
        "Presenta summary, displayPrice, currency, fulfillmentSummary y reviewAndCheckoutUrl al usuario para revision y pago externo; Portaless Core no procesa tarjetas.",
      entitlementGrantEndpoint: `${base}/api/v1/commerce/entitlements`,
      readerAuthEndpoint: `${base}/api/commerce/auth/magic-link`,
      protectedContentTemplate: `${base}/api/commerce/content/{slug}`,
    },
  };
}

/**
 * Resuelve el modo de trust layer del catalogo: la env MANDA sobre las ofertas
 * (si alguna oferta exige "required", el catalogo completo la hereda — un
 * agente no autenticado no debe ver ni los metadatos de esa oferta).
 */
export function resolveCatalogTrustMode(env = {}, offers = []) {
  const envMode = resolveCommerceTrustMode(env, null);
  const envRaw = String(env?.COMMERCE_TRUST_LAYER ?? "").trim().toLowerCase();
  if (envRaw !== "") return envMode; // la env manda (incl. fail-closed a required)
  if (offers.some((o) => (o.trustMode ?? "optional") === "required")) return "required";
  if (offers.some((o) => (o.trustMode ?? "optional") === "optional")) return "optional";
  return offers.length > 0 ? "off" : envMode;
}
