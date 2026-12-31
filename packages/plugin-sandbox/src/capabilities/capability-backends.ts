// Backends reales de las capacidades no-red del sandbox (Fase 14, §14.2).
//
// Fuente unica del `CapabilityHostBridge` real, consumida por:
//   - el endpoint HTTP `functions/api/internal/capability-bridge.js`, que los
//     adaptadores edge (Cloudflare Workers for Platforms, Deno Deploy) usan
//     para invocar capacidades desde el codigo del plugin que corre remoto; y
//   - `runPluginInProduction()`, que lo pasa como `hostBridge` al adaptador
//     self-hosted (`node-isolated-vm`), para que un plugin en self-host tenga
//     EXACTAMENTE los mismos backends que en edge.
//
// Antes cada superficie tenia su propio dispatch y podian divergir; ademas el
// caller de produccion no pasaba `hostBridge`, asi que en self-host
// `content:read` tambien respondia NOT_CONFIGURED. Ahora hay una sola lista.
//
// "Uno a la vez" (Fase 14): cada capacidad se conecta con su store real y el
// resto sigue devolviendo un error explicito NOT_CONFIGURED -- nunca un exito
// silencioso ni un 403 falso (la capacidad SI esta concedida, solo falta el
// backend). Estado hoy: content:read/content:write (PageStore),
// storage:read/storage:write (PluginStorageStore, cuotas + namespace por
// plugin) y agent:identify (lectura del ledger de uso del Trust Layer). Las
// capacidades de red (network:fetch) no pasan por aqui: las maneja cada
// adaptador.

import type { CapabilityId, CapabilityHostBridge } from "../types";
import { createPluginStorageStore } from "../registry/plugin-storage";
import { createPluginEmailQuotaStore, DEFAULT_DAILY_EMAIL_LIMIT, utcDay } from "../registry/plugin-email-quota";
import { createUsageLedgerStore } from "@portaless/trust-storage-adapters";
import {
  createCommerceStore,
  isCommerceEnabled,
  isCommerceStoreConfigured,
  isValidCommerceSlug,
  validatePublicHttpsUrl,
} from "@portaless/trust-storage-adapters/commerce-store";
import { isEmailAddress, isEmailTemplateId, parseEmailSettings, renderEmailTemplate } from "@portaless/email-transport/config";
import { EmailSendError, sendEmail } from "@portaless/email-transport/send";

export interface CapabilityPageRecord {
  slug: string;
  status?: string;
  draft?: boolean;
  visibility?: string;
  revisionId?: string;
  [key: string]: unknown;
}

export interface CapabilityPageStorePort {
  load(slug: string): Promise<CapabilityPageRecord | null>;
  save(layout: never, options?: { expectedRevisionId?: string | null }): Promise<unknown>;
}

export interface CapabilitySiteSettingsStorePort {
  get(key: string): Promise<string | null>;
  getMany?(keys: readonly string[]): Promise<Record<string, string | null>>;
}

export interface CapabilityActivityInput {
  kind: string;
  actor: string;
  subject: string;
  detail?: string;
}

export interface CapabilityBackendDeps {
  createPageStore?: (env: CapabilityBackendEnv) => Promise<CapabilityPageStorePort>;
  isPubliclyPublishable?: (page: CapabilityPageRecord) => boolean;
  createSiteSettingsStore?: (env: CapabilityBackendEnv) => Promise<CapabilitySiteSettingsStorePort>;
  readSiteIdentity?: (env: CapabilityBackendEnv) => Promise<unknown>;
  emitActivity?: (env: CapabilityBackendEnv, input: CapabilityActivityInput) => Promise<unknown>;
}

export interface CapabilityError extends Error {
  code: string;
}

export function capabilityError(code: string, message: string): CapabilityError {
  const err = new Error(message) as CapabilityError;
  err.name = "CapabilityError";
  err.code = code;
  return err;
}

export function notConfigured(message: string): CapabilityError {
  return capabilityError("NOT_CONFIGURED", message);
}

function parseBoundedInt(value: unknown, name: string, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw capabilityError("INVALID_ARGS", `agent:identify: '${name}' debe ser un entero entre ${min} y ${max}.`);
  }
  return value;
}

