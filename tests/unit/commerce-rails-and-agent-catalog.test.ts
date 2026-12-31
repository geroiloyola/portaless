// M-20A — Rieles transaccionales neutrales + catalogo agent-first (Modo Nodo).
//
// Cubre sobre SQLite real (archivo temporal):
//   - store commerce sobre una DB migrada a v29,
//   - CRUD de ofertas via API (API keys pk_live_* con scopes commerce:*),
//   - validacion estricta de checkout_url (javascript:, data:, IPs privadas),
//   - Idempotency-Key (re-envio 200 idempotente + conflicto 409),
//   - revocacion de entitlements,
//   - flujo completo magic link -> cookie HttpOnly -> GET /api/commerce/content/:slug
//     (401 / 403 con checkoutUrl / 200 con Cache-Control: private, no-store),
//   - Trust Layer opcional (off / optional con trustReceipt / required con WBA),
//   - contrato JSON de GET /.well-known/portaless-commerce.json,
//   - gate ENABLE_COMMERCE (404 commerce_disabled fail-closed).

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openSqlite } from "../../packages/sqlite-driver/src/open";
import { applySchema } from "../../scripts/setup.mjs";
import { migrateSqlite } from "../../packages/persistence-migrations/src/runner";
import { createApiKeyRecord, createApiKeysStore } from "../../functions/_shared/api-keys.js";
import {
  createCommerceStore,
  hashCommerceToken,
  isEntitlementCurrent,
  validatePublicHttpsUrl,
} from "../../functions/_shared/commerce-store.js";

// F-17: inyección determinista de la carrera de concurrencia sobre SQLite real.
// Cuando env.__TEST_RACE_IDEMPOTENCY_KEY está presente, el store que recibe el
// endpoint envuelve createEntitlement: ANTES del INSERT propio, una segunda
// conexión sobre el MISMO archivo SQLite inserta la misma Idempotency-Key (el
// "otro request" que ganó la carrera). Así el INSERT del endpoint viola el
// UNIQUE real y ejercita el catch de duplicate_idempotency_key de punta a punta.
vi.mock("../../functions/_shared/commerce-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../functions/_shared/commerce-store.js")>();
  return {
    ...actual,
    createCommerceStore: async (env: any) => {
      const store = await actual.createCommerceStore(env);
      const raceKey = env?.__TEST_RACE_IDEMPOTENCY_KEY;
      if (typeof raceKey === "string" && raceKey.length > 0) {
        const rivalPatch = env?.__TEST_RACE_RIVAL_PATCH ?? {};
        const original = store.createEntitlement.bind(store);
        store.createEntitlement = async (record: any) => {
          if (record?.idempotencyKey === raceKey) {
            const rival = await actual.createCommerceStore(env);
            try {
              await rival.createEntitlement({ ...record, ...rivalPatch, id: "ent_rival_race" });
            } finally {
              await rival.close?.();
            }
          }
          return original(record);
        };
      }
      return store;
    },
  };
});
import { buildCommerceCatalog, COMMERCE_CATALOG_SCHEMA } from "../../functions/_shared/commerce-catalog.js";
import { canonicalJsonStable, issueTrustReceipt, resolveCommerceTrustMode } from "../../functions/_shared/commerce-trust.js";
import { onRequestGet as offersGet, onRequestPost as offersPost } from "../../functions/api/v1/commerce/offers.js";
import { onRequestPut as offerPut } from "../../functions/api/v1/commerce/offers/[slug].js";
import { onRequestGet as entitlementsGet, onRequestPost as entitlementsPost } from "../../functions/api/v1/commerce/entitlements.js";
import { onRequestDelete as entitlementDelete } from "../../functions/api/v1/commerce/entitlements/[id].js";
import { onRequestGet as catalogGet } from "../../functions/.well-known/portaless-commerce.json.js";
import { onRequestPost as magicLinkPost } from "../../functions/api/commerce/auth/magic-link.js";
import { onRequestGet as verifyGet, MEMBER_SESSION_COOKIE } from "../../functions/api/commerce/auth/verify.js";
import { onRequestPost as logoutPost } from "../../functions/api/commerce/auth/logout.js";
import { onRequestGet as contentGet } from "../../functions/api/commerce/content/[slug].js";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

const PAID_BODY_CANARY = "CANARY-PAGO-BODY-9f27";

async function tempEnv(extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "portaless-commerce-"));
  cleanup.push(dir);
  const dbPath = join(dir, "portaless.db");
  await applySchema(dbPath, { quiet: true });
  await migrateSqlite(dbPath);
  return {
    env: {
      ENABLE_COMMERCE: "true",
      PORTALESS_SQLITE_PATH: dbPath,
      PORTALESS_SITE_NAME: "Sitio de prueba",
      ...extra,
    } as Record<string, any>,
    dbPath,
    dir,
  };
}

async function makeApiKey(env: Record<string, any>, scopes: string[]) {
  const store = await createApiKeysStore(env);
  const created = await createApiKeyRecord(store, { name: "test commerce", scopes });
  if (!created.ok) throw new Error(`no se pudo crear API key: ${created.error}`);
  return created.token as string;
}

