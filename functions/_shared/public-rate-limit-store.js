// D1 & SQLite persistent rate limiter for PUBLIC endpoints (votes,
// webmentions, newsletter). Generalizes the `auth_rate_limits` pattern
// (packages/auth/src/stores/d1-ephemeral-auth-store.ts) to a shared store with
// per-bucket namespace and hashed keys:
//
//   public_rate_limits (bucket, key_hash, window_start) PK + count
//
// - `key_hash` is SHA-256 of the client IP/identifier -- never the raw value.
// - Fixed windows (window_start in ms since epoch): a new window starts a new
//   row, so the counter resets naturally when the window expires; expired
//   windows are deleted opportunistically (only when a key rolls over to a new
//   window, not on every hit).
// - The atomic bump is a single `INSERT ... ON CONFLICT DO UPDATE ... RETURNING
//   count`, so two concurrent isolates sharing the same database cannot skip
//   the limit (same property as the auth stores).
// - Fail-safe and honest: if no storage backend is configured (static-only
//   deployments) or the storage errors mid-request, the check falls back to a
//   per-isolate in-memory limiter instead of crashing with an uncontrolled 500.
//   The response marks `persistent: false` so callers/tests can tell.

import { createHash } from "node:crypto";
import { openSqlite } from "@portaless/sqlite-driver";
import {
  PUBLIC_RATE_LIMITS_TABLE_DDL,
  PUBLIC_RATE_LIMITS_WINDOW_INDEX_DDL,
} from "@portaless/persistence-migrations/ddl";

export const PUBLIC_RATE_LIMIT_DEFAULT_WINDOW_MS = 15 * 60 * 1000;

const UPSERT_SQL =
  "INSERT INTO public_rate_limits (bucket, key_hash, window_start, count) VALUES (?, ?, ?, 1) " +
  "ON CONFLICT(bucket, key_hash, window_start) DO UPDATE SET count = count + 1 RETURNING count";

/** SHA-256 of the raw key (IP or identifier). Never store or log the raw value. */
export function hashPublicRateLimitKey(rawKey) {
  if (rawKey === undefined || rawKey === null || String(rawKey).trim() === "") {
    return "missing";
  }
  return createHash("sha256").update(String(rawKey)).digest("hex");
}

class D1PublicRateLimitStore {
  constructor(db) {
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.db.prepare(PUBLIC_RATE_LIMITS_TABLE_DDL).bind().run();
        await this.db.prepare(PUBLIC_RATE_LIMITS_WINDOW_INDEX_DDL).bind().run();
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async hit(bucket, keyHash, windowStart) {
    await this.ensureSchema();
    const row = await this.db
      .prepare(UPSERT_SQL)
      .bind(bucket, keyHash, windowStart)
      .first();
    const count = row ? Number(row.count) : 1;
    if (count === 1) {
      // Nueva ventana para esta clave: limpieza oportunista de ventanas
      // expiradas SOLO de este bucket. Una ventana corta (1 min) no puede
      // borrar el contador vivo de una ventana larga (15 min) del mismo nodo.
      await this.db
        .prepare("DELETE FROM public_rate_limits WHERE bucket = ? AND window_start < ?")
        .bind(bucket, windowStart)
        .run();
    }
    return count;
  }

  async cleanupExpired(windowStart) {
    await this.ensureSchema();
    await this.db
      .prepare("DELETE FROM public_rate_limits WHERE window_start < ?")
      .bind(windowStart)
      .run();
  }

  async close() {
    // D1 has no client-side handle to close.
  }
}

class SqlitePublicRateLimitStore {
  constructor(db) {
    this.db = db;
    this.db.exec(PUBLIC_RATE_LIMITS_TABLE_DDL);
    this.db.exec(PUBLIC_RATE_LIMITS_WINDOW_INDEX_DDL);
  }