function periodForOffsetUtc(offset: number): string {
  const now = new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Commerce neutral (M-20B): mapeadores publicos y guardas de args.
// REGLA DE PRIVACIDAD: commerce:read/checkout NUNCA devuelven emails de
// miembros, member_id, external_ref, idempotency_key, token_hash ni secretos;
// se mapean campos publicos explicitamente (allowlist), nunca el row crudo.
// ---------------------------------------------------------------------------

interface CommerceOfferRow {
  id: string;
  slug: string;
  name: string;
  summary: string;
  kind: string;
  displayPrice?: string | null;
  currency?: string | null;
  billingInterval?: string | null;
  checkoutUrl?: string | null;
  termsUrl?: string | null;
  fulfillmentSummary?: string | null;
  trustMode?: string | null;
  metadata?: unknown;
  active?: boolean | number;
}

/** Vista publica de una oferta: exactamente los campos del catalogo abierto. */
function publicCommerceOffer(offer: CommerceOfferRow): Record<string, unknown> {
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

/**
 * returnPath same-origin estricto: ruta relativa que empieza por "/" y NO por
 * "//" (//host es open redirect), sin esquema, sin backslashes ni controles.
 * Se verifica ademas resolviendo contra un origen ficticio: si la resolucion
 * cambia de origen, se rechaza (cubre "/\\host" y variantes).
 */
function isSafeSameOriginReturnPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return false;
  if (!value.startsWith("/") || value.startsWith("//")) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return false; // javascript:, data:, https:
  if (/[\\\n\r\t]/.test(value)) return false;
  try {
    const resolved = new URL(value, "https://same-origin.invalid");
    if (resolved.origin !== "https://same-origin.invalid") return false;
  } catch {
    return false;
  }
  return true;
}

/** Allowlist estricta de claves de args: rechaza (no ignora) cualquier otra. */
function assertAllowedArgs(args: Record<string, unknown>, allowed: readonly string[], capability: string): void {
  const allowedSet = new Set(allowed);
  const forbidden = Object.keys(args).filter((k) => !allowedSet.has(k));
  if (forbidden.length > 0) {
    throw capabilityError(
      "INVALID_ARGS",
      `${capability}: campos no permitidos (${forbidden.join(", ")}). Solo se acepta { ${allowed.join(", ")} }.`,
    );
  }
}

export interface CapabilityBackendEnv {
  DB?: any;
  PORTALESS_SQLITE_PATH?: string;
  PORTALESS_PLUGIN_EMAIL_DAILY_LIMIT?: string | number;
  __PORTALESS_RUNTIME?: string;
  // Commerce neutral (M-20B): el gate y el store viven en el paquete Node-L0
  // (@portaless/trust-storage-adapters/commerce-store), compartido con L5/L4.
  ENABLE_COMMERCE?: string;
  COMMERCE_TRUST_LAYER?: string;
}

/**
 * Construye el `CapabilityHostBridge` real. Los stores se crean DENTRO de cada
 * handler (no al construir el bridge): una capacidad que no se usa nunca abre
 * una conexion, y el handler de storage no toca PageStore ni al reves.
 */
export function createCapabilityHostBridge(
  env: CapabilityBackendEnv = {},
  deps: CapabilityBackendDeps = {}
): CapabilityHostBridge {
  return {
    contentRead: async (payload) => {
      const resource = (payload as { resource?: unknown })?.resource;
      if (resource === "site-identity") {
        if (!deps.readSiteIdentity) {
          throw notConfigured("site-identity requiere readSiteIdentity inyectado desde el host.");
        }
        return deps.readSiteIdentity(env);
      }
      const slug = (payload as { slug?: unknown })?.slug;
      if (typeof slug !== "string") throw notConfigured("content:read requiere { slug: string }");
      if (!deps.createPageStore || !deps.isPubliclyPublishable) {
        throw notConfigured("content:read requiere createPageStore e isPubliclyPublishable inyectados desde el host.");
      }
      const pageStore = await deps.createPageStore(env);
      const layout = await pageStore.load(slug);
      if (!layout || !deps.isPubliclyPublishable(layout)) throw capabilityError("PAGE_NOT_FOUND", `Pagina '${slug}' no encontrada.`);
      return layout;
    },
    siteIdentityRead: async () => {
      if (!deps.readSiteIdentity) {
        throw notConfigured("site:identity:read requiere readSiteIdentity inyectado desde el host.");
      }
      return deps.readSiteIdentity(env);
    },
    contentWrite: async (payload) => {
      const slug = (payload as { slug?: unknown })?.slug;
      if (typeof slug !== "string") throw notConfigured("content:write requiere un PageLayout completo con slug.");
      if (!deps.createPageStore || !deps.isPubliclyPublishable) {
        throw notConfigured("content:write requiere createPageStore e isPubliclyPublishable inyectados desde el host.");
      }
      const pageStore = await deps.createPageStore(env);
      const layout = payload as { status?: unknown; [key: string]: unknown };
      if (layout.status !== "draft") {
        throw capabilityError("PUBLICATION_REQUIRES_ADMIN_APPROVAL", "content:write de plugin solo guarda draft; un admin publica desde el panel.");
      }
      const existing = await pageStore.load(slug);
      if (existing?.status === "private") {
        throw capabilityError("PRIVATE_CONTENT_ACCESS_DENIED", "Los plugins no pueden leer o modificar paginas privadas.");
      }
      if (existing && deps.isPubliclyPublishable(existing)) {
        throw capabilityError("PUBLICATION_REQUIRES_ADMIN_APPROVAL", "Un plugin no puede reemplazar contenido publicado; crea una propuesta no publica para revision.");
      }
      // The bridge read is the precondition for this invocation. A concurrent
      // owner publication/private transition must invalidate this draft write.
      await pageStore.save(layout as never, { expectedRevisionId: existing?.revisionId ?? null });
      return { success: true };
    },
    storageRead: async (pluginName, payload) => {
      const key = (payload as { key?: unknown })?.key;
      if (typeof key !== "string") throw notConfigured("storage:read requiere { key: string }");
      const store = await createPluginStorageStore(env);
      const entry = await store.get(pluginName, key);
      if (!entry) return { key, value: null, found: false };
      return { key: entry.key, value: entry.value, found: true, updatedAt: entry.updatedAt };
    },
    storageWrite: async (pluginName, payload) => {
      const key = (payload as { key?: unknown })?.key;
      if (typeof key !== "string" || !("value" in (payload as Record<string, unknown>))) {
        throw notConfigured("storage:write requiere { key: string, value: unknown }");
      }
      const store = await createPluginStorageStore(env);
      const saved = await store.set(pluginName, key, (payload as { value: unknown }).value);
      return { key: saved.key, sizeBytes: saved.sizeBytes, updatedAt: saved.updatedAt };
    },
    // Solo LECTURA del ledger de uso de agentes (Trust Layer), agregado por
    // operador. Expone exactamente los mismos campos que ya publica
    // /.well-known/portaless-usage-log.json (operatorKeyId ya es publico por
    // diseno de Web Bot Auth; contadores agregados, nunca contenido de las
    // requests). No hay proveedor externo: lee el mismo ledger que el middleware
    // escribe.
    agentIdentify: async (payload) => {
      const args = (payload ?? {}) as { months?: unknown; limit?: unknown };
      const months = parseBoundedInt(args.months, "months", 3, 1, 12);
      const limit = parseBoundedInt(args.limit, "limit", 50, 1, 200);
      const store = await createUsageLedgerStore(env);
      const periodsCovered = Array.from({ length: months }, (_, i) => periodForOffsetUtc(i));

      interface AgentAcc {
        operatorKeyId: string;
        operatorNameClaimed?: string;
        readerDid?: string;
        requestsTotal: number;
        requestsCharged: number;
        requestsFreeTier: number;
        revenueUsd: number;
        policyViolationsDetected: number;
        firstSeen: string;
        lastSeen: string;
      }
      const byOperator = new Map<string, AgentAcc>();
      for (const period of periodsCovered) {
        const log = await store.get(period);
        for (const entry of log?.agents ?? []) {
          const acc = byOperator.get(entry.operatorKeyId) ?? {
            operatorKeyId: entry.operatorKeyId,
            requestsTotal: 0,
            requestsCharged: 0,
            requestsFreeTier: 0,
            revenueUsd: 0,
            policyViolationsDetected: 0,
            firstSeen: entry.firstSeen,
            lastSeen: entry.lastSeen,
          };
          if (entry.operatorNameClaimed) acc.operatorNameClaimed = entry.operatorNameClaimed;
          if (entry.readerDid) acc.readerDid = entry.readerDid;
          acc.requestsTotal += entry.requestsTotal;
          acc.requestsCharged += entry.requestsCharged;
          acc.requestsFreeTier += entry.requestsFreeTier;
          acc.revenueUsd += entry.revenueUsd;
          acc.policyViolationsDetected += entry.policyViolationsDetected;
          if (entry.firstSeen < acc.firstSeen) acc.firstSeen = entry.firstSeen;
          if (entry.lastSeen > acc.lastSeen) acc.lastSeen = entry.lastSeen;
          byOperator.set(entry.operatorKeyId, acc);
        }
      }

      const agents = [...byOperator.values()]
        .sort((a, b) => b.requestsTotal - a.requestsTotal)
        .slice(0, limit);
      return { agents, periodsCovered, generatedAt: new Date().toISOString() };
    },
    // email:send -- DELEGACION CIEGA. El plugin solo aporta { template, to, data };
    // el core decide que plantillas estan aprobadas, inyecta el `from` del sitio
    // y aplica la cuota diaria por plugin. Nunca texto libre en nombre del dueno.
    emailSend: async (pluginName, payload) => {
      // Whitelist ESTRICTA de claves de nivel superior (fail-closed): el plugin
      // SOLO aporta { template, to, data }. Cualquier otra clave -- en especial
      // `from`, `cc`, `bcc`, `reply_to`, `sender` -- se RECHAZA con INVALID_ARGS,
      // no se ignora: el remitente y el enrutamiento los fija el CORE (Delegacion
      // Ciega). Rechazar (y no solo sobreescribir) hace visible el intento de
      // inyeccion en vez de devolver un exito que el plugin malinterpretaria.
      if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        throw capabilityError(
          "INVALID_ARGS",
          "email:send requiere un objeto { template: string, to: string, data?: object }.",
        );
      }
      const args = payload as Record<string, unknown>;
      const allowedKeys = new Set(["template", "to", "data"]);
      const forbidden = Object.keys(args).filter((k) => !allowedKeys.has(k));
      if (forbidden.length > 0) {
        throw capabilityError(
          "INVALID_ARGS",
          `email:send: campos no permitidos (${forbidden.join(", ")}). Solo se acepta { template, to, data }; el 'from' y el enrutamiento los fija el sitio.`,
        );
      }
      if (!isEmailTemplateId(args.template)) {
        throw capabilityError("INVALID_ARGS", "email:send requiere { template: string, to: string, data?: object }.");
      }
      if (!isEmailAddress(args.to)) {
        throw capabilityError("INVALID_ARGS", "email:send: 'to' debe ser un email valido.");
      }
      if (args.data !== undefined && (typeof args.data !== "object" || args.data === null || Array.isArray(args.data))) {
        throw capabilityError("INVALID_ARGS", "email:send: 'data' debe ser un objeto.");
      }

      if (!deps.createSiteSettingsStore) {
        throw notConfigured("email:send requiere createSiteSettingsStore inyectado desde el host.");
      }
      const settingsStore = await deps.createSiteSettingsStore(env);
      const settings = await parseEmailSettings(settingsStore as never);
      if (settings.provider.kind === "none") {
        throw capabilityError(
          "EMAIL_BACKEND_NOT_CONFIGURED",
          "El sitio no tiene proveedor de email configurado (panel /admin/settings/email).",
        );
      }
      if (!settings.from) {
        throw capabilityError(
          "EMAIL_FROM_NOT_CONFIGURED",
          "El sitio no tiene remitente configurado (el core inyecta el `from`; configuralo en /admin/settings/email).",
        );
      }
      const template = settings.templates.find((t) => t.id === args.template);
      if (!template) {
        throw capabilityError(
          "EMAIL_TEMPLATE_NOT_APPROVED",
          `La plantilla '${args.template}' no esta aprobada por el dueno del sitio.`,
        );
      }

      const limit = Number(env.PORTALESS_PLUGIN_EMAIL_DAILY_LIMIT) > 0
        ? Number(env.PORTALESS_PLUGIN_EMAIL_DAILY_LIMIT)
        : DEFAULT_DAILY_EMAIL_LIMIT;
      let quota;
      try {
        quota = await createPluginEmailQuotaStore(env);
      } catch (err) {
        // R5: sin backend persistente la cuota no es global -> fail-closed.
        throw capabilityError("EMAIL_QUOTA_BACKEND_UNAVAILABLE", (err as Error)?.message ?? "cuota de email sin backend.");
      }
      const day = utcDay();
      const consumed = await quota.consume(pluginName, day, limit);
      if (!consumed.allowed) {
        throw capabilityError(
          "EMAIL_QUOTA_EXCEEDED",
          `Cuota diaria de email agotada para el plugin '${pluginName}' (${limit}/dia).`,
        );
      }

      const { subject, text } = renderEmailTemplate(template, (args.data ?? {}) as Record<string, unknown>);
      try {
        if (settings.provider.kind === "smtp" && env.__PORTALESS_RUNTIME !== "node") {
          throw capabilityError("EMAIL_SMTP_REQUIRES_NODE", "SMTP directo requiere el runtime self-hosted de Node; usa un webhook en Cloudflare Pages.");
        }
        await sendEmail(settings.provider, { from: settings.from, to: args.to, subject, text });
      } catch (err) {
        const outcomeUnknown = err instanceof EmailSendError && err.deliveryOutcome === "unknown";
        if (outcomeUnknown) {
          const deliveryAttemptId = globalThis.crypto.randomUUID();
          if (deps.emitActivity) {
            await deps.emitActivity(env, {
              kind: "email.delivery.reconciliation_pending",
              actor: "plugin",
              subject: deliveryAttemptId,
              detail: `plugin=${pluginName}; provider=${settings.provider.kind}; quota=${day}:reserved`,
            });
          }
          const error = capabilityError(
            "EMAIL_DELIVERY_UNKNOWN",
            `El proveedor no confirmó si aceptó el correo. No reintentes a ciegas; reconcilia el intento ${deliveryAttemptId} con el proveedor.`,
          );
          (error as CapabilityError & { deliveryAttemptId?: string }).deliveryAttemptId = deliveryAttemptId;
          throw error;
        }

        // A transport rejection is definitive, so return its reservation.
        await quota.release(pluginName, day).catch(() => undefined);
        throw capabilityError("EMAIL_SEND_REJECTED", (err as Error)?.message ?? "el proveedor rechazó el envio.");
      }
      return { sent: true, template: template.id, remainingToday: Math.max(0, limit - consumed.count) };
    },
    // commerce:read -- SOLO LECTURA del catalogo neutral de ofertas (M-20B).
    // Fail-closed: sin ENABLE_COMMERCE o sin store persistente (D1/SQLite) ->
    // NOT_CONFIGURED (el caller lo traduce a 501), nunca un exito contra una
    // base efimera InMemory. Args con allowlist estricta; action default
    // "list_offers". NUNCA expone PII de miembros: solo campos publicos de la
    // oferta y conteos agregados de entitlements vigentes.
    commerceRead: async (payload) => {
      if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        throw capabilityError("INVALID_ARGS", "commerce:read requiere un objeto { action?, slug? }.");
      }
      const args = payload as Record<string, unknown>;
      assertAllowedArgs(args, ["action", "slug"], "commerce:read");
      if (!isCommerceEnabled(env) || !isCommerceStoreConfigured(env)) {
        throw notConfigured(
          "commerce:read requiere ENABLE_COMMERCE activo y un store de commerce persistente configurado (D1/SQLite); commerce_disabled.",
        );
      }
      const action = args.action === undefined ? "list_offers" : args.action;
      if (action !== "list_offers" && action !== "get_offer") {
        throw capabilityError(
          "INVALID_ARGS",
          `commerce:read: action '${String(action)}' no soportada. Use 'list_offers' o 'get_offer'.`,
        );
      }
      const store = await createCommerceStore(env);
      try {
        if (action === "list_offers") {
          const offers = (await store.listOffers({ includeInactive: false })) as CommerceOfferRow[];
          const countsById = (await store.countCurrentEntitlementsByOffer()) as Record<string, number>;
          const activeEntitlementsByOffer: Record<string, number> = {};
          for (const offer of offers) {
            activeEntitlementsByOffer[offer.slug] = countsById[offer.id] ?? 0;
          }
          return {
            offers: offers.map((offer) => publicCommerceOffer(offer)),
            activeOffersCount: offers.length,
            activeEntitlementsByOffer,
          };
        }
        const slug = args.slug;
        if (typeof slug !== "string" || !isValidCommerceSlug(slug)) {
          throw capabilityError("INVALID_ARGS", "commerce:read get_offer requiere { slug: string } valido.");
        }
        const offer = (await store.getOfferBySlug(slug)) as CommerceOfferRow | null;
        if (!offer || !offer.active) {
          throw capabilityError("OFFER_NOT_FOUND", `Oferta '${slug}' no existe o esta inactiva.`);
        }
        return { offer: publicCommerceOffer(offer) };
      } finally {
        await store.close?.();
      }
    },
    // commerce:checkout -- HANDOFF NEUTRAL (M-20B): el plugin solo puede pedir
    // { offerSlug, returnPath? }; el precio, la moneda y la URL de cobro los
    // fija el SITIO (lectura canonica de commerce_offers), nunca el plugin.
    // Cualquier intento de inyectar amount/price/currency/checkoutUrl se
    // RECHAZA con INVALID_ARGS. Devuelve un sobre portaless-commerce-handoff/v1
    // listo para revision humana o de agente; el Core NUNCA procesa el pago.
    commerceCheckout: async (payload) => {
      if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        throw capabilityError("INVALID_ARGS", "commerce:checkout requiere un objeto { offerSlug, returnPath? }.");
      }
      const args = payload as Record<string, unknown>;
      assertAllowedArgs(args, ["offerSlug", "returnPath"], "commerce:checkout");
      if (!isCommerceEnabled(env) || !isCommerceStoreConfigured(env)) {
        throw notConfigured(
          "commerce:checkout requiere ENABLE_COMMERCE activo y un store de commerce persistente configurado (D1/SQLite); commerce_disabled.",
        );
      }
      const offerSlug = args.offerSlug;
      if (typeof offerSlug !== "string" || !isValidCommerceSlug(offerSlug)) {
        throw capabilityError("INVALID_ARGS", "commerce:checkout requiere { offerSlug: string } valido.");
      }
      let returnPath: string | null = null;
      if (args.returnPath !== undefined && args.returnPath !== null) {
        if (!isSafeSameOriginReturnPath(args.returnPath)) {
          throw capabilityError(
            "INVALID_ARGS",
            "commerce:checkout: 'returnPath' debe ser una ruta relativa same-origin (empieza por '/' y no por '//', sin esquema ni host).",
          );
        }
        returnPath = args.returnPath;
      }
      const store = await createCommerceStore(env);
      try {
        const offer = (await store.getOfferBySlug(offerSlug)) as CommerceOfferRow | null;
        if (!offer || !offer.active) {
          throw capabilityError("OFFER_NOT_FOUND", `Oferta '${offerSlug}' no existe o esta inactiva.`);
        }
        // Re-validacion fail-closed de la URL de cobro canonica: aunque se
        // valido al escribirla, se vuelve a verificar aqui (anti-SSRF) antes
        // de entregarla a codigo de terceros.
        const safeCheckoutUrl = validatePublicHttpsUrl(offer.checkoutUrl);
        if (!safeCheckoutUrl) {
          throw capabilityError(
            "UNSAFE_CHECKOUT_URL",
            "La URL de cobro configurada para esta oferta no es https publica segura; el sitio debe corregirla antes de habilitar el checkout.",
          );
        }
        return {
          schema: "portaless-commerce-handoff/v1",
          offerSlug: offer.slug,
          name: offer.name,
          summary: offer.summary,
          kind: offer.kind,
          ...(offer.displayPrice ? { displayPrice: offer.displayPrice } : {}),
          ...(offer.currency ? { currency: offer.currency } : {}),
          ...(offer.billingInterval ? { billingInterval: offer.billingInterval } : {}),
          ...(offer.fulfillmentSummary ? { fulfillmentSummary: offer.fulfillmentSummary } : {}),
          termsUrl: offer.termsUrl ?? null,
          reviewAndCheckoutUrl: safeCheckoutUrl,
          returnPath,
          trustMode: offer.trustMode ?? "optional",
          humanReviewRequired: true,
        };
      } finally {
        await store.close?.();
      }
    },
  };
}