function authedRequest(url: string, token: string, init: RequestInit = {}) {
  return new Request(url, {
    ...init,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  });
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
    fulfillmentSummary: "Acceso inmediato a artículos exclusivos y archivo completo.",
    trustMode: "optional",
    active: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
  await store.close?.();
  return offer;
}

async function seedPaidPublication(env: Record<string, any>) {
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
    updatedAt: new Date().toISOString(),
    updatedBy: "admin",
  } as any);
  pubStore!.db?.close?.();
}

describe("commerce store sobre DB migrada a v29 (SQLite real)", () => {
  it("las 4 tablas existen y el store opera ofertas/miembros/entitlements/sesiones", async () => {
    const { env, dbPath } = await tempEnv();
    const db = await openSqlite(dbPath);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'commerce_%'").all().map((r: any) => r.name);
    expect(tables.sort()).toEqual([
      "commerce_entitlements",
      "commerce_member_sessions",
      "commerce_members",
      "commerce_offers",
    ]);
    const pubCols = db.prepare("PRAGMA table_info(publications)").all().map((c: any) => c.name);
    expect(pubCols).toContain("access");
    expect(pubCols).toContain("teaser");
    expect(pubCols).toContain("offer_slug");
    db.close();

    const store = await createCommerceStore(env);
    expect(store.kind).toBe("sqlite");
    const now = new Date().toISOString();
    await store.createOffer({
      id: "offer_1", slug: "pro", name: "Pro", summary: "s", kind: "subscription",
      checkoutUrl: "https://pagos.example.com/x", trustMode: "optional", active: 1,
      createdAt: now, updatedAt: now,
    });
    await store.createMember({ id: "member_1", email: "lector@example.com", status: "active", createdAt: now, updatedAt: now });
    await store.createEntitlement({
      id: "ent_1", memberId: "member_1", offerId: "offer_1", grantSource: "api_key:test",
      idempotencyKey: "idem-1", status: "active", currentPeriodEnd: null,
      createdAt: now, updatedAt: now,
    });
    await store.createSession({
      id: "sess_1", memberId: "member_1", tokenHash: "ab".repeat(32), purpose: "session",
      expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now,
    });

    expect((await store.getOfferBySlug("pro"))?.name).toBe("Pro");
    expect((await store.getMemberByEmail("lector@example.com"))?.id).toBe("member_1");
    expect((await store.getEntitlementByIdempotencyKey("idem-1"))?.status).toBe("active");
    expect((await store.getSessionByTokenHash("ab".repeat(32)))?.purpose).toBe("session");
    expect(isEntitlementCurrent(await store.getEntitlementById("ent_1"))).toBe(true);
    // Expirado -> no vigente (fail-closed).
    await store.updateEntitlement("ent_1", { currentPeriodEnd: new Date(Date.now() - 1000).toISOString() });
    expect(isEntitlementCurrent(await store.getEntitlementById("ent_1"))).toBe(false);
    await store.close?.();
  });
});

describe("validacion estricta de checkout_url / terms_url", () => {
  it("rechaza javascript:, data:, http:, credenciales e IPs privadas/loopback", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "http://example.com/inseguro",
      "https://user:pass@example.com/x",
      "https://127.0.0.1/admin",
      "https://localhost:8080/x",
      "https://10.0.0.5/interno",
      "https://192.168.1.1/",
      "https://[::1]/x",
      "https://metadata.google.internal/",
      "not-a-url",
    ]) {
      expect(validatePublicHttpsUrl(bad), bad).toBeNull();
    }
    expect(validatePublicHttpsUrl("https://pagos.example.com/comprar")).toBe("https://pagos.example.com/comprar");
  });

  it("el endpoint de ofertas rechaza checkout_url invalida con 400", async () => {
    const { env } = await tempEnv();
    const token = await makeApiKey(env, ["commerce:write"]);
    const res = await offersPost({
      request: authedRequest("https://node.example/api/v1/commerce/offers", token, {
        method: "POST",
        body: JSON.stringify({
          slug: "mala",
          name: "Mala",
          summary: "s",
          kind: "subscription",
          checkoutUrl: "javascript:alert(1)",
        }),
      }),
      env,
    } as any);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("invalid_checkout_url");
  });
});

