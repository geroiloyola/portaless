// M-20B — Capabilities del sandbox commerce:read / commerce:checkout.
//
// Verifica sobre SQLite real (DB migrada a v29):
//   - commerce:read: list_offers (solo activas + conteos agregados de
//     entitlements vigentes) y get_offer; 0 PII (nunca emails, member_id,
//     external_ref, idempotency_key ni token_hash).
//   - commerce:checkout: sobre portaless-commerce-handoff/v1 valido;
//     RECHAZO de amount/price/currency/checkoutUrl inyectados por el plugin
//     (INVALID_ARGS); bloqueo de open redirect en returnPath; bloqueo
//     fail-closed de checkout_url insegura (UNSAFE_CHECKOUT_URL).
//   - fallo cerrado (NOT_CONFIGURED) cuando ENABLE_COMMERCE esta apagado o no
//     hay store persistente configurado.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applySchema } from "../../scripts/setup.mjs";
import { migrateSqlite } from "../../packages/persistence-migrations/src/runner";
import {
  createCapabilityHostBridge,
  dispatchCapability,
  hasCapabilityBackend,
  CAPABILITY_BACKENDS,
} from "../../packages/plugin-sandbox/src/capabilities/capability-backends";
import { createCommerceStore } from "../../functions/_shared/commerce-store.js";
import { InMemoryCapabilityTokenStore } from "../../packages/plugin-sandbox/src/registry/stores/capability-token-store";

// Mock del factory de tokens para poder probar la frontera HTTP real de
// functions/api/internal/capability-bridge.js (mismo patrón que
// capability-bridge-security.test.ts). No afecta a dispatchCapability ni a
// createCapabilityHostBridge, que se importan directo de capability-backends.
const sharedBridgeTokenStore = new InMemoryCapabilityTokenStore();
vi.mock("@portaless/plugin-sandbox/capability-token-store-factory", () => ({
  createCapabilityTokenStore: vi.fn(async () => sharedBridgeTokenStore),
}));

import {
  onRequestPost as bridgeOnRequestPost,
  httpStatusForBridgeError,
} from "../../functions/api/internal/capability-bridge.js";

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

async function tempEnv(extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "portaless-commerce-sandbox-"));
  cleanup.push(dir);
  const dbPath = join(dir, "portaless.db");
  await applySchema(dbPath, { quiet: true });
  await migrateSqlite(dbPath);
  return {
    env: {
      ENABLE_COMMERCE: "true",
      PORTALESS_SQLITE_PATH: dbPath,
      ...extra,
    } as Record<string, any>,
    dbPath,
  };
}