export interface CapabilityBackendSpec {
  id: CapabilityId;
  /** Metodo de CapabilityHostBridge que implementa esta capacidad. */
  method: keyof CapabilityHostBridge;
  /** El metodo recibe (pluginName, payload) en vez de solo (payload). */
  withPlugin: boolean;
}

// Decision registrada (ROADMAP §14.2 item 3): `site:admin` NO se conecta aqui
// mientras no exista un caso de uso concreto y revisado.
//   - site:admin ("modificar configuracion global del sitio") es la capacidad de
//     mayor riesgo; el panel admin con step-up ya cubre la necesidad del dueno,
//     y ningun documento define que operaciones expondria a un plugin. Sin esa
//     definicion, conectarla seria inventar superficie de ataque.
// `email:send` YA se conecta (TASK 5) con el modelo de Delegacion Ciega: el
// plugin solo puede pedir una PLANTILLA aprobada por el dueno (nunca texto
// libre), el `from` lo inyecta el core desde el dominio verificado del sitio, y
// hay cuota diaria por plugin. Ver email-config.ts y plugin-email-quota.ts.
// `commerce:read` / `commerce:checkout` se conectan en M-20B contra los rieles
// neutrales del Core (store en @portaless/trust-storage-adapters/commerce-store,
// compartido con functions/ L5 y mcp-server L4): lectura de ofertas publicas
// sin PII y handoff de checkout donde el precio y la URL de cobro los fija el
// sitio. El Core NUNCA procesa pagos ni integra pasarelas.
// El resto (media:*) sigue sin backend: necesita namespace propio del plugin.

