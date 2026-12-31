// M-20B — Tools MCP "Agent-First Commerce" (commerce_get_catalog,
// commerce_inspect_offer, commerce_check_entitlement).
//
// Invoca los handlers registrados por registerCommerceTools sobre un
// McpServer fake (patron de mcp-tools-per-invocation.test.ts) con SQLite real
// (DB migrada a v29) y verifica:
//   - commerce_get_catalog: documento portaless-commerce-catalog/v1 con
//     ofertas + unlocks (solo slug/titulo/teaser, 0 bytes de cuerpo pago) +
//     agentProtocol; commerce_disabled fail-closed si ENABLE_COMMERCE apagado.
//   - commerce_inspect_offer: ficha completa + humanReviewRequired: true +
//     unlocks sin cuerpo; offer_not_found / invalid_slug.
//   - commerce_check_entitlement: exige la capacidad commerce:read concedida
//     al agente (CapabilityDeniedError sin ella); devuelve solo
//     { active, status, offerSlug, currentPeriodEnd, trustReceipt? } sin PII.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applySchema } from "../../scripts/setup.mjs";
import { migrateSqlite } from "../../packages/persistence-migrations/src/runner";
import { registerCommerceTools } from "../../packages/mcp-server/src/tools/commerce";
import { InMemoryPermissionStore } from "../../packages/permissions/src/permission-store";
import { InMemoryUsageLedgerStore } from "@verared/trust-layer/ledger";
import { CapabilityDeniedError } from "../../packages/mcp-server/src/permissions/require-capability";
import type { AuditLogEntry, AuditLogStore } from "../../packages/mcp-server/src/audit/types";
import { createCommerceStore } from "../../functions/_shared/commerce-store.js";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";

const PAID_BODY_CANARY = "CANARY-PAGO-BODY-MCP-9f27";
const AGENT = { key: "ed25519:agente-commerce-test", displayName: "Agente Commerce Test" };

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

type ToolHandler = (args: Record<string, unknown>, extra?: unknown) => Promise<unknown>;

function fakeMcpServer() {
  const tools = new Map<string, ToolHandler>();
  const server = {
    registerTool: (name: string, _config: unknown, handler: ToolHandler) => {
      tools.set(name, handler);
      return {};
    },
  };
  return { server: server as never, tools };
}

function fakeAuditLog() {
  const entries: AuditLogEntry[] = [];
  const store: AuditLogStore = {
    append: async (entry) => {
      entries.push(entry);
    },
    list: async () => entries,
  };
  return { store, entries };
}

async function tempEnv(extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "portaless-mcp-commerce-"));
  cleanup.push(dir);
  const dbPath = join(dir, "portaless.db");
  await applySchema(dbPath, { quiet: true });
  await migrateSqlite(dbPath);
  return {
    env: {
      ENABLE_COMMERCE: "true",
      PORTALESS_SQLITE_PATH: dbPath,
      PORTALESS_SITE_NAME: "Sitio MCP de prueba",
      PORTALESS_PUBLIC_URL: "https://sitio.example",
      ...extra,
    } as Record<string, any>,
    dbPath,
  };
}