describe("CRUD de ofertas via API (scopes commerce:read/commerce:write)", () => {
  it("POST crea (201), GET lista, PUT actualiza; sin credencial 401 y scope insuficiente 403", async () => {
    const { env } = await tempEnv();
    const writeToken = await makeApiKey(env, ["commerce:write"]);
    const readToken = await makeApiKey(env, ["commerce:read"]);

    // Sin credencial -> 401.
    const noAuth = await offersGet({ request: new Request("https://node.example/api/v1/commerce/offers"), env } as any);
    expect(noAuth.status).toBe(401);

    // Scope insuficiente: key de solo lectura no puede crear -> 403.
    const forbidden = await offersPost({
      request: authedRequest("https://node.example/api/v1/commerce/offers", readToken, {
        method: "POST",
        body: JSON.stringify({
          slug: "pro", name: "Pro", summary: "s", kind: "subscription",
          checkoutUrl: "https://pagos.example.com/pro",
        }),
      }),
      env,
    } as any);
    expect(forbidden.status).toBe(403);

    // CREATE 201.
    const created = await offersPost({
      request: authedRequest("https://node.example/api/v1/commerce/offers", writeToken, {
        method: "POST",
        body: JSON.stringify({
          slug: "pro",
          name: "Membresía Pro",
          summary: "Acceso total.",
          kind: "subscription",
          displayPrice: "9.99",
          currency: "usd",
          billingInterval: "month",
          checkoutUrl: "https://pagos.example.com/pro",
          fulfillmentSummary: "Acceso inmediato.",
          trustMode: "optional",
          metadata: { sku: "PRO-1" },
        }),
      }),
      env,
    } as any);
    expect(created.status).toBe(201);
    const createdBody = await created.json();
    expect(createdBody.offer.slug).toBe("pro");
    expect(createdBody.offer.currency).toBe("USD");

    // Duplicado -> 409.
    const dup = await offersPost({
      request: authedRequest("https://node.example/api/v1/commerce/offers", writeToken, {
        method: "POST",
        body: JSON.stringify({
          slug: "pro", name: "Pro", summary: "s", kind: "subscription",
          checkoutUrl: "https://pagos.example.com/pro",
        }),
      }),
      env,
    } as any);
    expect(dup.status).toBe(409);

    // LIST con key de lectura.
    const list = await offersGet({
      request: authedRequest("https://node.example/api/v1/commerce/offers", readToken),
      env,
    } as any);
    expect(list.status).toBe(200);
    expect((await list.json()).offers.map((o: any) => o.slug)).toContain("pro");

    // UPDATE.
    const updated = await offerPut({
      request: authedRequest("https://node.example/api/v1/commerce/offers/pro", writeToken, {
        method: "PUT",
        body: JSON.stringify({ displayPrice: "12.50", active: true }),
      }),
      env,
      params: { slug: "pro" },
    } as any);
    expect(updated.status).toBe(200);
    expect((await updated.json()).offer.displayPrice).toBe("12.50");

    // UPDATE de oferta inexistente -> 404.
    const missing = await offerPut({
      request: authedRequest("https://node.example/api/v1/commerce/offers/nope", writeToken, {
        method: "PUT",
        body: JSON.stringify({ displayPrice: "1" }),
      }),
      env,
      params: { slug: "nope" },
    } as any);
    expect(missing.status).toBe(404);
  });
});

describe("entitlements: Idempotency-Key, revocacion y trust receipts", () => {
  it("exige Idempotency-Key; re-envio 200 idempotente; mismo key con otro payload 409", async () => {
    const { env } = await tempEnv();
    await seedOffer(env);
    const token = await makeApiKey(env, ["commerce:read", "commerce:write"]);

    const grantBody = {
      email: "lector@example.com",
      offerSlug: "pro",
      status: "active",
      currentPeriodEnd: new Date(Date.now() + 30 * 86400_000).toISOString(),
      externalRef: "ext-123",
    };

    // Sin cabecera -> 400.
    const noKey = await entitlementsPost({
      request: authedRequest("https://node.example/api/v1/commerce/entitlements", token, {
        method: "POST",
        body: JSON.stringify(grantBody),
      }),
      env,
    } as any);
    expect(noKey.status).toBe(400);
    expect((await noKey.json()).error).toBe("invalid_idempotency_key");

    // Primer otorgamiento -> 201 con trustReceipt (trust layer optional por defecto).
    const first = await entitlementsPost({
      request: authedRequest("https://node.example/api/v1/commerce/entitlements", token, {
        method: "POST",
        headers: { "Idempotency-Key": "idem-abc-1" },
        body: JSON.stringify(grantBody),
      }),
      env,
    } as any);
    expect(first.status).toBe(201);
    const firstBody = await first.json();
    expect(firstBody.entitlement.status).toBe("active");
    expect(firstBody.entitlement.grantSource).toMatch(/^api_key:/);
    expect(firstBody.entitlement.trustReceipt).toBeTruthy();
    expect(firstBody.entitlement.trustReceipt.schema).toBe("portaless-commerce-receipt/v1");
    expect(firstBody.entitlement.trustReceipt.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
    // Sin clave de nodo configurada: hash-only, NUNCA una firma inventada.
    expect(firstBody.entitlement.trustReceipt.verification).toBe("hash-only");

    // Re-envio con la MISMA clave y el MISMO payload -> 200 idempotente, mismo id.
    const second = await entitlementsPost({
      request: authedRequest("https://node.example/api/v1/commerce/entitlements", token, {
        method: "POST",
        headers: { "Idempotency-Key": "idem-abc-1" },
        body: JSON.stringify(grantBody),
      }),
      env,
    } as any);
    expect(second.status).toBe(200);
    const secondBody = await second.json();
    expect(secondBody.idempotent).toBe(true);
    expect(secondBody.entitlement.id).toBe(firstBody.entitlement.id);

    // Misma clave con OTRO payload -> 409 idempotency_conflict.
    const conflict = await entitlementsPost({
      request: authedRequest("https://node.example/api/v1/commerce/entitlements", token, {
        method: "POST",
        headers: { "Idempotency-Key": "idem-abc-1" },
        body: JSON.stringify({ ...grantBody, status: "trialing" }),
      }),
      env,
    } as any);
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error).toBe("idempotency_conflict");

    // Solo hay UN entitlement en la base (anti-replay atomico).
    const list = await entitlementsGet({
      request: authedRequest("https://node.example/api/v1/commerce/entitlements?email=lector@example.com", token),
      env,
    } as any);
    expect((await list.json()).entitlements).toHaveLength(1);

    // Revocacion (reembolso procesado externamente).
    const revoked = await entitlementDelete({
      request: authedRequest(`https://node.example/api/v1/commerce/entitlements/${firstBody.entitlement.id}`, token, { method: "DELETE" }),
      env,
      params: { id: firstBody.entitlement.id },
    } as any);
    expect(revoked.status).toBe(200);
    const revokedBody = await revoked.json();
    expect(revokedBody.entitlement.status).toBe("revoked");
    expect(revokedBody.entitlement.trustReceipt.status).toBe("revoked");
    expect(isEntitlementCurrent(revokedBody.entitlement)).toBe(false);

    // Revocar dos veces es idempotente.
    const revokedAgain = await entitlementDelete({
      request: authedRequest(`https://node.example/api/v1/commerce/entitlements/${firstBody.entitlement.id}`, token, { method: "DELETE" }),
      env,
      params: { id: firstBody.entitlement.id },
    } as any);
    expect(revokedAgain.status).toBe(200);
    expect((await revokedAgain.json()).idempotent).toBe(true);
  });

  it("trust layer off no emite receipt; required con env desconocida falla cerrado", async () => {
    expect(resolveCommerceTrustMode({ COMMERCE_TRUST_LAYER: "off" }, null)).toBe("off");
    expect(resolveCommerceTrustMode({}, { trustMode: "required" })).toBe("required");
    expect(resolveCommerceTrustMode({}, null)).toBe("optional");
    // Valor desconocido de la env: fail-closed a required (nunca degrada a off).
    expect(resolveCommerceTrustMode({ COMMERCE_TRUST_LAYER: "basura" }, null)).toBe("required");

    const receipt = await issueTrustReceipt({
      env: {},
      offer: { slug: "pro" },
      entitlement: { id: "ent_x", status: "active", currentPeriodEnd: null },
      siteDid: null,
      now: new Date("2026-12-30T00:00:00Z"),
    });
    expect(receipt.verification).toBe("hash-only");
    expect(receipt.schema).toBe("portaless-commerce-receipt/v1");
    // El hash es reproducible offline sobre el payload canonico.
    const { payloadSha256, verification, ...payload } = receipt as any;
    const { createHash } = await import("node:crypto");
    const recomputed = createHash("sha256").update(canonicalJsonStable(payload), "utf8").digest("hex");
    expect(payloadSha256).toBe(recomputed);
  });
});

