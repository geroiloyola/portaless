// v0.11.0 — API keys de scopes minimos, Content API v1 y documento OpenAPI 3.1.
//
// Cubre: creacion (solo hash en DB), enforcement estricto de scopes,
// expiracion, revocacion, paginacion acotada de la Content API y la validez del
// documento openapi.json (fuente unica + copia estatica sin deriva).

import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlite } from "../../packages/sqlite-driver/src/open";
import { OPENAPI_DOCUMENT } from "../../functions/_shared/openapi.js";
import {
  API_KEY_SCOPES,
  createApiKeyRecord,
  createApiKeysStore,
  generateApiKey,
  hashApiKey,
  isValidScopeList,
  normalizeScopes,
  parseApiKeyToken,
  verifyApiKey,
} from "../../functions/_shared/api-keys.js";
import {
  CONTENT_API_MAX_LIMIT,
  parseCursor,
  parseLimit,
  toPublicContent,
  validateContentPayload,
} from "../../functions/api/v1/content/index.js";

const root = join(__dirname, "../..");

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

function tempEnv() {
  const dir = mkdtempSync(join(tmpdir(), "portaless-apikeys-"));
  cleanup.push(dir);
  return { PORTALESS_SQLITE_PATH: join(dir, "portaless.db") } as Record<string, any>;
}

function bearerRequest(token: string) {
  return new Request("https://example.com/api/v1/content", {
    headers: { authorization: `Bearer ${token}` },
  });
}

describe("API keys: formato y hash", () => {
  it("genera pk_live_<prefix>_<random> con 256 bits de entropia y prefijo distinguible", () => {
    const { token, keyPrefix, keyHash } = generateApiKey();
    expect(token).toMatch(/^pk_live_[0-9a-f]{12}_[0-9a-f]{64}$/);
    expect(token.startsWith(`pk_live_${keyPrefix}_`)).toBe(true);
    expect(keyPrefix).toHaveLength(12);
    // 32 bytes en hex = 64 caracteres = 256 bits, sin ambiguedad con el separador
    expect(token.split("_").pop()).toHaveLength(64);
    expect(keyHash).toBe(hashApiKey(token));
    expect(parseApiKeyToken(token)).toMatchObject({ keyPrefix });
  });

  it("dos keys nunca colisionan y el parser rechaza formatos ajenos", () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a.token).not.toBe(b.token);
    for (const bad of ["", "pk_test_abc_def", "portaless_session", "Bearer x", null, "pk_live_zzz_yyy"]) {
      expect(parseApiKeyToken(bad as any)).toBeNull();
    }
  });

  it("scopes: solo los cuatro conocidos, nunca vacios", () => {
    expect(API_KEY_SCOPES).toEqual([
      "content:read",
      "content:write",
      "webhooks:manage",
      "metrics:read",
      "commerce:read",
      "commerce:write",
    ]);
    expect(isValidScopeList([])).toBe(false);
    expect(isValidScopeList(["content:read", "unknown:scope"])).toBe(false);
    expect(isValidScopeList("content:read" as any)).toBe(false);
    expect(normalizeScopes(["content:write", "content:read", "content:read"])).toEqual([
      "content:read",
      "content:write",
    ]);
    expect(normalizeScopes(["nope"])).toBeNull();
  });
});

describe("API keys: persistencia (solo hash en DB)", () => {
  it("crea la key y en la base solo queda key_prefix + SHA-256", async () => {
    const env = tempEnv();
    const store = await createApiKeysStore(env);
    const created = await createApiKeyRecord(store, {
      name: "CI de contenido",
      scopes: ["content:read"],
      createdBy: "admin",
    });

    expect(created.ok).toBe(true);
    expect(created.token).toMatch(/^pk_live_/);

    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    try {
      const row = db.prepare("SELECT * FROM api_keys").get() as Record<string, unknown>;
      expect(row.key_prefix).toBe(created.apiKey.keyPrefix);
      expect(row.key_hash).toBe(hashApiKey(created.token));
      // El token completo no aparece en ninguna columna.
      for (const value of Object.values(row)) {
        expect(String(value ?? "")).not.toContain(created.token);
      }
      expect(JSON.parse(String(row.scopes_json))).toEqual(["content:read"]);
    } finally {
      db.close();
    }
  });

  it("rechaza nombre vacio, scopes vacios y scopes desconocidos", async () => {
    const env = tempEnv();
    const store = await createApiKeysStore(env);
    expect(await createApiKeyRecord(store, { name: "", scopes: ["content:read"] })).toMatchObject({
      ok: false,
      error: "invalid_name",
    });
    expect(await createApiKeyRecord(store, { name: "x", scopes: [] })).toMatchObject({
      ok: false,
      error: "invalid_scopes",
    });
    expect(await createApiKeyRecord(store, { name: "x", scopes: ["admin:everything"] })).toMatchObject({
      ok: false,
      error: "invalid_scopes",
    });
    expect((await store.list())).toHaveLength(0);
  });
});

