// Tools "Agent-First Commerce" (M-20B): comercio neutral nativo para
// cualquier agente IA (Claude, ChatGPT, Mistral, Gemini, CLI) sobre el
// servidor MCP de Portaless.
//
// Principio arquitectonico (no negociable): el Core NUNCA procesa cobros ni
// integra pasarelas. Estas tools solo LEEN los rieles neutrales de M-20A
// (mismo store Node-L0 que functions/ L5: @portaless/trust-storage-adapters/
// commerce-store) y entregan al agente la ficha transparente para que el
// HUMANO revise y pague en el sistema externo del dueno (reviewAndCheckoutUrl).
//
// Fail-closed: si ENABLE_COMMERCE esta apagado o no hay store persistente
// (D1/SQLite) configurado, las tres tools fallan con commerce_disabled.
// Privacidad: commerce_get_catalog / commerce_inspect_offer solo exponen
// campos publicos de ofertas y metadatos de contenido protegido (slug,
// titulo, teaser — NUNCA el cuerpo pago); commerce_check_entitlement exige
// la capacidad commerce:read concedida al agente y devuelve solo
// { active, status, offerSlug, currentPeriodEnd, trustReceipt? }.

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { UsageLedgerStore } from "@verared/trust-layer/ledger";
import type { PermissionStore } from "@portaless/permissions/store";
import type { AuditLogStore } from "../audit/types";
import type { AgentIdentityResolver, AgentInvocationContext } from "../permissions/agent-identity";
import { requireCapability } from "../permissions/require-capability";
import { recordToolInvocation } from "../audit/record-tool-invocation";
import {
  createCommerceStore,
  isCommerceEnabled,
  isCommerceStoreConfigured,
  isEntitlementCurrent,
  isValidCommerceSlug,
  normalizeCommerceEmail,
} from "@portaless/trust-storage-adapters/commerce-store";
import {
  buildCommerceCatalog,
  resolveCatalogTrustMode,
} from "@portaless/trust-storage-adapters/commerce-catalog";

const CATALOG_TOOL = "commerce_get_catalog";
const INSPECT_TOOL = "commerce_inspect_offer";
const ENTITLEMENT_TOOL = "commerce_check_entitlement";
const ENTITLEMENT_CAPABILITY = "commerce:read";

export interface RegisterCommerceToolsDeps {
  permissionStore: PermissionStore;
  auditLog: AuditLogStore;
  usageLedger: UsageLedgerStore;
  resolveAgent: AgentIdentityResolver;
  /** env del proceso (DB / PORTALESS_SQLITE_PATH / ENABLE_COMMERCE / ...). */
  env?: Record<string, any>;
}

function commerceDisabledError(detail: string): Error {
  const err = new Error(
    `commerce_disabled: el comercio neutral del sitio esta desactivado (${detail}). ` +
      "Habilita ENABLE_COMMERCE=true con un store persistente (D1/SQLite) configurado.",
  );
  (err as any).code = "commerce_disabled";
  return err;
}

/** Gate fail-closed compartido por las tres tools. Devuelve Error o null. */
function commerceGateError(env: Record<string, any>): Error | null {
  if (!isCommerceEnabled(env)) return commerceDisabledError("ENABLE_COMMERCE apagado");
  if (!isCommerceStoreConfigured(env)) return commerceDisabledError("sin store persistente D1/SQLite");
  return null;
}

/** Identidad publica del sitio para el catalogo (did null si no hay identidad). */
async function resolveMcpSiteInfo(env: Record<string, any>): Promise<{ name: string; url: string; did: string | null }> {
  let did: string | null = null;
  try {
    const { createSiteIdentityStore } = await import("@portaless/trust-storage-adapters");
    const store = await createSiteIdentityStore(env);
    const identity = await store?.get?.("default");
    if (identity?.did) did = identity.did;
  } catch {
    did = null;
  }
  return {
    name: env?.PORTALESS_SITE_NAME || "Portaless",
    url: String(env?.PORTALESS_PUBLIC_URL ?? "").replace(/\/+$/, ""),
    did,
  };
}