describe("flujo completo: magic link -> cookie HttpOnly -> contenido protegido", () => {
  async function setupReaderFlow() {
    const sentEmails: Array<{ to: string; text: string }> = [];
    const { env, dbPath } = await tempEnv({
      PORTALESS_DEV_MODE: "true",
      PORTALESS_PUBLIC_URL: "https://node.example",
      __PORTALESS_COMMERCE_EMAIL_SENDER: async (_provider: any, message: any) => {
        sentEmails.push({ to: message.to, text: message.text });
      },
    });
    // Config de correo del sitio (site_settings) — webhook https valido.
    const db = await openSqlite(dbPath);
    db.exec("CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL)");
    const now = new Date().toISOString();
    db.prepare("INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)").run(
      "email.provider_json",
      JSON.stringify({ kind: "webhook", url: "https://hooks.example.com/email" }),
      now
    );
    db.prepare("INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)").run(
      "email.from",
      "hola@example.com",
      now
    );
    db.prepare("INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)").run(
      "email.templates_json",
      "[]",
      now
    );
    db.close();

    await seedOffer(env);
    await seedPaidPublication(env);
    const token = await makeApiKey(env, ["commerce:read", "commerce:write"]);
    return { env, sentEmails, token };
  }

  it("401 sin sesion; magic link emite cookie HttpOnly; 403 sin entitlement; 200 con entitlement; logout revoca", async () => {
    const { env, sentEmails, token } = await setupReaderFlow();

    // 1) Sin sesion -> 401.
    const noSession = await contentGet({
      request: new Request("https://node.example/api/commerce/content/articulo-pago"),
      env,
      params: { slug: "articulo-pago" },
    } as any);
    expect(noSession.status).toBe(401);
    expect((await noSession.json()).error).toBe("auth_required");

    // 2) Magic link -> 202 neutro + devToken (dev mode) + correo despachado.
    const magic = await magicLinkPost({
      request: new Request("https://node.example/api/commerce/auth/magic-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "lector@example.com" }),
      }),
      env,
    } as any);
    expect(magic.status).toBe(202);
    const magicBody = await magic.json();
    expect(magicBody.devToken).toBeTruthy();
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].to).toBe("lector@example.com");
    expect(sentEmails[0].text).toContain("/api/commerce/auth/verify?token=");
    // El token NUNCA viaja en claro a la base: solo su SHA-256.
    const store = await createCommerceStore(env);
    const sessions = await store.listEntitlements({}); // no-op para abrir store
    void sessions;
    const rawDb = await openSqlite(env.PORTALESS_SQLITE_PATH);
    const tokenRows = rawDb.prepare("SELECT token_hash FROM commerce_member_sessions").all() as any[];
    rawDb.close();
    expect(tokenRows.length).toBeGreaterThan(0);
    for (const row of tokenRows) {
      expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.token_hash).not.toContain(magicBody.devToken);
    }
    await store.close?.();

    // 3) Verify -> 302 con cookie HttpOnly; Secure; SameSite=Lax; Path=/.
    const verify = await verifyGet({
      request: new Request(`https://node.example/api/commerce/auth/verify?token=${encodeURIComponent(magicBody.devToken)}`),
      env,
    } as any);
    expect(verify.status).toBe(302);
    const setCookie = verify.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${MEMBER_SESSION_COOKIE}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    const sessionCookie = setCookie.split(";")[0];

    // 4) Replay del magic link -> 401 (consumido atomicamente).
    const replay = await verifyGet({
      request: new Request(`https://node.example/api/commerce/auth/verify?token=${encodeURIComponent(magicBody.devToken)}`),
      env,
    } as any);
    expect(replay.status).toBe(401);

    // 5) Con sesion pero SIN entitlement -> 403 con offer + checkoutUrl.
    const forbiddenContent = await contentGet({
      request: new Request("https://node.example/api/commerce/content/articulo-pago", {
        headers: { cookie: sessionCookie },
      }),
      env,
      params: { slug: "articulo-pago" },
    } as any);
    expect(forbiddenContent.status).toBe(403);
    const forbiddenBody = await forbiddenContent.json();
    expect(forbiddenBody.error).toBe("entitlement_required");
    expect(forbiddenBody.checkoutUrl).toBe("https://pagos.example.com/comprar/pro");
    expect(forbiddenBody.offer.slug).toBe("pro");
    expect(JSON.stringify(forbiddenBody)).not.toContain(PAID_BODY_CANARY);

    // 6) Otorgar entitlement via API externa -> 200 con cuerpo y private, no-store.
    const grant = await entitlementsPost({
      request: authedRequest("https://node.example/api/v1/commerce/entitlements", token, {
        method: "POST",
        headers: { "Idempotency-Key": "idem-flow-1" },
        body: JSON.stringify({ email: "lector@example.com", offerSlug: "pro", status: "active" }),
      }),
      env,
    } as any);
    expect(grant.status).toBe(201);

    const allowed = await contentGet({
      request: new Request("https://node.example/api/commerce/content/articulo-pago", {
        headers: { cookie: sessionCookie },
      }),
      env,
      params: { slug: "articulo-pago" },
    } as any);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("cache-control")).toBe("private, no-store");
    const allowedBody = await allowed.json();
    expect(allowedBody.body).toContain(PAID_BODY_CANARY);

    // 7) Logout -> cookie limpia; la sesion queda revocada (401 sonrası).
    const logout = await logoutPost({
      request: new Request("https://node.example/api/commerce/auth/logout", {
        method: "POST",
        headers: { cookie: sessionCookie, origin: "https://node.example" },
      }),
      env,
    } as any);
    expect(logout.status).toBe(200);
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");

    const afterLogout = await contentGet({
      request: new Request("https://node.example/api/commerce/content/articulo-pago", {
        headers: { cookie: sessionCookie },
      }),
      env,
      params: { slug: "articulo-pago" },
    } as any);
    expect(afterLogout.status).toBe(401);
  });

  it("sin correo configurado el magic link responde 503 claro", async () => {
    const { env } = await tempEnv({ PORTALESS_DEV_MODE: "true" });
    const res = await magicLinkPost({
      request: new Request("https://node.example/api/commerce/auth/magic-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "lector@example.com" }),
      }),
      env,
    } as any);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("email_not_configured");
  });
});