describe("API keys: verificacion y scopes", () => {
  it("una key con content:read no escribe en content:write (403)", async () => {
    const env = tempEnv();
    const store = await createApiKeysStore(env);
    const created = await createApiKeyRecord(store, { name: "lector", scopes: ["content:read"] });

    const read = await verifyApiKey(bearerRequest(created.token), "content:read", env);
    expect(read.ok).toBe(true);
    expect(read.apiKey.scopes).toEqual(["content:read"]);

    const write = await verifyApiKey(bearerRequest(created.token), "content:write", env);
    expect(write).toMatchObject({ ok: false, status: 403, error: "insufficient_scope" });
  });

  it("sin credencial, con formato invalido o con key desconocida responde 401 sin filtrar cual fallo", async () => {
    const env = tempEnv();
    await createApiKeysStore(env);

    const none = await verifyApiKey(new Request("https://example.com/api/v1/content"), "content:read", env);
    expect(none).toMatchObject({ ok: false, status: 401, error: "missing_api_key" });

    const malformed = await verifyApiKey(bearerRequest("no-es-una-key"), "content:read", env);
    expect(malformed).toMatchObject({ ok: false, status: 401, error: "invalid_api_key" });

    const unknown = await verifyApiKey(bearerRequest(generateApiKey().token), "content:read", env);
    expect(unknown).toMatchObject({ ok: false, status: 401, error: "invalid_api_key" });
  });

  it("una key vencida se rechaza de inmediato", async () => {
    const env = tempEnv();
    const store = await createApiKeysStore(env);
    const created = await createApiKeyRecord(store, {
      name: "vencida",
      scopes: ["content:read"],
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });

    expect(await verifyApiKey(bearerRequest(created.token), "content:read", env)).toMatchObject({
      ok: false,
      status: 401,
      error: "invalid_api_key",
    });
  });

  it("una key revocada se rechaza de inmediato y last_used_at se actualiza al usarla", async () => {
    const env = tempEnv();
    const store = await createApiKeysStore(env);
    const created = await createApiKeyRecord(store, { name: "revocable", scopes: ["content:read"] });

    expect(await verifyApiKey(bearerRequest(created.token), "content:read", env)).toMatchObject({ ok: true });
    const used = await store.get(created.apiKey.id);
    expect(used.lastUsedAt).toBeTruthy();

    expect(await store.revoke(created.apiKey.id)).toBe(true);
    expect(await verifyApiKey(bearerRequest(created.token), "content:read", env)).toMatchObject({
      ok: false,
      status: 401,
      error: "invalid_api_key",
    });
    // revocar dos veces no es un exito silencioso
    expect(await store.revoke(created.apiKey.id)).toBe(false);
  });

  it("un scope requerido desconocido es fail-closed (500), no un bypass", async () => {
    const env = tempEnv();
    const created = await createApiKeyRecord(await createApiKeysStore(env), {
      name: "x",
      scopes: ["content:read"],
    });
    expect(await verifyApiKey(bearerRequest(created.token), "admin:everything", env)).toMatchObject({
      ok: false,
      status: 500,
      error: "invalid_required_scope",
    });
  });
});

describe("Content API: validacion y paginacion acotada", () => {
  it("limit tiene cap duro y cursor se acota", () => {
    expect(parseLimit(undefined)).toBe(20);
    expect(parseLimit("5")).toBe(5);
    expect(parseLimit("9999")).toBe(CONTENT_API_MAX_LIMIT);
    expect(parseLimit("0")).toBe(20);
    expect(parseLimit("-3")).toBe(20);
    expect(parseLimit("abc")).toBe(20);
    expect(parseCursor(undefined)).toBe(0);
    expect(parseCursor("-1")).toBe(0);
    expect(parseCursor("40")).toBe(40);
    expect(parseCursor("99999999")).toBe(10_000);
  });

  it("valida payload/frontmatter fail-closed", () => {
    expect(validateContentPayload(null, { requireSlug: true })).toMatchObject({ ok: false, error: "invalid_body" });
    expect(validateContentPayload([], { requireSlug: true })).toMatchObject({ ok: false, error: "invalid_body" });
    expect(validateContentPayload({ slug: "MAL Slug", title: "x" }, { requireSlug: true })).toMatchObject({
      ok: false,
      error: "invalid_slug",
    });
    expect(validateContentPayload({ slug: "ok", title: "" }, { requireSlug: true })).toMatchObject({
      ok: false,
      error: "invalid_title",
    });
    expect(validateContentPayload({ slug: "ok", title: "x", lang: "fr" }, { requireSlug: true })).toMatchObject({
      ok: false,
      error: "invalid_lang",
    });
    expect(validateContentPayload({ slug: "ok", title: "x", status: "deleted" }, { requireSlug: true })).toMatchObject({
      ok: false,
      error: "invalid_status",
    });
    expect(validateContentPayload({ slug: "ok", title: "x", flairs: ["a", 3] }, { requireSlug: true })).toMatchObject({
      ok: false,
      error: "invalid_flairs",
    });
    expect(validateContentPayload({ slug: "ok", title: "x", pubDate: "no-fecha" }, { requireSlug: true })).toMatchObject({
      ok: false,
      error: "invalid_pub_date",
    });

    const ok = validateContentPayload({ slug: "hola-mundo", title: "Hola" }, { requireSlug: true });
    expect(ok.ok).toBe(true);
    expect(ok.value).toMatchObject({ slug: "hola-mundo", title: "Hola", lang: "es", status: "draft", flairs: [] });
  });

  it("la vista publica nunca expone author_id", () => {
    const view = toPublicContent({
      slug: "x",
      title: "X",
      description: "",
      body: "",
      lang: "es",
      flairs: [],
      pubDate: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      status: "published",
      authorId: "secreto@example.com",
      updatedBy: "editor",
    });
    expect(view).not.toBeNull();
    expect(Object.keys(view!)).not.toContain("authorId");
    expect(Object.keys(view!)).not.toContain("updatedBy");
    expect(JSON.stringify(view)).not.toContain("secreto@example.com");
  });
});

