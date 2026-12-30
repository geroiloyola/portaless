// API keys de scopes minimos para la Content API (v0.11.0, Fase 1B).
//
// Formato: pk_live_<prefix>_<random>
//   - `prefix` son 12 hex (48 bits) publicos: sirven para identificar la key en
//     el panel y en los logs. Nunca autorizan nada por si solos.
//   - `random` son 32 bytes en hex (64 caracteres, 256 bits de entropia real).
//     Se usa hex y no base64url a proposito: base64url puede contener `-` y `_`,
//     y el separador del formato es `_`, asi que el token dejaria de ser
//     inequivoco al parsearlo.
// El token completo se devuelve UNA sola vez al crearlo. En la base solo viven
// `key_prefix` y `key_hash` = SHA-256(token completo).
//
// Scopes: content:read, content:write, webhooks:manage, metrics:read,
// commerce:read, commerce:write (M-20A: rieles transaccionales neutrales).
// Un scope desconocido o una lista vacia se rechaza fail-closed: una key sin
// scopes validos nunca se crea y una key con scopes invalidos nunca autoriza.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { openSqlite } from "@portaless/sqlite-driver";
import { API_KEYS_PREFIX_INDEX_DDL, API_KEYS_TABLE_DDL } from "@portaless/persistence-migrations/ddl";

export const API_KEY_SCOPES = Object.freeze([
  "content:read",
  "content:write",
  "webhooks:manage",
  "metrics:read",
  "commerce:read",
  "commerce:write",
]);

export const API_KEY_PREFIX_LABEL = "pk_live";
const API_KEY_PREFIX_BYTES = 6; // 12 hex
const API_KEY_SECRET_BYTES = 32; // 256 bits
const API_KEY_FORMAT_RE = /^pk_live_([0-9a-f]{12})_([0-9a-f]{64})$/;
const API_KEY_NAME_MAX = 80;

/** True solo si todos los scopes son conocidos y la lista no esta vacia. */
export function isValidScopeList(scopes) {
  if (!Array.isArray(scopes) || scopes.length === 0) return false;
  return scopes.every((scope) => typeof scope === "string" && API_KEY_SCOPES.includes(scope));
}

/** Normaliza scopes: deduplica, ordena y rechaza cualquier valor desconocido. */
export function normalizeScopes(scopes) {
  if (!isValidScopeList(scopes)) return null;
  return [...new Set(scopes)].sort();
}

export function hasScope(grantedScopes, requiredScope) {
  if (!Array.isArray(grantedScopes) || typeof requiredScope !== "string") return false;
  return grantedScopes.includes(requiredScope);
}

export function hashApiKey(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

/** Genera una key nueva. Devuelve el token una unica vez junto a su hash. */
export function generateApiKey() {
  const prefix = randomBytes(API_KEY_PREFIX_BYTES).toString("hex");
  const secret = randomBytes(API_KEY_SECRET_BYTES).toString("hex");
  const token = `${API_KEY_PREFIX_LABEL}_${prefix}_${secret}`;
  return { token, keyPrefix: prefix, keyHash: hashApiKey(token) };
}

export function parseApiKeyToken(token) {
  if (typeof token !== "string") return null;
  const match = token.match(API_KEY_FORMAT_RE);
  if (!match) return null;
  return { keyPrefix: match[1], token };
}

/** Bearer token del header Authorization, o null. */
export function bearerTokenFromRequest(request) {
  const header = request?.headers?.get?.("authorization") || request?.headers?.get?.("Authorization") || "";
  const match = String(header).match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : null;
}

function rowToApiKey(row) {
  if (!row) return null;
  let scopes = [];
  try {
    const parsed = JSON.parse(row.scopes_json || "[]");
    if (Array.isArray(parsed)) scopes = parsed.filter((scope) => API_KEY_SCOPES.includes(scope));
  } catch {
    scopes = [];
  }
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.key_prefix,
    scopes,
    createdBy: row.created_by ?? null,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at ?? null,
    expiresAt: row.expires_at ?? null,
    revokedAt: row.revoked_at ?? null,
  };
}

const API_KEY_COLUMNS =
  "id, name, key_prefix, scopes_json, created_by, created_at, last_used_at, expires_at, revoked_at";

class D1ApiKeysStore {
  constructor(db) {
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.db.prepare(API_KEYS_TABLE_DDL).bind().run();
        await this.db.prepare(API_KEYS_PREFIX_INDEX_DDL).bind().run();
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async create(record) {
    await this.ensureSchema();
    await this.db
      .prepare(
        "INSERT INTO api_keys (id, name, key_prefix, key_hash, scopes_json, created_by, created_at, expires_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(
        record.id,
        record.name,
        record.keyPrefix,
        record.keyHash,
        JSON.stringify(record.scopes),
        record.createdBy,
        record.createdAt,
        record.expiresAt
      )
      .run();
    return this.get(record.id);
  }

  async get(id) {
    await this.ensureSchema();
    const row = await this.db.prepare(`SELECT ${API_KEY_COLUMNS} FROM api_keys WHERE id = ? LIMIT 1`).bind(id).first();
    return rowToApiKey(row);
  }

  async getByHash(keyHash) {
    await this.ensureSchema();
    const row = await this.db
      .prepare(`SELECT ${API_KEY_COLUMNS}, key_hash FROM api_keys WHERE key_hash = ? LIMIT 1`)
      .bind(keyHash)
      .first();
    return row ?? null;
  }

  async list() {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare(`SELECT ${API_KEY_COLUMNS} FROM api_keys ORDER BY created_at DESC LIMIT 200`)
      .bind()
      .all();
    return (results ?? []).map(rowToApiKey);
  }

  async revoke(id, at = new Date().toISOString()) {
    await this.ensureSchema();
    const result = await this.db
      .prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .bind(at, id)
      .run();
    return Number(result?.meta?.changes ?? 0) > 0;
  }

  async touchLastUsed(id, at = new Date().toISOString()) {
    await this.ensureSchema();
    await this.db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").bind(at, id).run();
  }
}

class SqliteApiKeysStore {
  constructor(db) {
    this.db = db;
    this.db.exec(API_KEYS_TABLE_DDL);
    this.db.exec(API_KEYS_PREFIX_INDEX_DDL);
  }