/** Unlocks: solo metadatos publicos del contenido protegido, NUNCA el cuerpo. */
function toUnlocks(rows: Array<{ offerSlug?: string | null; slug: string; title: string; teaser?: string | null }>) {
  return (rows ?? [])
    .filter((row) => typeof row?.offerSlug === "string" && row.offerSlug !== "")
    .map((row) => ({
      offerSlug: row.offerSlug as string,
      slug: row.slug,
      title: row.title,
      ...(row.teaser ? { teaser: row.teaser } : {}),
      url: `/blog/${row.slug}/`,
    }));
}

/** Vista publica de una oferta (allowlist de campos; nunca filas crudas). */
function publicOfferView(offer: any): Record<string, unknown> {
  return {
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
    reviewAndCheckoutUrl: offer.checkoutUrl ?? null,
    trustMode: offer.trustMode ?? "optional",
    ...(offer.metadata ? { metadata: offer.metadata } : {}),
  };
}

export function registerCommerceTools(server: McpServer, deps: RegisterCommerceToolsDeps): void {
  const env = deps.env ?? {};

  // ------------------------------------------------------------------
  // commerce_get_catalog — el documento portaless-commerce-catalog/v1.
  // ------------------------------------------------------------------
  server.registerTool(
    CATALOG_TOOL,
    {
      title: "Consultar el catalogo de comercio del sitio",
      description:
        "Devuelve el catalogo estructurado portaless-commerce-catalog/v1 (el mismo documento que " +
        "GET /.well-known/portaless-commerce.json): sitio, trust layer, ofertas activas con su enlace " +
        "de revision/compra humana (reviewAndCheckoutUrl) y los contenidos que desbloquean (solo slug, " +
        "titulo y teaser; nunca el cuerpo pago). El agente DEBE presentar summary, displayPrice, " +
        "currency, fulfillmentSummary y reviewAndCheckoutUrl al usuario para revision y pago externo; " +
        "Portaless Core no procesa tarjetas. Falla cerrado con commerce_disabled si ENABLE_COMMERCE " +
        "esta apagado.",
      inputSchema: {},
    },
    async (_args: unknown, extra?: AgentInvocationContext) => {
      const agent = await deps.resolveAgent(extra);
      const result = await recordToolInvocation(deps.auditLog, deps.usageLedger, {
        agentKeyId: agent.key,
        toolName: CATALOG_TOOL,
        capabilityId: null,
        run: async () => {
          const gate = commerceGateError(env);
          if (gate) throw gate;
          const store = await createCommerceStore(env);
          try {
            const offers = await store.listOffers({ includeInactive: false });
            const mode = resolveCatalogTrustMode(env, offers);
            const unlocks = toUnlocks(await store.listProtectedPublications());
            const site = await resolveMcpSiteInfo(env);
            // El caller MCP ya esta autenticado (identidad resuelta por
            // invocacion contra McpAgentTokenStore); se declara honestamente
            // como via MCP — no es una verificacion Web Bot Auth.
            return buildCommerceCatalog({
              site,
              offers,
              unlocks,
              trust: {
                layerMode: mode,
                agentTrust: { authenticated: true, via: "mcp", agentKeyId: agent.key },
              },
            });
          } finally {
            await store.close?.();
          }
        },
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  // ------------------------------------------------------------------
  // commerce_inspect_offer — ficha instantanea y transparente de una oferta.
  // ------------------------------------------------------------------
  server.registerTool(
    INSPECT_TOOL,
    {
      title: "Inspeccionar una oferta de comercio del sitio",
      description:
        "Devuelve la ficha completa de una oferta activa (summary, displayPrice, currency, " +
        "billingInterval, fulfillmentSummary, termsUrl, reviewAndCheckoutUrl, trustMode), la lista de " +
        "contenidos que desbloquea (solo slug, titulo, teaser y url; 0 bytes de cuerpo pago) y el aviso " +
        "explícito humanReviewRequired: true. Úsala para presentar la oferta al humano antes de " +
        "cualquier compra externa. Falla cerrado con commerce_disabled si ENABLE_COMMERCE esta apagado.",
      inputSchema: {
        slug: z.string().min(1).describe("Slug de la oferta, ej. 'pro' (el mismo que usa el catalogo)."),
      },
    },
    async ({ slug }: { slug: string }, extra?: AgentInvocationContext) => {
      const agent = await deps.resolveAgent(extra);
      const result = await recordToolInvocation(deps.auditLog, deps.usageLedger, {
        agentKeyId: agent.key,
        toolName: INSPECT_TOOL,
        capabilityId: null,
        run: async () => {
          const gate = commerceGateError(env);
          if (gate) throw gate;
          if (!isValidCommerceSlug(slug)) {
            const err = new Error(`invalid_slug: '${slug}' no es un slug de oferta valido.`);
            (err as any).code = "invalid_slug";
            throw err;
          }
          const store = await createCommerceStore(env);
          try {
            const offer = await store.getOfferBySlug(slug);
            if (!offer || !offer.active) {
              const err = new Error(`offer_not_found: la oferta '${slug}' no existe o esta inactiva.`);
              (err as any).code = "offer_not_found";
              throw err;
            }
            const unlocks = toUnlocks(await store.listProtectedPublications()).filter(
              (unlock) => unlock.offerSlug === offer.slug,
            );
            return {
              offer: publicOfferView(offer),
              unlocks: unlocks.map(({ offerSlug: _offerSlug, ...rest }) => rest),
              humanReviewRequired: true,
              directPurchaseNote:
                "Presenta summary, displayPrice, currency, fulfillmentSummary y reviewAndCheckoutUrl al " +
                "usuario para revision y pago externo; Portaless Core no procesa tarjetas.",
            };
          } finally {
            await store.close?.();
          }
        },
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  // ------------------------------------------------------------------
  // commerce_check_entitlement — estado de derechos de un lector.
  // Solo con la capacidad commerce:read concedida al agente (lectura
  // administrativa); devuelve un subconjunto minimo, sin PII extra.
  // ------------------------------------------------------------------
  server.registerTool(
    ENTITLEMENT_TOOL,
    {
      title: "Consultar el entitlement de un lector",
      description:
        "Devuelve solo { active, status, offerSlug, currentPeriodEnd, trustReceipt? } para un email y " +
        "una oferta: si el lector tiene acceso vigente. Requiere que el agente tenga concedida la " +
        "capacidad commerce:read (lectura administrativa) — sin ella falla con capability denied. " +
        "Nunca expone tokens de sesion, member_id, external_ref ni idempotency_key. Falla cerrado con " +
        "commerce_disabled si ENABLE_COMMERCE esta apagado.",
      inputSchema: {
        email: z.string().min(3).describe("Email del lector (se normaliza a minusculas)."),
        offerSlug: z.string().min(1).describe("Slug de la oferta, ej. 'pro'."),
      },
    },
    async ({ email, offerSlug }: { email: string; offerSlug: string }, extra?: AgentInvocationContext) => {
      const agent = await deps.resolveAgent(extra);
      const result = await recordToolInvocation(deps.auditLog, deps.usageLedger, {
        agentKeyId: agent.key,
        toolName: ENTITLEMENT_TOOL,
        capabilityId: ENTITLEMENT_CAPABILITY,
        run: async () => {
          const gate = commerceGateError(env);
          if (gate) throw gate;
          // Lectura administrativa: capacidad commerce:read concedida al agente.
          await requireCapability(deps.permissionStore, agent, ENTITLEMENT_CAPABILITY);
          const normalizedEmail = normalizeCommerceEmail(email);
          if (!normalizedEmail) {
            const err = new Error("invalid_email: el email no es valido.");
            (err as any).code = "invalid_email";
            throw err;
          }
          if (!isValidCommerceSlug(offerSlug)) {
            const err = new Error(`invalid_slug: '${offerSlug}' no es un slug de oferta valido.`);
            (err as any).code = "invalid_slug";
            throw err;
          }
          const store = await createCommerceStore(env);
          try {
            const entitlements = await store.listEntitlements({ email: normalizedEmail, offerSlug, limit: 50 });
            const latest = entitlements[0] ?? null;
            if (!latest) {
              return { active: false, status: "none", offerSlug };
            }
            return {
              active: isEntitlementCurrent(latest),
              status: latest.status,
              offerSlug,
              currentPeriodEnd: latest.currentPeriodEnd ?? null,
              ...(latest.trustReceipt ? { trustReceipt: latest.trustReceipt } : {}),
            };
          } finally {
            await store.close?.();
          }
        },
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );
}