describe("catalogo agent-first: contrato JSON y trust layer en lecturas", () => {
  it("GET /.well-known/portaless-commerce.json emite el contrato portaless-commerce-catalog/v1", async () => {
    const { env } = await tempEnv();
    await seedOffer(env);
    await seedPaidPublication(env);

    const res = await catalogGet({
      request: new Request("https://node.example/.well-known/portaless-commerce.json"),
      env,
    } as any);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const catalog = await res.json();

    expect(catalog.schema).toBe(COMMERCE_CATALOG_SCHEMA);
    expect(catalog.generatedAt).toBeTruthy();
    expect(catalog.site.name).toBe("Sitio de prueba");
    expect(catalog.trust.layerMode).toBe("optional");
    expect(catalog.trust.didDocumentUrl).toBe("/.well-known/did.json");
    expect(catalog.trust.verifiableReceipts).toBe(true);
    expect(catalog.offers).toHaveLength(1);
    const offer = catalog.offers[0];
    expect(offer.slug).toBe("pro");
    expect(offer.kind).toBe("subscription");
    expect(offer.displayPrice).toBe("9.99");
    expect(offer.currency).toBe("USD");
    expect(offer.billingInterval).toBe("month");
    expect(offer.fulfillmentSummary).toBe("Acceso inmediato a artículos exclusivos y archivo completo.");
    expect(offer.reviewAndCheckoutUrl).toBe("https://pagos.example.com/comprar/pro");
    expect(offer.termsUrl).toBe("https://example.com/terminos");
    // El unlock del articulo pago aparece con teaser, NUNCA con su cuerpo.
    expect(offer.unlocks).toHaveLength(1);
    expect(offer.unlocks[0].slug).toBe("articulo-pago");
    expect(offer.unlocks[0].teaser).toBe("Teaser público del artículo pago.");
    expect(JSON.stringify(catalog)).not.toContain(PAID_BODY_CANARY);

    expect(catalog.agentProtocol.humanReviewRequired).toBe(true);
    expect(catalog.agentProtocol.directPurchaseNote).toContain("no procesa tarjetas");
    expect(catalog.agentProtocol.entitlementGrantEndpoint).toBe("/api/v1/commerce/entitlements");
    expect(catalog.agentProtocol.readerAuthEndpoint).toBe("/api/commerce/auth/magic-link");
    expect(catalog.agentProtocol.protectedContentTemplate).toBe("/api/commerce/content/{slug}");
  });

  it("trust optional: agente anonimo pasa con agentTrust.authenticated=false; agente verificado se adjunta", async () => {
    const { env } = await tempEnv({
      __PORTALESS_COMMERCE_AGENT_VERIFIER: async () => ({
        verified: true,
        agentKeyId: "key-1",
        keyAlgorithm: "ml-dsa-65",
      }),
    });
    await seedOffer(env);

    // Anonimo (sin headers de firma): pasa (optional) con authenticated=false.
    const anon = await catalogGet({
      request: new Request("https://node.example/.well-known/portaless-commerce.json"),
      env: { ...env, __PORTALESS_COMMERCE_AGENT_VERIFIER: undefined },
    } as any);
    expect(anon.status).toBe(200);
    const anonBody = await anon.json();
    expect(anonBody.trust.agentTrust.authenticated).toBe(false);

    // Agente con headers de firma + verificador que acepta -> agentTrust adjunto.
    const verified = await catalogGet({
      request: new Request("https://node.example/.well-known/portaless-commerce.json", {
        headers: {
          "Signature-Agent": "https://agente.example",
          Signature: "sig1=:abc:",
          "Signature-Input": "sig1=(...)",
        },
      }),
      env,
    } as any);
    expect(verified.status).toBe(200);
    const verifiedBody = await verified.json();
    expect(verifiedBody.trust.agentTrust.authenticated).toBe(true);
    expect(verifiedBody.trust.agentTrust.agentDid).toBe("https://agente.example");
    expect(verifiedBody.trust.agentTrust.verifiedPqc).toBe(true);
  });

  it("trust required: sin agente autenticado -> 401 fail-closed; con agente verificado -> 200", async () => {
    const { env } = await tempEnv({ COMMERCE_TRUST_LAYER: "required" });
    await seedOffer(env, { trustMode: "required" });

    const denied = await catalogGet({
      request: new Request("https://node.example/.well-known/portaless-commerce.json"),
      env,
    } as any);
    expect(denied.status).toBe(401);
    expect((await denied.json()).error).toBe("agent_auth_required");

    const allowed = await catalogGet({
      request: new Request("https://node.example/.well-known/portaless-commerce.json", {
        headers: {
          "Signature-Agent": "https://agente.example",
          Signature: "sig1=:abc:",
          "Signature-Input": "sig1=(...)",
        },
      }),
      env: {
        ...env,
        __PORTALESS_COMMERCE_AGENT_VERIFIER: async () => ({ verified: true, agentKeyId: "k1", keyAlgorithm: "ed25519" }),
      },
    } as any);
    expect(allowed.status).toBe(200);
    const body = await allowed.json();
    expect(body.trust.layerMode).toBe("required");
    expect(body.trust.agentTrust.authenticated).toBe(true);
    expect(body.trust.agentTrust.verifiedPqc).toBe(false);
  });

  it("buildCommerceCatalog: contrato puro con unlocks por oferta", () => {
    const catalog = buildCommerceCatalog({
      site: { name: "S", url: "https://s.example", did: "did:apw:s.example" },
      offers: [
        {
          id: "o1", slug: "pro", name: "Pro", summary: "s", kind: "subscription",
          displayPrice: "9.99", currency: "USD", billingInterval: "month",
          checkoutUrl: "https://pagos.example.com/pro", trustMode: "optional",
        } as any,
      ],
      unlocks: [{ offerSlug: "pro", slug: "a", title: "A", teaser: "t", url: "/blog/a/" }],
      trust: { layerMode: "optional" },
      generatedAt: "2026-12-30T00:00:00.000Z",
    });
    expect(catalog.schema).toBe("portaless-commerce-catalog/v1");
    expect(catalog.offers[0].unlocks).toHaveLength(1);
    expect(catalog.offers[0].reviewAndCheckoutUrl).toBe("https://pagos.example.com/pro");
    expect(catalog.site.did).toBe("did:apw:s.example");
  });
});