async function seedCommerce(env: Record<string, any>) {
  const store = await createCommerceStore(env);
  const now = new Date().toISOString();
  await store.createOffer({
    id: "offer_pro",
    slug: "pro",
    name: "Membresía Pro",
    summary: "Acceso a todos los artículos exclusivos.",
    kind: "subscription",
    displayPrice: "9.99",
    currency: "USD",
    billingInterval: "month",
    checkoutUrl: "https://pagos.example.com/comprar/pro",
    termsUrl: "https://example.com/terminos",
    fulfillmentSummary: "Acceso inmediato a artículos exclusivos y archivo completo.",
    trustMode: "optional",
    active: 1,
    createdAt: now,
    updatedAt: now,
  });
  await store.createMember({
    id: "member_1",
    email: "lector@example.com",
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  await store.createEntitlement({
    id: "ent_1",
    memberId: "member_1",
    offerId: "offer_pro",
    grantSource: "api_key:test",
    externalRef: "ext-secret-123",
    idempotencyKey: "idem-secret-1",
    status: "active",
    currentPeriodEnd: new Date(Date.now() + 30 * 86400_000).toISOString(),
    trustReceiptJson: JSON.stringify({
      schema: "portaless-commerce-receipt/v1",
      entitlementId: "ent_1",
      offerSlug: "pro",
      status: "active",
      verification: "hash-only",
      payloadSha256: "ab".repeat(32),
    }),
    createdAt: now,
    updatedAt: now,
  });
  await store.close?.();

  // Publicacion paga con cuerpo secreto: los unlocks solo deben exponer teaser.
  const pubStore = await createPublicationsStore(env);
  await pubStore!.create({
    slug: "articulo-pago",
    title: "Artículo pago",
    description: "Descripción pública.",
    body: PAID_BODY_CANARY,
    flairs: [],
    status: "published",
    lang: "es",
    pubDate: new Date(Date.now() - 60_000).toISOString(),
    access: "paid",
    offerSlug: "pro",
    teaser: "Teaser público del artículo pago.",
    updatedAt: now,
    updatedBy: "admin",
  } as any);
  pubStore!.db?.close?.();
}

function setupTools(env: Record<string, any>, permissionStore = new InMemoryPermissionStore()) {
  const { server, tools } = fakeMcpServer();
  const { store: auditLog, entries } = fakeAuditLog();
  registerCommerceTools(server, {
    permissionStore,
    auditLog,
    usageLedger: new InMemoryUsageLedgerStore(),
    resolveAgent: async () => AGENT,
    env,
  });
  return { tools, entries, permissionStore };
}

function parseToolResult(result: unknown): any {
  const content = (result as { content: Array<{ text: string }> }).content;
  return JSON.parse(content[0].text);
}

describe("commerce_get_catalog", () => {
  it("devuelve el documento portaless-commerce-catalog/v1 con ofertas, unlocks y agentProtocol", async () => {
    const { env } = await tempEnv();
    await seedCommerce(env);
    const { tools, entries } = setupTools(env);

    const result = await tools.get("commerce_get_catalog")!({});
    const catalog = parseToolResult(result);

    expect(catalog.schema).toBe("portaless-commerce-catalog/v1");
    expect(catalog.site.name).toBe("Sitio MCP de prueba");
    expect(catalog.site.url).toBe("https://sitio.example");
    expect(catalog.trust.layerMode).toBe("optional");
    // El caller MCP esta autenticado por invocacion; se declara via MCP.
    expect(catalog.trust.agentTrust.authenticated).toBe(true);
    expect(catalog.trust.agentTrust.via).toBe("mcp");
    expect(catalog.offers).toHaveLength(1);
    const offer = catalog.offers[0];
    expect(offer.slug).toBe("pro");
    expect(offer.displayPrice).toBe("9.99");
    expect(offer.currency).toBe("USD");
    expect(offer.reviewAndCheckoutUrl).toBe("https://pagos.example.com/comprar/pro");
    expect(offer.fulfillmentSummary).toBe("Acceso inmediato a artículos exclusivos y archivo completo.");
    // Unlock del articulo pago: solo metadatos publicos, NUNCA el cuerpo.
    expect(offer.unlocks).toHaveLength(1);
    expect(offer.unlocks[0]).toMatchObject({
      slug: "articulo-pago",
      title: "Artículo pago",
      teaser: "Teaser público del artículo pago.",
      url: "/blog/articulo-pago/",
    });
    expect(JSON.stringify(catalog)).not.toContain(PAID_BODY_CANARY);

    expect(catalog.agentProtocol.humanReviewRequired).toBe(true);
    expect(catalog.agentProtocol.directPurchaseNote).toContain("no procesa tarjetas");
    expect(catalog.agentProtocol.entitlementGrantEndpoint).toBe("/api/v1/commerce/entitlements");

    // Auditoria: la invocacion quedo registrada.
    expect(entries.some((e) => e.toolName === "commerce_get_catalog" && e.outcome === "success")).toBe(true);
  });

  it("fail-closed commerce_disabled si ENABLE_COMMERCE esta apagado o no hay store", async () => {
    const { env } = await tempEnv({ ENABLE_COMMERCE: "false" });
    await seedCommerce(env);
    const { tools } = setupTools(env);
    await expect(tools.get("commerce_get_catalog")!({})).rejects.toMatchObject({ code: "commerce_disabled" });

    const noStore = setupTools({ ENABLE_COMMERCE: "true" });
    await expect(noStore.tools.get("commerce_get_catalog")!({})).rejects.toMatchObject({ code: "commerce_disabled" });
  });
});

describe("commerce_inspect_offer", () => {
  it("devuelve la ficha completa + unlocks sin cuerpo + humanReviewRequired", async () => {
    const { env } = await tempEnv();
    await seedCommerce(env);
    const { tools } = setupTools(env);

    const result = await tools.get("commerce_inspect_offer")!({ slug: "pro" });
    const inspection = parseToolResult(result);

    expect(inspection.offer.slug).toBe("pro");
    expect(inspection.offer.name).toBe("Membresía Pro");
    expect(inspection.offer.summary).toBe("Acceso a todos los artículos exclusivos.");
    expect(inspection.offer.displayPrice).toBe("9.99");
    expect(inspection.offer.currency).toBe("USD");
    expect(inspection.offer.billingInterval).toBe("month");
    expect(inspection.offer.fulfillmentSummary).toBe("Acceso inmediato a artículos exclusivos y archivo completo.");
    expect(inspection.offer.termsUrl).toBe("https://example.com/terminos");
    expect(inspection.offer.reviewAndCheckoutUrl).toBe("https://pagos.example.com/comprar/pro");
    expect(inspection.offer.trustMode).toBe("optional");
    expect(inspection.humanReviewRequired).toBe(true);
    expect(inspection.directPurchaseNote).toContain("no procesa tarjetas");

    expect(inspection.unlocks).toHaveLength(1);
    expect(inspection.unlocks[0]).toMatchObject({
      slug: "articulo-pago",
      title: "Artículo pago",
      teaser: "Teaser público del artículo pago.",
      url: "/blog/articulo-pago/",
    });
    // 0 bytes de cuerpo pago en toda la respuesta.
    expect(JSON.stringify(inspection)).not.toContain(PAID_BODY_CANARY);
    expect(JSON.stringify(inspection)).not.toContain("body");
  });

  it("offer_not_found para oferta inexistente/inactiva e invalid_slug para slugs invalidos", async () => {
    const { env } = await tempEnv();
    await seedCommerce(env);
    const { tools } = setupTools(env);
    const inspect = tools.get("commerce_inspect_offer")!;

    await expect(inspect({ slug: "nope" })).rejects.toMatchObject({ code: "offer_not_found" });
    await expect(inspect({ slug: "../admin" })).rejects.toMatchObject({ code: "invalid_slug" });
  });

  it("fail-closed commerce_disabled si ENABLE_COMMERCE esta apagado", async () => {
    const { env } = await tempEnv({ ENABLE_COMMERCE: "0" });
    const { tools } = setupTools(env);
    await expect(tools.get("commerce_inspect_offer")!({ slug: "pro" })).rejects.toMatchObject({
      code: "commerce_disabled",
    });
  });
});

describe("commerce_check_entitlement", () => {
  it("sin la capacidad commerce:read concedida falla con CapabilityDeniedError", async () => {
    const { env } = await tempEnv();
    await seedCommerce(env);
    const { tools } = setupTools(env); // permissionStore vacio: sin grants
    await expect(
      tools.get("commerce_check_entitlement")!({ email: "lector@example.com", offerSlug: "pro" })
    ).rejects.toBeInstanceOf(CapabilityDeniedError);
  });

  it("con commerce:read concedida devuelve solo { active, status, offerSlug, currentPeriodEnd, trustReceipt? }", async () => {
    const { env } = await tempEnv();
    await seedCommerce(env);
    const permissionStore = new InMemoryPermissionStore();
    await permissionStore.setGrant({
      subject: { type: "agent", id: AGENT.key, displayName: AGENT.displayName },
      capabilityId: "commerce:read",
      granted: true,
      grantedBy: "test-seed",
    });
    const { tools, entries } = setupTools(env, permissionStore);

    const result = await tools.get("commerce_check_entitlement")!({
      email: "Lector@Example.com", // se normaliza a minusculas
      offerSlug: "pro",
    });
    const check = parseToolResult(result);

    expect(check.active).toBe(true);
    expect(check.status).toBe("active");
    expect(check.offerSlug).toBe("pro");
    expect(check.currentPeriodEnd).toBeTruthy();
    expect(check.trustReceipt?.schema).toBe("portaless-commerce-receipt/v1");

    // Sin PII extra: ni email, ni member_id, ni external_ref, ni idempotency_key.
    const serialized = JSON.stringify(check);
    expect(serialized).not.toContain("lector@example.com");
    expect(serialized).not.toContain("member_1");
    expect(serialized).not.toContain("ext-secret-123");
    expect(serialized).not.toContain("idem-secret-1");
    expect(check.memberId).toBeUndefined();
    expect(check.externalRef).toBeUndefined();
    expect(check.idempotencyKey).toBeUndefined();
    expect(check.email).toBeUndefined();

    expect(entries.some((e) => e.toolName === "commerce_check_entitlement" && e.outcome === "success")).toBe(true);
  });

  it("lector sin entitlement devuelve active:false status:none", async () => {
    const { env } = await tempEnv();
    await seedCommerce(env);
    const permissionStore = new InMemoryPermissionStore();
    await permissionStore.setGrant({
      subject: { type: "agent", id: AGENT.key, displayName: AGENT.displayName },
      capabilityId: "commerce:read",
      granted: true,
      grantedBy: "test-seed",
    });
    const { tools } = setupTools(env, permissionStore);

    const result = await tools.get("commerce_check_entitlement")!({
      email: "nadie@example.com",
      offerSlug: "pro",
    });
    const check = parseToolResult(result);
    expect(check).toMatchObject({ active: false, status: "none", offerSlug: "pro" });
  });

  it("entitlement vencido no cuenta como activo (fail-closed)", async () => {
    const { env } = await tempEnv();
    await seedCommerce(env);
    // Vencer el entitlement sembrado.
    const store = await createCommerceStore(env);
    await store.updateEntitlement("ent_1", { currentPeriodEnd: new Date(Date.now() - 86400_000).toISOString() });
    await store.close?.();

    const permissionStore = new InMemoryPermissionStore();
    await permissionStore.setGrant({
      subject: { type: "agent", id: AGENT.key, displayName: AGENT.displayName },
      capabilityId: "commerce:read",
      granted: true,
      grantedBy: "test-seed",
    });
    const { tools } = setupTools(env, permissionStore);

    const result = await tools.get("commerce_check_entitlement")!({
      email: "lector@example.com",
      offerSlug: "pro",
    });
    const check = parseToolResult(result);
    expect(check.active).toBe(false);
    expect(check.status).toBe("active"); // el estado crudo se informa; active manda
  });

  it("fail-closed commerce_disabled si ENABLE_COMMERCE esta apagado (antes que el scope)", async () => {
    const { env } = await tempEnv({ ENABLE_COMMERCE: "false" });
    const { tools } = setupTools(env);
    await expect(
      tools.get("commerce_check_entitlement")!({ email: "lector@example.com", offerSlug: "pro" })
    ).rejects.toMatchObject({ code: "commerce_disabled" });
  });
});