  async create(record) {
    this.db
      .prepare(
        "INSERT INTO api_keys (id, name, key_prefix, key_hash, scopes_json, created_by, created_at, expires_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .run(
        record.id,
        record.name,
        record.keyPrefix,
        record.keyHash,
        JSON.stringify(record.scopes),
        record.createdBy,
        record.createdAt,
        record.expiresAt
      );
    return this.get(record.id);
  }

  async get(id) {
    return rowToApiKey(this.db.prepare(`SELECT ${API_KEY_COLUMNS} FROM api_keys WHERE id = ? LIMIT 1`).get(id));
  }

  async getByHash(keyHash) {
    return this.db.prepare(`SELECT ${API_KEY_COLUMNS}, key_hash FROM api_keys WHERE key_hash = ? LIMIT 1`).get(keyHash) ?? null;
  }

  async list() {
    return this.db
      .prepare(`SELECT ${API_KEY_COLUMNS} FROM api_keys ORDER BY created_at DESC LIMIT 200`)
      .all()
      .map(rowToApiKey);
  }

  async revoke(id, at = new Date().toISOString()) {
    const info = this.db
      .prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .run(at, id);
    return Number(info?.changes ?? 0) > 0;
  }

  async touchLastUsed(id, at = new Date().toISOString()) {
    this.db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").run(at, id);
  }
}

export async function createApiKeysStore(env = {}) {
  if (env?.DB) return new D1ApiKeysStore(env.DB);
  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return new SqliteApiKeysStore(db);
  }
  return null;
}

/** Alta de una key. Valida nombre y scopes fail-closed. */
export async function createApiKeyRecord(store, { name, scopes, createdBy = null, expiresAt = null } = {}) {
  const cleanName = typeof name === "string" ? name.trim() : "";
  if (!cleanName || cleanName.length > API_KEY_NAME_MAX) {
    return { ok: false, error: "invalid_name", status: 400 };
  }
  const normalizedScopes = normalizeScopes(scopes);
  if (!normalizedScopes) return { ok: false, error: "invalid_scopes", status: 400 };
  if (expiresAt !== null && expiresAt !== undefined) {
    const parsed = Date.parse(expiresAt);
    if (!Number.isFinite(parsed)) return { ok: false, error: "invalid_expires_at", status: 400 };
  }

  const generated = generateApiKey();
  const record = {
    id: crypto.randomUUID(),
    name: cleanName,
    keyPrefix: generated.keyPrefix,
    keyHash: generated.keyHash,
    scopes: normalizedScopes,
    createdBy,
    createdAt: new Date().toISOString(),
    expiresAt: expiresAt ?? null,
  };
  const stored = await store.create(record);
  // El token completo solo existe en esta respuesta.
  return { ok: true, apiKey: stored, token: generated.token };
}

/**
 * Verificacion de una API key contra un scope requerido.
 *
 * Devuelve { ok: true, apiKey } o { ok: false, status, error }:
 *   - 401 sin credencial / token con formato invalido / key desconocida,
 *     revocada o vencida (nunca se distingue cual de las cuatro: no filtra
 *     informacion sobre keys existentes).
 *   - 403 cuando la key es valida pero no tiene el scope pedido.
 *
 * `dbOrEnv` acepta el binding/env (se resuelve el store) o un store ya creado.
 */
export async function verifyApiKey(request, requiredScope, dbOrEnv) {
  if (typeof requiredScope !== "string" || !API_KEY_SCOPES.includes(requiredScope)) {
    return { ok: false, status: 500, error: "invalid_required_scope" };
  }

  const token = bearerTokenFromRequest(request);
  if (!token) return { ok: false, status: 401, error: "missing_api_key" };
  const parsed = parseApiKeyToken(token);
  if (!parsed) return { ok: false, status: 401, error: "invalid_api_key" };

  const store = typeof dbOrEnv?.getByHash === "function" ? dbOrEnv : await createApiKeysStore(dbOrEnv ?? {});
  if (!store) return { ok: false, status: 501, error: "not_configured" };

  const computed = hashApiKey(token);
  const row = await store.getByHash(computed);
  if (!row) return { ok: false, status: 401, error: "invalid_api_key" };

  // Comparacion en tiempo constante: aunque la busqueda ya fue por hash, no
  // se confia en el early-exit del motor de base de datos.
  const stored = Buffer.from(String(row.key_hash), "utf8");
  const candidate = Buffer.from(computed, "utf8");
  if (stored.length !== candidate.length || !timingSafeEqual(stored, candidate)) {
    return { ok: false, status: 401, error: "invalid_api_key" };
  }

  if (row.revoked_at) return { ok: false, status: 401, error: "invalid_api_key" };
  if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) {
    return { ok: false, status: 401, error: "invalid_api_key" };
  }

  const apiKey = rowToApiKey(row);
  if (!hasScope(apiKey.scopes, requiredScope)) {
    return { ok: false, status: 403, error: "insufficient_scope", apiKey };
  }

  // last_used_at es telemetria: un fallo al escribirlo nunca invalida la key.
  try {
    await store.touchLastUsed(apiKey.id);
  } catch {
    // best-effort
  }

  return { ok: true, apiKey };
}