describe("gate ENABLE_COMMERCE fail-closed", () => {
  it("con commerce apagado todo responde 404 commerce_disabled", async () => {
    const { env } = await tempEnv({ ENABLE_COMMERCE: "false" });
    const token = await makeApiKey(env, ["commerce:read", "commerce:write"]);

    const offers = await offersGet({
      request: authedRequest("https://node.example/api/v1/commerce/offers", token),
      env,
    } as any);
    expect(offers.status).toBe(404);
    expect((await offers.json()).error).toBe("commerce_disabled");

    const catalog = await catalogGet({
      request: new Request("https://node.example/.well-known/portaless-commerce.json"),
      env,
    } as any);
    expect(catalog.status).toBe(404);
    expect((await catalog.json()).error).toBe("commerce_disabled");

    const content = await contentGet({
      request: new Request("https://node.example/api/commerce/content/x"),
      env,
      params: { slug: "x" },
    } as any);
    expect(content.status).toBe(404);

    const magic = await magicLinkPost({
      request: new Request("https://node.example/api/commerce/auth/magic-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "a@b.co" }),
      }),
      env,
    } as any);
    expect(magic.status).toBe(404);
  });

  it("sin ENABLE_COMMERCE (ausente) también esta apagado", async () => {
    const { env } = await tempEnv();
    delete env.ENABLE_COMMERCE;
    const res = await catalogGet({
      request: new Request("https://node.example/.well-known/portaless-commerce.json"),
      env,
    } as any);
    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Fase 2A — F-01, F-16, F-17 (regresiones de seguridad)
// ---------------------------------------------------------------------------

describe("Fase 2A — F-01: paywall fail-closed cuando la oferta no existe", () => {
  async function setupMemberWithOtherOfferEntitlement() {
    const { env } = await tempEnv();
    await seedOffer(env); // offer_pro, slug "pro"
    await seedOffer(env, { id: "offer_other", slug: "other", name: "Otra oferta" });

    const store = await createCommerceStore(env);
    const now = new Date().toISOString();
    const member = await store.createMember({
      id: "member_f01",
      email: "lector@f01.example",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    const sessionToken = "test-session-token-f01-synthetic-not-a-secret";
    await store.createSession({
      id: "sess_f01",
      memberId: member.id,
      tokenHash: hashCommerceToken(sessionToken),
      purpose: "session",
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      createdAt: now,
    });
    // Entitlement ACTIVO solo para offer_other (nunca para offer_pro).
    await store.createEntitlement({
      id: "ent_f01",
      memberId: member.id,
      offerId: "offer_other",
      grantSource: "api_key:test",
      externalRef: null,
      idempotencyKey: "idem-f01-1",
      status: "active",
      currentPeriodEnd: null,
      createdAt: now,
      updatedAt: now,
    });
    await store.close?.();

    const pubStore = await createPublicationsStore(env);
    const base = {
      title: "Artículo pago F-01",
      description: "Descripción pública.",
      body: PAID_BODY_CANARY,
      flairs: [],
      status: "published",
      lang: "es",
      pubDate: new Date(Date.now() - 60_000).toISOString(),
      access: "paid",
      teaser: "Teaser público.",
      updatedAt: now,
      updatedBy: "admin",
    };
    await pubStore!.create({ ...base, slug: "paid-sin-offer" } as any); // sin offerSlug
    await pubStore!.create({ ...base, slug: "paid-offer-inexistente", offerSlug: "no-existe" } as any);
    await pubStore!.create({ ...base, slug: "paid-pro", offerSlug: "pro" } as any);
    pubStore!.db?.close?.();

    return { env, cookie: `${MEMBER_SESSION_COOKIE}=${sessionToken}` };
  }

  it("offerSlug ausente o inexistente -> 403 con 0 bytes del cuerpo, aun con entitlement activo de otra oferta", async () => {
    const { env, cookie } = await setupMemberWithOtherOfferEntitlement();

    for (const slug of ["paid-sin-offer", "paid-offer-inexistente"]) {
      const res = await contentGet({
        request: new Request(`https://node.example/api/commerce/content/${slug}`, { headers: { cookie } }),
        env,
        params: { slug },
      } as any);
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.error).toBe("entitlement_required");
      expect(JSON.stringify(body)).not.toContain(PAID_BODY_CANARY);
    }

    // Control: la oferta "pro" existe pero el entitlement vigente es de "other"
    // -> también 403 (se exige e.offerId === offer.id explícitamente).
    const resPro = await contentGet({
      request: new Request("https://node.example/api/commerce/content/paid-pro", { headers: { cookie } }),
      env,
      params: { slug: "paid-pro" },
    } as any);
    expect(resPro.status).toBe(403);
    expect(JSON.stringify(await resPro.json())).not.toContain(PAID_BODY_CANARY);

    // Guarda defensiva del store: un filtro offerId explícito inválido ("")
    // NUNCA se ignora en silencio (eso filtraría nada y devolvería todo).
    const store = await createCommerceStore(env);
    await expect(store.listEntitlements({ offerId: "" })).rejects.toThrow("invalid_offer_id_filter");
    await store.close?.();
  });
});

describe("Fase 2A — F-16: origen público fail-closed en magic-link", () => {
  async function envWithEmailConfigured(extra: Record<string, unknown> = {}) {
    const { env, dbPath } = await tempEnv({
      PORTALESS_DEV_MODE: "true",
      COMMERCE_AUTH_RATE_LIMIT_MAX: "100",
      ...extra,
    });
    const db = await openSqlite(dbPath);
    db.exec("CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL)");
    const now = new Date().toISOString();
    db.prepare("INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)").run(
      "email.provider_json",
      JSON.stringify({ kind: "webhook", url: "https://hooks.example.com/email" }),
      now
    );
    db.prepare("INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)").run(
      "email.from",
      "hola@example.com",
      now
    );
    db.prepare("INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)").run(
      "email.templates_json",
      "[]",
      now
    );
    db.close();
    return env;
  }

  function postMagicLink(env: Record<string, any>, host = "atacante.example") {
    return magicLinkPost({
      request: new Request(`https://${host}/api/commerce/auth/magic-link`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "lector@example.com" }),
      }),
      env,
    } as any);
  }

  it("sin PORTALESS_PUBLIC_URL responde 503 public_origin_not_configured (no cae al Host atacante)", async () => {
    const sentEmails: Array<{ text: string }> = [];
    const env = await envWithEmailConfigured({
      __PORTALESS_COMMERCE_EMAIL_SENDER: async (_p: any, m: any) => {
        sentEmails.push({ text: m.text });
      },
    });
    const res = await postMagicLink(env);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("public_origin_not_configured");
    // No se despachó ningún correo con un enlace construido desde el Host.
    expect(sentEmails).toHaveLength(0);
  });

  it("con PORTALESS_PUBLIC_URL el enlace usa el origen configurado, nunca el Host del request", async () => {
    const sentEmails: Array<{ text: string }> = [];
    const env = await envWithEmailConfigured({
      PORTALESS_PUBLIC_URL: "https://node.example",
      __PORTALESS_COMMERCE_EMAIL_SENDER: async (_p: any, m: any) => {
        sentEmails.push({ text: m.text });
      },
    });
    const res = await postMagicLink(env, "atacante.example");
    expect(res.status).toBe(202);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].text).toContain("https://node.example/api/commerce/auth/verify?token=");
    expect(sentEmails[0].text).not.toContain("atacante.example");
  });

  it("dev local explícito (PORTALESS_ALLOW_REQUEST_ORIGIN=1) permite caer al origen del request", async () => {
    const sentEmails: Array<{ text: string }> = [];
    const env = await envWithEmailConfigured({
      PORTALESS_ALLOW_REQUEST_ORIGIN: "1",
      __PORTALESS_COMMERCE_EMAIL_SENDER: async (_p: any, m: any) => {
        sentEmails.push({ text: m.text });
      },
    });
    const res = await postMagicLink(env, "localhost:4173");
    expect(res.status).toBe(202);
    expect(sentEmails[0].text).toContain("https://localhost:4173/api/commerce/auth/verify?token=");
  });
});

