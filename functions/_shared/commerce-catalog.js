// M-20A — Handler HTTP del catalogo "Agent-First Commerce"
// (GET /.well-known/portaless-commerce.json y alias GET /api/v1/commerce/catalog).
//
// El nucleo PURGO (buildCommerceCatalog / resolveCatalogTrustMode /
// COMMERCE_CATALOG_SCHEMA / resolveCommerceTrustMode) vive en el paquete
// Node-L0 @portaless/trust-storage-adapters/commerce-catalog, compartido con
// plugin-sandbox (L3) y mcp-server (L4); aqui se re-exporta por
// retrocompatibilidad. Este archivo solo conserva lo exclusivo de L5: el gate
// ENABLE_COMMERCE, la inspeccion Web Bot Auth y la identidad del sitio.
//
// Disenado para que cualquier agente (MCP, CLI, ChatGPT, Claude, Mistral,
// Gemini o un simple curl) entienda EN UNA peticion HTTP que vende el sitio,
// sus garantias de confianza y el enlace exacto de revision/compra humana,
// sin parsear HTML ni ejecutar JS. El Core NO procesa tarjetas: el cobro lo
// hace el sistema externo del dueño/distribuidor en reviewAndCheckoutUrl.

import { enforceAgentTrustForRead } from "./commerce-trust.js";
import { commerceGate, commerceJson, resolveCommerceSiteInfo } from "./commerce-http.js";
import { createCommerceStore } from "./commerce-store.js";
import {
  buildCommerceCatalog,
  resolveCatalogTrustMode,
} from "@portaless/trust-storage-adapters/commerce-catalog";

export {
  COMMERCE_CATALOG_SCHEMA,
  buildCommerceCatalog,
  resolveCatalogTrustMode,
  resolveCommerceTrustMode,
} from "@portaless/trust-storage-adapters/commerce-catalog";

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