/** Las capacidades que HOY tienen backend real. Una nueva se agrega aqui. */
export const CAPABILITY_BACKENDS: CapabilityBackendSpec[] = [
  { id: "content:read", method: "contentRead", withPlugin: false },
  { id: "content:write", method: "contentWrite", withPlugin: false },
  { id: "storage:read", method: "storageRead", withPlugin: true },
  { id: "storage:write", method: "storageWrite", withPlugin: true },
  { id: "agent:identify", method: "agentIdentify", withPlugin: false },
  { id: "site:identity:read", method: "siteIdentityRead", withPlugin: false },
  { id: "email:send", method: "emailSend", withPlugin: true },
  { id: "commerce:read", method: "commerceRead", withPlugin: false },
  { id: "commerce:checkout", method: "commerceCheckout", withPlugin: false },
];

export function hasCapabilityBackend(id: CapabilityId | string): boolean {
  return CAPABILITY_BACKENDS.some((spec) => spec.id === id);
}

/**
 * Enruta una capacidad al handler real del bridge. Lanza NOT_CONFIGURED si la
 * capacidad esta concedida pero todavia no tiene backend (el caller la traduce
 * a 501). El `pluginName` lo fija el caller desde el token/manifiesto, nunca el
 * body del plugin.
 */
export async function dispatchCapability(
  capability: string,
  args: unknown,
  bridge: CapabilityHostBridge,
  pluginName: string
): Promise<unknown> {
  const spec = CAPABILITY_BACKENDS.find((candidate) => candidate.id === capability);
  if (!spec) {
    throw notConfigured(
      `Capacidad '${capability}' concedida, pero sin backend real conectado en este endpoint todavia.`
    );
  }
  const handler = bridge[spec.method] as ((...callArgs: unknown[]) => Promise<unknown>) | undefined;
  if (!handler) {
    throw notConfigured(`Capacidad '${capability}' concedida, pero su handler no esta configurado.`);
  }
  return spec.withPlugin ? handler(pluginName, args) : handler(args);
}