  async hit(bucket, keyHash, windowStart) {
    const row = this.db.prepare(UPSERT_SQL).get(bucket, keyHash, windowStart);
    const count = row ? Number(row.count) : 1;
    if (count === 1) {
      // Nueva ventana para esta clave: limpieza oportunista de ventanas
      // expiradas SOLO de este bucket (misma semantica que D1).
      this.db.prepare("DELETE FROM public_rate_limits WHERE bucket = ? AND window_start < ?").run(bucket, windowStart);
    }
    return count;
  }

  async cleanupExpired(windowStart) {
    this.db.prepare("DELETE FROM public_rate_limits WHERE window_start < ?").run(windowStart);
  }

  async close() {
    this.db?.close?.();
  }
}

// Per-isolate fallback when no persistent storage is available (or fails).
// Same semantics as the old per-endpoint Maps: honest best-effort only.
const fallbackBuckets = new Map();

export function resetPublicRateLimitFallbackForTests() {
  fallbackBuckets.clear();
}

function fallbackHit(bucket, keyHash, windowStart) {
  const key = `${bucket}|${keyHash}`;
  const entry = fallbackBuckets.get(key);
  if (!entry || entry.windowStart !== windowStart) {
    // Poda acotada: ventanas expiradas y, si el mapa crece, la clave mas vieja.
    if (fallbackBuckets.size > 10_000) {
      for (const [k, e] of fallbackBuckets) {
        if (e.windowStart < windowStart) fallbackBuckets.delete(k);
      }
      while (fallbackBuckets.size >= 10_000) {
        const oldest = fallbackBuckets.keys().next().value;
        fallbackBuckets.delete(oldest);
      }
    }
    fallbackBuckets.set(key, { windowStart, count: 1 });
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

/** D1 (env.DB) -> SQLite (env.PORTALESS_SQLITE_PATH) -> null (fallback). */
export async function createPublicRateLimitStore(env = {}) {
  if (env?.DB) return new D1PublicRateLimitStore(env.DB);
  const dbPath = env?.PORTALESS_SQLITE_PATH || env?.PORTALESS_DB_PATH;
  if (dbPath) {
    const db = await openSqlite(dbPath);
    return new SqlitePublicRateLimitStore(db);
  }
  return null;
}

/**
 * Persistent fixed-window rate limit check for a public endpoint.
 * Never throws: on storage failure it degrades to the per-isolate fallback.
 *
 * Returns { allowed, retryAfterSec, count, persistent }.
 */
export async function checkPublicRateLimit({
  env = {},
  bucket,
  key,
  max,
  windowMs = PUBLIC_RATE_LIMIT_DEFAULT_WINDOW_MS,
  now = Date.now(),
}) {
  const limit = Math.max(1, Number(max) || 1);
  const windowMsSafe = Math.max(1000, Number(windowMs) || PUBLIC_RATE_LIMIT_DEFAULT_WINDOW_MS);
  const windowStart = Math.floor(now / windowMsSafe) * windowMsSafe;
  const keyHash = hashPublicRateLimitKey(key);

  let store = null;
  try {
    store = await createPublicRateLimitStore(env);
  } catch {
    store = null;
  }

  if (store) {
    try {
      const count = await store.hit(bucket, keyHash, windowStart);
      if (count > limit) {
        const retryAfterSec = Math.max(1, Math.ceil((windowStart + windowMsSafe - now) / 1000));
        await store.close();
        return { allowed: false, retryAfterSec, count, persistent: true };
      }
      await store.close();
      return { allowed: true, retryAfterSec: 0, count, persistent: true };
    } catch {
      // Storage error mid-check: fall through to the in-memory fallback
      // instead of failing the request with an uncontrolled 500.
      try {
        await store.close();
      } catch {
        // ignore
      }
    }
  }

  const count = fallbackHit(bucket, keyHash, windowStart);
  if (count > limit) {
    const retryAfterSec = Math.max(1, Math.ceil((windowStart + windowMsSafe - now) / 1000));
    return { allowed: false, retryAfterSec, count, persistent: false };
  }
  return { allowed: true, retryAfterSec: 0, count, persistent: false };
}
