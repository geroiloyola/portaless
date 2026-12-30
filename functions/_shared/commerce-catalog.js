// M-20A — Catalogo "Agent-First Commerce" (builder puro compartido por
// GET /.well-known/portaless-commerce.json y el alias GET /api/v1/commerce/catalog).
//
// Disenado para que cualquier agente (MCP, CLI, ChatGPT, Claude, Mistral,
// Gemini o un simple curl) entienda EN UNA peticion HTTP que vende el sitio,
// sus garantias de confianza y el enlace exacto de revision/compra humana,
// sin parsear HTML ni ejecutar JS. El Core NO procesa tarjetas: el cobro lo
// hace el sistema externo del dueño/distribuidor en reviewAndCheckoutUrl.

import { resolveCommerceTrustMode, enforceAgentTrustForRead } from "./commerce-trust.js";
import { commerceGate, commerceJson, resolveCommerceSiteInfo } from "./commerce-http.js";
import { createCommerceStore } from "./commerce-store.js";

export const COMMERCE_CATALOG_SCHEMA = "portaless-commerce-catalog/v1";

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
 * Resuelve el modo de trust layer del catalogo: la env MAND over las ofertas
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

/**
 * Handler compartido de GET /.well-known/portaless-commerce.json y del alias
 * GET /api/v1/commerce/catalog. Publico (sin API key): es el punto de
 * descubrimiento para agentes. Fail-closed: 404 commerce_disabled si
 * ENABLE_COMMERCE esta apagado; 401 si el trust mode es "required" y el
 * agente no verifica Web Bot Auth.
 *
 * `verifyAgent` es inyectable para tests (frontera del verificador WBA real).
 */
export async function serveCommerceCatalog(context, { verifyAgent = null } = {}) {
  const { request, env = {} } = context;
  const gate = commerceGate(env);
  if (gate) return gate;

  // Verificador WBA inyectable para tests (patron env.__PORTALESS_* del Core).
  const agentVerifier =
    verifyAgent ??
    (typeof env.__PORTALESS_COMMERCE_AGENT_VERIFIER === "function"
      ? env.__PORTALESS_COMMERCE_AGENT_VERIFIER
      : null);

  const store = await createCommerceStore(env);
  try {
    const offers = await store.listOffers({ includeInactive: false });
    const mode = resolveCatalogTrustMode(env, offers);

    const trustCheck = await enforceAgentTrustForRead({ request, env, mode, verifyAgent: agentVerifier });
    if (!trustCheck.ok) return trustCheck.response;

    const site = await resolveCommerceSiteInfo(env, request);
    const basePath = (() => {
      try {
        return new URL(request.url).pathname.replace(/\/(?:\.well-known\/portaless-commerce\.json|api\/v1\/commerce\/catalog)\/?$/, "");
      } catch {
        return "";
      }
    })();

    // Unlocks: contenido protegido asociado a cada oferta. Hoy la tabla
    // publications no tiene columnas de access (llegan en M-20B); se leen
    // defensivamente por si la fila las declara (fail-closed: solo se listan
    // slugs con access protegido explicito, nunca el cuerpo).
    const unlocks = [];
    try {
      const { createPublicationsStore } = await import("./publications-store.js");
      const pubStore = await createPublicationsStore(env);
      if (pubStore) {
        const rows = await pubStore.listPublished();
        for (const row of rows ?? []) {
          const access = row?.access;
          if (access === "members" || access === "paid") {
            unlocks.push({
              offerSlug: row?.offerSlug ?? row?.offer_slug ?? "",
              slug: row.slug,
              title: row.title,
              ...(row.teaser ? { teaser: row.teaser } : {}),
              url: `/blog/${row.slug}/`,
            });
          }
        }
        await pubStore.db?.close?.();
      }
    } catch {
      // Sin store de publicaciones el catalogo sale con unlocks vacios.
    }

    const catalog = buildCommerceCatalog({
      site,
      offers,
      unlocks: unlocks.filter((u) => u.offerSlug),
      trust: { layerMode: mode, agentTrust: trustCheck.agentTrust ?? undefined },
      basePath,
    });
    return commerceJson(catalog, 200, { "cache-control": "public, max-age=60" });
  } finally {
    await store.close?.();
  }
}