describe("OpenAPI 3.1: documento canonico y copia estatica", () => {
  const document = JSON.parse(readFileSync(join(root, "public/openapi.json"), "utf8"));

  it("es JSON valido y declara OpenAPI 3.1.x", () => {
    expect(document.openapi).toMatch(/^3\.1\.\d+$/);
    expect(document.info.version).toBe("2.4.0");
    expect(document.info.title).toBeTruthy();
  });

  it("cubre los endpoints publicos y los nuevos de la Fase 1B", () => {
    const paths = Object.keys(document.paths);
    for (const path of [
      "/explore.json",
      "/publications.json",
      "/.well-known/did.json",
      "/api/votes",
      "/api/webmention",
      "/api/newsletter/subscribe",
      "/api/v1/content",
      "/api/v1/content/{slug}",
      "/admin/api/webhooks",
      "/admin/api/webhooks/{id}",
      "/admin/api/api-keys",
      "/admin/api/api-keys/{id}",
      "/admin/api/sessions",
      "/admin/api/sessions/{id}",
      "/admin/api/sessions/revoke",
      "/admin/api/2fa/backup-codes",
    ]) {
      expect(paths, `falta la ruta ${path}`).toContain(path);
    }
  });

  it("declara BearerAuth (API keys) y CookieAuth (sesiones) y los esquemas clave", () => {
    expect(document.components.securitySchemes.BearerAuth).toMatchObject({ type: "http", scheme: "bearer" });
    expect(document.components.securitySchemes.CookieAuth).toMatchObject({
      type: "apiKey",
      in: "cookie",
      name: "portaless_session",
    });
    for (const schema of [
      "ContentPage",
      "ContentWrite",
      "PublicationDetail",
      "SessionSummary",
      "SessionRevokeRequest",
      "BackupCodesIssued",
      "Webhook",
      "WebhookWrite",
      "ApiKey",
      "ApiKeyIssued",
      "VoteSummary",
      "WebmentionRequest",
    ]) {
      expect(Object.keys(document.components.schemas), `falta el esquema ${schema}`).toContain(schema);
    }
  });

  it("la copia estatica public/openapi.json no deriva de functions/_shared/openapi.js", () => {
    expect(document).toEqual(JSON.parse(JSON.stringify(OPENAPI_DOCUMENT)));
  });

  it("el endpoint publico sirve el mismo documento", async () => {
    const { onRequestGet } = await import("../../functions/api/openapi.json.js");
    const response = await onRequestGet();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const served = await response.json();
    expect(served.openapi).toBe(document.openapi);
    expect(Object.keys(served.paths).sort()).toEqual(Object.keys(document.paths).sort());
  });
});

// Guardia: todas las superficies nuevas de v0.11.0 deben cargar. Un import con
// profundidad equivocada (`../../` vs `../../../`) no lo detecta ningun otro
// test hasta que la ruta se invoca en produccion.
describe("superficies v0.11.0 cargan (imports resueltos)", () => {
  it("cada modulo nuevo de functions/ se importa sin errores", async () => {
    const modules = [
      "../../functions/_shared/webhooks.js",
      "../../functions/_shared/api-keys.js",
      "../../functions/_shared/api-auth.js",
      "../../functions/_shared/openapi.js",
      "../../functions/_shared/totp-backup-codes.js",
      "../../functions/api/openapi.json.js",
      "../../functions/api/v1/content/index.js",
      "../../functions/api/v1/content/[slug].js",
      "../../functions/admin/api/sessions.js",
      "../../functions/admin/api/sessions/[id].js",
      "../../functions/admin/api/sessions/revoke.js",
      "../../functions/admin/api/2fa/backup-codes.js",
      "../../functions/admin/api/webhooks.js",
      "../../functions/admin/api/webhooks/[id].js",
      "../../functions/admin/api/api-keys.js",
      "../../functions/admin/api/api-keys/[id].js",
    ];
    for (const path of modules) {
      const mod = await import(/* @vite-ignore */ path);
      expect(Object.keys(mod).length, `${path} exporta algo`).toBeGreaterThan(0);
    }
  });

  it("el middleware de /admin/ sigue cargando y exporta onRequest", async () => {
    const mod = await import("../../functions/admin/_middleware.js");
    expect(typeof mod.onRequest).toBe("function");
  });
});