async function seedOffer(env: Record<string, any>, overrides: Record<string, unknown> = {}) {
  const store = await createCommerceStore(env);
  const now = new Date().toISOString();
  const offer = await store.createOffer({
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
    fulfillmentSummary: "Acceso inmediato a artículos exclusivos.",
    trustMode: "optional",
    active: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
  await store.close?.();
  return offer;
}

async function seedEntitlement(env: Record<string, any>, overrides: Record<string, unknown> = {}) {
  const store = await createCommerceStore(env);
  const now = new Date().toISOString();
  const existing = await store.getMemberByEmail("lector@example.com");
  if (!existing) {
    await store.createMember({
      id: "member_1",
      email: "lector@example.com",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  }
  const ent = await store.createEntitlement({
    id: "ent_1",
    memberId: "member_1",
    offerId: "offer_pro",
    grantSource: "api_key:test",
    externalRef: "ext-secret-123",
    idempotencyKey: "idem-secret-1",
    status: "active",
    currentPeriodEnd: new Date(Date.now() + 30 * 86400_000).toISOString(),
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
  await store.close?.();
  return ent;
}

function bridgeFor(env: Record<string, any>) {
  return createCapabilityHostBridge(env);
}

describe("CAPABILITY_BACKENDS registra commerce:read y commerce:checkout", () => {
  it("tienen backend real (ya no 501); media:*/site:admin siguen sin backend", () => {
    expect(hasCapabilityBackend("commerce:read")).toBe(true);
    expect(hasCapabilityBackend("commerce:checkout")).toBe(true);
    expect(hasCapabilityBackend("site:identity:read")).toBe(true);
    expect(hasCapabilityBackend("media:read")).toBe(false);
    expect(hasCapabilityBackend("media:write")).toBe(false);
    expect(hasCapabilityBackend("site:admin")).toBe(false);
    expect(CAPABILITY_BACKENDS.map((b) => b.id).sort()).toEqual([
      "agent:identify",
      "commerce:checkout",
      "commerce:read",
      "content:read",
      "content:write",
      "email:send",
      "site:identity:read",
      "storage:read",
      "storage:write",
    ]);
  });
});

describe("commerce:read", () => {
  it("list_offers devuelve solo ofertas activas con conteos agregados y 0 PII", async () => {
    const { env } = await tempEnv();
    await seedOffer(env);
    await seedOffer(env, {
      id: "offer_inactive",
      slug: "inactiva",
      name: "Oferta inactiva",
      active: 0,
    });
    await seedEntitlement(env); // 1 vigente para offer_pro
    // Un entitlement vencido NO cuenta como vigente.
    await seedEntitlement(env, {
      id: "ent_expired",
      idempotencyKey: "idem-expired",
      currentPeriodEnd: new Date(Date.now() - 86400_000).toISOString(),
    });

    const bridge = bridgeFor(env);
    const result = (await dispatchCapability("commerce:read", { action: "list_offers" }, bridge, "plugin-x")) as any;

    expect(result.activeOffersCount).toBe(1);
    expect(result.offers).toHaveLength(1);
    const offer = result.offers[0];
    expect(offer.slug).toBe("pro");
    expect(offer.name).toBe("Membresía Pro");
    expect(offer.kind).toBe("subscription");
    expect(offer.displayPrice).toBe("9.99");
    expect(offer.currency).toBe("USD");
    expect(offer.billingInterval).toBe("month");
    expect(offer.fulfillmentSummary).toBe("Acceso inmediato a artículos exclusivos.");
    expect(offer.termsUrl).toBe("https://example.com/terminos");
    expect(offer.reviewAndCheckoutUrl).toBe("https://pagos.example.com/comprar/pro");
    expect(offer.trustMode).toBe("optional");
    expect(result.activeEntitlementsByOffer).toEqual({ pro: 1 });

    // REGLA DE PRIVACIDAD: el payload no contiene NINGUN dato de miembros.
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("lector@example.com");
    expect(serialized).not.toContain("member_1");
    expect(serialized).not.toContain("ext-secret-123");
    expect(serialized).not.toContain("idem-secret-1");
    expect(serialized).not.toContain("token_hash");
    expect(serialized).not.toContain("externalRef");
    expect(serialized).not.toContain("idempotencyKey");
    expect(serialized).not.toContain("memberId");
  });

  it("action por defecto es list_offers", async () => {
    const { env } = await tempEnv();
    await seedOffer(env);
    const bridge = bridgeFor(env);
    const result = (await dispatchCapability("commerce:read", {}, bridge, "plugin-x")) as any;
    expect(result.activeOffersCount).toBe(1);
  });

  it("get_offer devuelve el detalle publico; 404 logico (OFFER_NOT_FOUND) si no existe o esta inactiva", async () => {
    const { env } = await tempEnv();
    await seedOffer(env);
    await seedOffer(env, { id: "offer_inactive", slug: "inactiva", active: 0 });
    const bridge = bridgeFor(env);

    const found = (await dispatchCapability("commerce:read", { action: "get_offer", slug: "pro" }, bridge, "plugin-x")) as any;
    expect(found.offer.slug).toBe("pro");
    expect(found.offer.reviewAndCheckoutUrl).toBe("https://pagos.example.com/comprar/pro");

    await expect(
      dispatchCapability("commerce:read", { action: "get_offer", slug: "nope" }, bridge, "plugin-x")
    ).rejects.toMatchObject({ code: "OFFER_NOT_FOUND" });
    await expect(
      dispatchCapability("commerce:read", { action: "get_offer", slug: "inactiva" }, bridge, "plugin-x")
    ).rejects.toMatchObject({ code: "OFFER_NOT_FOUND" });
  });

  it("rechaza actions desconocidas, slugs invalidos y campos no permitidos (INVALID_ARGS)", async () => {
    const { env } = await tempEnv();
    await seedOffer(env);
    const bridge = bridgeFor(env);

    await expect(
      dispatchCapability("commerce:read", { action: "list_members" }, bridge, "plugin-x")
    ).rejects.toMatchObject({ code: "INVALID_ARGS" });
    await expect(
      dispatchCapability("commerce:read", { action: "get_offer", slug: "../admin" }, bridge, "plugin-x")
    ).rejects.toMatchObject({ code: "INVALID_ARGS" });
    await expect(
      dispatchCapability("commerce:read", { action: "get_offer" }, bridge, "plugin-x")
    ).rejects.toMatchObject({ code: "INVALID_ARGS" });
    // Intento de colar campos de miembro: se RECHAZA, no se ignora.
    await expect(
      dispatchCapability("commerce:read", { action: "list_offers", email: "lector@example.com" }, bridge, "plugin-x")
    ).rejects.toMatchObject({ code: "INVALID_ARGS" });
    await expect(
      dispatchCapability("commerce:read", { includeInactive: true }, bridge, "plugin-x")
    ).rejects.toMatchObject({ code: "INVALID_ARGS" });
  });

  it("fail-closed: NOT_CONFIGURED si ENABLE_COMMERCE esta apagado o no hay store persistente", async () => {
    const { env } = await tempEnv({ ENABLE_COMMERCE: "false" });
    await seedOffer(env);
    const bridge = bridgeFor(env);
    await expect(dispatchCapability("commerce:read", {}, bridge, "plugin-x")).rejects.toMatchObject({
      code: "NOT_CONFIGURED",
    });

    // Sin DB ni PORTALESS_SQLITE_PATH: createCommerceStore caer*a a InMemory,
    // pero la capability debe fallar cerrado antes de operar contra ella.
    const noStoreBridge = createCapabilityHostBridge({ ENABLE_COMMERCE: "true" });
    await expect(dispatchCapability("commerce:read", {}, noStoreBridge, "plugin-x")).rejects.toMatchObject({
      code: "NOT_CONFIGURED",
    });
  });
});

describe("commerce:checkout", () => {
  it("devuelve un sobre portaless-commerce-handoff/v1 valido con returnPath same-origin", async () => {
    const { env } = await tempEnv();
    await seedOffer(env);
    const bridge = bridgeFor(env);

    const handoff = (await dispatchCapability(
      "commerce:checkout",
      { offerSlug: "pro", returnPath: "/blog/articulo-pago/" },
      bridge,
      "plugin-x"
    )) as any;

    expect(handoff.schema).toBe("portaless-commerce-handoff/v1");
    expect(handoff.offerSlug).toBe("pro");
    expect(handoff.name).toBe("Membresía Pro");
    expect(handoff.summary).toBe("Acceso a todos los artículos exclusivos.");
    expect(handoff.kind).toBe("subscription");
    expect(handoff.displayPrice).toBe("9.99");
    expect(handoff.currency).toBe("USD");
    expect(handoff.billingInterval).toBe("month");
    expect(handoff.fulfillmentSummary).toBe("Acceso inmediato a artículos exclusivos.");
    expect(handoff.termsUrl).toBe("https://example.com/terminos");
    expect(handoff.reviewAndCheckoutUrl).toBe("https://pagos.example.com/comprar/pro");
    expect(handoff.returnPath).toBe("/blog/articulo-pago/");
    expect(handoff.trustMode).toBe("optional");
    expect(handoff.humanReviewRequired).toBe(true);
  });

  it("returnPath opcional: null cuando se omite", async () => {
    const { env } = await tempEnv();
    await seedOffer(env);
    const bridge = bridgeFor(env);
    const handoff = (await dispatchCapability("commerce:checkout", { offerSlug: "pro" }, bridge, "plugin-x")) as any;
    expect(handoff.returnPath).toBeNull();
  });

  it("RECHAZA amount/price/currency/checkoutUrl inyectados por el plugin (INVALID_ARGS)", async () => {
    const { env } = await tempEnv();
    await seedOffer(env);
    const bridge = bridgeFor(env);

    for (const malicious of [
      { offerSlug: "pro", amount: 0.01 },
      { offerSlug: "pro", price: "0.01" },
      { offerSlug: "pro", currency: "CLP" },
      { offerSlug: "pro", checkoutUrl: "https://atacante.example/robar" },
      { offerSlug: "pro", displayPrice: "0.00" },
      { offerSlug: "pro", reviewAndCheckoutUrl: "https://atacante.example/robar" },
    ]) {
      await expect(dispatchCapability("commerce:checkout", malicious, bridge, "plugin-x")).rejects.toMatchObject({
        code: "INVALID_ARGS",
      });
    }
  });

  it("bloquea open redirect en returnPath (//host, esquema, backslash, absoluta)", async () => {
    const { env } = await tempEnv();
    await seedOffer(env);
    const bridge = bridgeFor(env);

    for (const badReturnPath of [
      "//atacante.example/robar",
      "https://atacante.example/robar",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "/\\atacante.example/robar",
      "https:/atacante.example",
      "",
      "sin-barra-inicial",
    ]) {
      await expect(
        dispatchCapability("commerce:checkout", { offerSlug: "pro", returnPath: badReturnPath }, bridge, "plugin-x")
      ).rejects.toMatchObject({ code: "INVALID_ARGS" });
    }

    // Rutas same-origin legitimas SI pasan.
    for (const good of ["/", "/blog/", "/blog/articulo?utm=1", "/gracias#ok"]) {
      const handoff = (await dispatchCapability(
        "commerce:checkout",
        { offerSlug: "pro", returnPath: good },
        bridge,
        "plugin-x"
      )) as any;
      expect(handoff.returnPath).toBe(good);
    }
  });

  it("fail-closed si la checkout_url canonica de la oferta es insegura (UNSAFE_CHECKOUT_URL)", async () => {
    const { env } = await tempEnv();
    // Seed DIRECTO en el store (bypass de la validacion de la API) con una URL
    // insegura: simula una DB manipulada o un schema viejo.
    await seedOffer(env, { checkoutUrl: "http://192.168.1.1/robar" });
    const bridge = bridgeFor(env);
    await expect(dispatchCapability("commerce:checkout", { offerSlug: "pro" }, bridge, "plugin-x")).rejects.toMatchObject({
      code: "UNSAFE_CHECKOUT_URL",
    });
  });

  it("OFFER_NOT_FOUND si la oferta no existe o esta inactiva; NOT_CONFIGURED si commerce apagado", async () => {
    const { env } = await tempEnv();
    await seedOffer(env, { id: "offer_inactive", slug: "inactiva", active: 0 });
    const bridge = bridgeFor(env);
    await expect(dispatchCapability("commerce:checkout", { offerSlug: "nope" }, bridge, "plugin-x")).rejects.toMatchObject({
      code: "OFFER_NOT_FOUND",
    });
    await expect(dispatchCapability("commerce:checkout", { offerSlug: "inactiva" }, bridge, "plugin-x")).rejects.toMatchObject({
      code: "OFFER_NOT_FOUND",
    });

    const offEnv = { ...env, ENABLE_COMMERCE: "false" };
    const offBridge = bridgeFor(offEnv);
    await expect(dispatchCapability("commerce:checkout", { offerSlug: "pro" }, offBridge, "plugin-x")).rejects.toMatchObject({
      code: "NOT_CONFIGURED",
    });
  });
});

describe("v2.4.1 — capability-bridge HTTP: UNSAFE_CHECKOUT_URL mapea a 422 (no 500)", () => {
  it("httpStatusForBridgeError: mapeo de códigos a status HTTP", () => {
    expect(httpStatusForBridgeError("UNSAFE_CHECKOUT_URL")).toBe(422);
    expect(httpStatusForBridgeError("INVALID_ARGS")).toBe(400);
    expect(httpStatusForBridgeError("OFFER_NOT_FOUND")).toBe(404);
    expect(httpStatusForBridgeError("NOT_CONFIGURED")).toBe(501);
    expect(httpStatusForBridgeError("PRIVATE_CONTENT_ACCESS_DENIED")).toBe(403);
    expect(httpStatusForBridgeError("EMAIL_QUOTA_EXCEEDED")).toBe(429);
    expect(httpStatusForBridgeError("EMAIL_SEND_FAILED")).toBe(502);
    expect(httpStatusForBridgeError("CODIGO_INEXISTENTE")).toBe(500);
    expect(httpStatusForBridgeError(undefined)).toBe(500);
  });

  it("frontera HTTP real: commerce:checkout con checkout_url insegura responde 422 con el código", async () => {
    const { env } = await tempEnv();
    // Seed directo en el store (bypass de la validación de la API) con URL insegura.
    await seedOffer(env, { checkoutUrl: "http://192.168.1.1/robar" });
    await sharedBridgeTokenStore.issue("pless_commerce_422", "plugin-x", ["commerce:checkout"]);

    const res = await bridgeOnRequestPost({
      request: {
        headers: new Headers({ Authorization: "Bearer pless_commerce_422" }),
        json: async () => ({ capability: "commerce:checkout", args: { offerSlug: "pro" } }),
      },
      env,
    } as any);
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.code).toBe("UNSAFE_CHECKOUT_URL");
    expect(typeof body.error).toBe("string");
  });

  it("frontera HTTP real: el mismo flujo con checkout_url segura sigue respondiendo 200", async () => {
    const { env } = await tempEnv();
    await seedOffer(env); // checkoutUrl https://pagos.example.com/comprar/pro
    await sharedBridgeTokenStore.issue("pless_commerce_200", "plugin-x", ["commerce:checkout"]);

    const res = await bridgeOnRequestPost({
      request: {
        headers: new Headers({ Authorization: "Bearer pless_commerce_200" }),
        json: async () => ({ capability: "commerce:checkout", args: { offerSlug: "pro" } }),
      },
      env,
    } as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result.schema).toBe("portaless-commerce-handoff/v1");
  });
});
