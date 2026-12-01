// Store dual D1/SQLite para `site_settings` (clave/valor con updated_at).
// Reutiliza la tabla existente (schema-additions/site-settings.sql); las
// claves de trust (ver src/lib/trust-policy-core.mjs) viven aca con defaults
// seguros en codigo cuando no hay fila.
import { openSqlite } from "@portaless/sqlite-driver";

const TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS site_settings (" +
  "key TEXT PRIMARY KEY, " +
  "value TEXT NOT NULL DEFAULT '', " +
  "updated_at TEXT NOT NULL)";

async function d1Run(db, sql, params = []) {
  await db.prepare(sql).bind(...params).run();
}

async function d1All(db, sql, params = []) {
  const res = await db.prepare(sql).bind(...params).all();
  return Array.isArray(res?.results) ? res.results : [];
}

async function d1One(db, sql, params = []) {
  const res = await db.prepare(sql).bind(...params).all();
  const rows = Array.isArray(res?.results) ? res.results : [];
  return rows[0] ?? null;
}

class D1SiteSettingsStore {
  constructor(db) {
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = d1Run(this.db, TABLE_DDL).catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async get(key) {
    await this.ensureSchema();
    const row = await d1One(this.db, "SELECT value, updated_at FROM site_settings WHERE key = ?", [key]);
    return row ? { key, value: row.value, updatedAt: row.updated_at } : null;
  }

  async list() {
    await this.ensureSchema();
    const rows = await d1All(this.db, "SELECT key, value, updated_at FROM site_settings ORDER BY key");
    return rows.map((r) => ({ key: r.key, value: r.value, updatedAt: r.updated_at }));
  }

  async set(key, value) {
    await this.ensureSchema();
    const now = new Date().toISOString();
    await d1Run(
      this.db,
      "INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      [key, String(value), now]
    );
    return { key, value: String(value), updatedAt: now };
  }
}

class SqliteSiteSettingsStore {
  constructor(db) {
    this.db = db;
    this.db.exec(TABLE_DDL);
  }

  async get(key) {
    const row = this.db.prepare("SELECT value, updated_at FROM site_settings WHERE key = ?").get(key);
    return row ? { key, value: row.value, updatedAt: row.updated_at } : null;
  }

  async list() {
    return this.db
      .prepare("SELECT key, value, updated_at FROM site_settings ORDER BY key")
      .all()
      .map((r) => ({ key: r.key, value: r.value, updatedAt: r.updated_at }));
  }

  async set(key, value) {
    const now = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, ?) " +
          "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
      )
      .run(key, String(value), now);
    return { key, value: String(value), updatedAt: now };
  }
}

export async function createSiteSettingsStore(env = {}) {
  if (env?.DB) return new D1SiteSettingsStore(env.DB);
  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return new SqliteSiteSettingsStore(db);
  }
  return null;
}