describe("Fase 2A — F-17: idempotencia atómica ante carrera real en SQLite", () => {
  it("el store SQLite normaliza el UNIQUE de idempotency_key a duplicate_idempotency_key", async () => {
    const { env } = await tempEnv();
    await seedOffer(env);
    const store = await createCommerceStore(env);
    const now = new Date().toISOString();
    const member = await store.createMember({
      id: "member_f17",
      email: "lector@f17.example",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    const base = {
      memberId: member.id,
      offerId: "offer_pro",
      grantSource: "api_key:test",
      externalRef: null,
      idempotencyKey: "idem-f17-direct",
      status: "active",
      currentPeriodEnd: null,
      createdAt: now,
      updatedAt: now,
    };
    await store.createEntitlement({ ...base, id: "ent_f17_a" });
    // Segunda inserción con la MISMA clave: debe lanzar el error normalizado,
    // no el SqliteError crudo de better-sqlite3.
    await expect(store.createEntitlement({ ...base, id: "ent_f17_b" })).rejects.toThrow(
      "duplicate_idempotency_key"
    );
    await store.close?.();
  });

  it("carrera con mismo payload -> 200 idempotente (nunca 500); con payload distinto -> 409", async () => {
    // Caso 1: el "otro request" insertó la misma clave con el MISMO payload.
    {
      const { env } = await tempEnv({ __TEST_RACE_IDEMPOTENCY_KEY: "idem-race-same" });
      await seedOffer(env);
      const token = await makeApiKey(env, ["commerce:read", "commerce:write"]);
      const res = await entitlementsPost({
        request: authedRequest("https://node.example/api/v1/commerce/entitlements", token, {
          method: "POST",
          headers: { "Idempotency-Key": "idem-race-same" },
          body: JSON.stringify({ email: "lector@race.example", offerSlug: "pro", status: "active" }),
        }),
        env,
      } as any);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.idempotent).toBe(true);
      expect(body.entitlement.id).toBe("ent_rival_race");
    }

    // Caso 2: el "otro request" insertó la misma clave con OTRO payload
    // (status trialing vs active del request) -> 409 idempotency_conflict.
    {
      const { env } = await tempEnv({
        __TEST_RACE_IDEMPOTENCY_KEY: "idem-race-diff",
        __TEST_RACE_RIVAL_PATCH: { status: "trialing" },
      });
      await seedOffer(env);
      const token = await makeApiKey(env, ["commerce:read", "commerce:write"]);
      const res = await entitlementsPost({
        request: authedRequest("https://node.example/api/v1/commerce/entitlements", token, {
          method: "POST",
          headers: { "Idempotency-Key": "idem-race-diff" },
          body: JSON.stringify({ email: "lector@race.example", offerSlug: "pro", status: "active" }),
        }),
        env,
      } as any);
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe("idempotency_conflict");
    }
  });
});
