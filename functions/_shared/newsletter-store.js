// D1 & SQLite storage adapter for Sovereign Newsletter:
// - newsletter_subscribers (hashed tokens only)
// - newsletter_deliveries (audit trail of sent newsletters)
// - provider config & AES-GCM encrypted apiKey in deployment_credentials

import { openSqlite } from "@portaless/sqlite-driver";
import { createDeploymentOAuthStore } from "@portaless/deploy-engine/oauth-store";
import { decryptToken, encryptToken } from "@portaless/deploy-engine/token-crypto";
import {
  NEWSLETTER_DELIVERIES_SLUG_INDEX_DDL,
  NEWSLETTER_DELIVERIES_TABLE_DDL,
  NEWSLETTER_SUBSCRIBERS_CONFIRM_INDEX_DDL,
  NEWSLETTER_SUBSCRIBERS_STATUS_INDEX_DDL,
  NEWSLETTER_SUBSCRIBERS_TABLE_DDL,
  NEWSLETTER_SUBSCRIBERS_UNSUB_INDEX_DDL,
} from "@portaless/persistence-migrations/ddl";

const NEWSLETTER_CRED_KEY = "newsletter:provider";
const NEWSLETTER_HMAC_KEY = "newsletter:unsub_hmac_key";

export async function hashNewsletterToken(raw) {
  const bytes = new TextEncoder().encode(String(raw || ""));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function generateOpaqueToken(byteLength = 24) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function signHmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function rowToSubscriber(row) {
  return {
    id: row.id,
    email: row.email,
    status: row.status,
    createdAt: row.created_at,
    confirmedAt: row.confirmed_at || null,
    unsubscribedAt: row.unsubscribed_at || null,
    updatedAt: row.updated_at,
  };
}

function rowToDelivery(row) {
  return {
    id: row.id,
    slug: row.slug,
    provider: row.provider,
    subject: row.subject,
    recipientCount: Number(row.recipient_count || 0),
    sentCount: Number(row.sent_count || 0),
    failedCount: Number(row.failed_count || 0),
    sentBy: row.sent_by,
    sentAt: row.sent_at,
  };
}

class D1NewsletterStore {
  constructor(db) {
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.db.prepare(NEWSLETTER_SUBSCRIBERS_TABLE_DDL).bind().run();
        await this.db.prepare(NEWSLETTER_SUBSCRIBERS_STATUS_INDEX_DDL).bind().run();
        await this.db.prepare(NEWSLETTER_SUBSCRIBERS_CONFIRM_INDEX_DDL).bind().run();
        await this.db.prepare(NEWSLETTER_SUBSCRIBERS_UNSUB_INDEX_DDL).bind().run();
        await this.db.prepare(NEWSLETTER_DELIVERIES_TABLE_DDL).bind().run();
        await this.db.prepare(NEWSLETTER_DELIVERIES_SLUG_INDEX_DDL).bind().run();
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async upsertPendingSubscriber(email, confirmTokenHash, unsubTokenHash) {
    await this.ensureSchema();
    const now = new Date().toISOString();
    const existing = await this.db
      .prepare("SELECT * FROM newsletter_subscribers WHERE email = ?")
      .bind(email)
      .first();
    if (existing) {
      if (existing.status === "confirmed") {
        return { outcome: "already_confirmed", subscriber: rowToSubscriber(existing) };
      }
      await this.db
        .prepare(
          "UPDATE newsletter_subscribers SET status = 'pending', confirm_token_hash = ?, unsubscribe_token_hash = ?, unsubscribed_at = NULL, updated_at = ? WHERE id = ?",
        )
        .bind(confirmTokenHash, unsubTokenHash, now, existing.id)
        .run();
      const updated = await this.db
        .prepare("SELECT * FROM newsletter_subscribers WHERE id = ?")
        .bind(existing.id)
        .first();
      return { outcome: "pending", subscriber: rowToSubscriber(updated) };
    }
    const id = crypto.randomUUID();
    await this.db
      .prepare(
        "INSERT INTO newsletter_subscribers (id, email, status, confirm_token_hash, unsubscribe_token_hash, created_at, confirmed_at, unsubscribed_at, updated_at) VALUES (?, ?, 'pending', ?, ?, ?, NULL, NULL, ?)",
      )
      .bind(id, email, confirmTokenHash, unsubTokenHash, now, now)
      .run();
    const created = await this.db
      .prepare("SELECT * FROM newsletter_subscribers WHERE id = ?")
      .bind(id)
      .first();
    return { outcome: "pending", subscriber: rowToSubscriber(created) };
  }

  async confirmByTokenHash(confirmTokenHash) {
    await this.ensureSchema();
    const row = await this.db
      .prepare("SELECT * FROM newsletter_subscribers WHERE confirm_token_hash = ?")
      .bind(confirmTokenHash)
      .first();
    if (!row) return null;
    const now = new Date().toISOString();
    await this.db
      .prepare(
        "UPDATE newsletter_subscribers SET status = 'confirmed', confirm_token_hash = NULL, confirmed_at = COALESCE(confirmed_at, ?), updated_at = ? WHERE id = ?",
      )
      .bind(now, now, row.id)
      .run();
    const updated = await this.db
      .prepare("SELECT * FROM newsletter_subscribers WHERE id = ?")
      .bind(row.id)
      .first();
    return updated ? rowToSubscriber(updated) : null;
  }

  async unsubscribeByTokenHash(unsubTokenHash) {
    await this.ensureSchema();
    const row = await this.db
      .prepare("SELECT * FROM newsletter_subscribers WHERE unsubscribe_token_hash = ?")
      .bind(unsubTokenHash)
      .first();
    if (!row) return null;
    return this.unsubscribeById(row.id);
  }

  async unsubscribeById(id) {
    await this.ensureSchema();
    const row = await this.db
      .prepare("SELECT * FROM newsletter_subscribers WHERE id = ?")
      .bind(id)
      .first();
    if (!row) return null;
    const now = new Date().toISOString();
    await this.db
      .prepare(
        "UPDATE newsletter_subscribers SET status = 'unsubscribed', confirm_token_hash = NULL, unsubscribed_at = ?, updated_at = ? WHERE id = ?",
      )
      .bind(now, now, row.id)
      .run();
    const updated = await this.db
      .prepare("SELECT * FROM newsletter_subscribers WHERE id = ?")
      .bind(row.id)
      .first();
    return updated ? rowToSubscriber(updated) : null;
  }

  async listSubscribers() {
    await this.ensureSchema();
    const res = await this.db
      .prepare("SELECT * FROM newsletter_subscribers ORDER BY created_at DESC")
      .bind()
      .all();
    return (res.results || []).map(rowToSubscriber);
  }

  async listConfirmedSubscribers() {
    await this.ensureSchema();
    const res = await this.db
      .prepare("SELECT * FROM newsletter_subscribers WHERE status = 'confirmed' ORDER BY created_at ASC")
      .bind()
      .all();
    return (res.results || []).map(rowToSubscriber);
  }

  async getCounts() {
    await this.ensureSchema();
    const res = await this.db
      .prepare("SELECT status, COUNT(*) as cnt FROM newsletter_subscribers GROUP BY status")
      .bind()
      .all();
    const counts = { confirmed: 0, pending: 0, unsubscribed: 0, total: 0 };
    for (const row of res.results || []) {
      const cnt = Number(row.cnt || 0);
      if (row.status === "confirmed") counts.confirmed = cnt;
      else if (row.status === "pending") counts.pending = cnt;
      else if (row.status === "unsubscribed") counts.unsubscribed = cnt;
      counts.total += cnt;
    }
    return counts;
  }

  async deleteSubscriber(id) {
    await this.ensureSchema();
    const res = await this.db
      .prepare("DELETE FROM newsletter_subscribers WHERE id = ?")
      .bind(id)
      .run();
    return Number(res?.meta?.changes || 0) > 0;
  }

  async getLatestDeliveryBySlug(slug) {
    await this.ensureSchema();
    const row = await this.db
      .prepare("SELECT * FROM newsletter_deliveries WHERE slug = ? ORDER BY sent_at DESC LIMIT 1")
      .bind(slug)
      .first();
    return row ? rowToDelivery(row) : null;
  }

  async listDeliveries(limit = 50) {
    await this.ensureSchema();
    const res = await this.db
      .prepare("SELECT * FROM newsletter_deliveries ORDER BY sent_at DESC LIMIT ?")
      .bind(limit)
      .all();
    return (res.results || []).map(rowToDelivery);
  }

  async recordDelivery(input) {
    await this.ensureSchema();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await this.db
      .prepare(
        "INSERT INTO newsletter_deliveries (id, slug, provider, subject, recipient_count, sent_count, failed_count, sent_by, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        id,
        input.slug,
        input.provider,
        input.subject,
        Number(input.recipientCount || 0),
        Number(input.sentCount || 0),
        Number(input.failedCount || 0),
        input.sentBy || "admin",
        now,
      )
      .run();
    const created = await this.db
      .prepare("SELECT * FROM newsletter_deliveries WHERE id = ?")
      .bind(id)
      .first();
    return rowToDelivery(created);
  }
}

class SqliteNewsletterStore {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.dbPromise = null;
  }

  async getDb() {
    if (!this.dbPromise) {
      this.dbPromise = (async () => {
        const db = await openSqlite(this.dbPath);
        db.exec(NEWSLETTER_SUBSCRIBERS_TABLE_DDL);
        db.exec(NEWSLETTER_SUBSCRIBERS_STATUS_INDEX_DDL);
        db.exec(NEWSLETTER_SUBSCRIBERS_CONFIRM_INDEX_DDL);
        db.exec(NEWSLETTER_SUBSCRIBERS_UNSUB_INDEX_DDL);
        db.exec(NEWSLETTER_DELIVERIES_TABLE_DDL);
        db.exec(NEWSLETTER_DELIVERIES_SLUG_INDEX_DDL);
        return db;
      })();
    }
    return this.dbPromise;
  }

  async upsertPendingSubscriber(email, confirmTokenHash, unsubTokenHash) {
    const db = await this.getDb();
    const now = new Date().toISOString();
    const existing = db.prepare("SELECT * FROM newsletter_subscribers WHERE email = ?").get(email);
    if (existing) {
      if (existing.status === "confirmed") {
        return { outcome: "already_confirmed", subscriber: rowToSubscriber(existing) };
      }
      db.prepare(
        "UPDATE newsletter_subscribers SET status = 'pending', confirm_token_hash = ?, unsubscribe_token_hash = ?, unsubscribed_at = NULL, updated_at = ? WHERE id = ?",
      ).run(confirmTokenHash, unsubTokenHash, now, existing.id);
      const updated = db.prepare("SELECT * FROM newsletter_subscribers WHERE id = ?").get(existing.id);
      return { outcome: "pending", subscriber: rowToSubscriber(updated) };
    }
    const id = crypto.randomUUID();
    db.prepare(
      "INSERT INTO newsletter_subscribers (id, email, status, confirm_token_hash, unsubscribe_token_hash, created_at, confirmed_at, unsubscribed_at, updated_at) VALUES (?, ?, 'pending', ?, ?, ?, NULL, NULL, ?)",
    ).run(id, email, confirmTokenHash, unsubTokenHash, now, now);
    const created = db.prepare("SELECT * FROM newsletter_subscribers WHERE id = ?").get(id);
    return { outcome: "pending", subscriber: rowToSubscriber(created) };
  }

  async confirmByTokenHash(confirmTokenHash) {
    const db = await this.getDb();
    const row = db
      .prepare("SELECT * FROM newsletter_subscribers WHERE confirm_token_hash = ?")
      .get(confirmTokenHash);
    if (!row) return null;
    const now = new Date().toISOString();
    db.prepare(
      "UPDATE newsletter_subscribers SET status = 'confirmed', confirm_token_hash = NULL, confirmed_at = COALESCE(confirmed_at, ?), updated_at = ? WHERE id = ?",
    ).run(now, now, row.id);
    const updated = db.prepare("SELECT * FROM newsletter_subscribers WHERE id = ?").get(row.id);
    return updated ? rowToSubscriber(updated) : null;
  }

  async unsubscribeByTokenHash(unsubTokenHash) {
    const db = await this.getDb();
    const row = db
      .prepare("SELECT * FROM newsletter_subscribers WHERE unsubscribe_token_hash = ?")
      .get(unsubTokenHash);
    if (!row) return null;
    return this.unsubscribeById(row.id);
  }

  async unsubscribeById(id) {
    const db = await this.getDb();
    const row = db.prepare("SELECT * FROM newsletter_subscribers WHERE id = ?").get(id);
    if (!row) return null;
    const now = new Date().toISOString();
    db.prepare(
      "UPDATE newsletter_subscribers SET status = 'unsubscribed', confirm_token_hash = NULL, unsubscribed_at = ?, updated_at = ? WHERE id = ?",
    ).run(now, now, row.id);
    const updated = db.prepare("SELECT * FROM newsletter_subscribers WHERE id = ?").get(row.id);
    return updated ? rowToSubscriber(updated) : null;
  }

  async listSubscribers() {
    const db = await this.getDb();
    return db.prepare("SELECT * FROM newsletter_subscribers ORDER BY created_at DESC").all().map(rowToSubscriber);
  }

  async listConfirmedSubscribers() {
    const db = await this.getDb();
    return db
      .prepare("SELECT * FROM newsletter_subscribers WHERE status = 'confirmed' ORDER BY created_at ASC")
      .all()
      .map(rowToSubscriber);
  }

  async getCounts() {
    const db = await this.getDb();
    const rows = db.prepare("SELECT status, COUNT(*) as cnt FROM newsletter_subscribers GROUP BY status").all();
    const counts = { confirmed: 0, pending: 0, unsubscribed: 0, total: 0 };
    for (const row of rows) {
      const cnt = Number(row.cnt || 0);
      if (row.status === "confirmed") counts.confirmed = cnt;
      else if (row.status === "pending") counts.pending = cnt;
      else if (row.status === "unsubscribed") counts.unsubscribed = cnt;
      counts.total += cnt;
    }
    return counts;
  }

  async deleteSubscriber(id) {
    const db = await this.getDb();
    const res = db.prepare("DELETE FROM newsletter_subscribers WHERE id = ?").run(id);
    return Number(res?.changes || 0) > 0;
  }

  async getLatestDeliveryBySlug(slug) {
    const db = await this.getDb();
    const row = db
      .prepare("SELECT * FROM newsletter_deliveries WHERE slug = ? ORDER BY sent_at DESC LIMIT 1")
      .get(slug);
    return row ? rowToDelivery(row) : null;
  }

  async listDeliveries(limit = 50) {
    const db = await this.getDb();
    return db
      .prepare("SELECT * FROM newsletter_deliveries ORDER BY sent_at DESC LIMIT ?")
      .all(limit)
      .map(rowToDelivery);
  }

  async recordDelivery(input) {
    const db = await this.getDb();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO newsletter_deliveries (id, slug, provider, subject, recipient_count, sent_count, failed_count, sent_by, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      id,
      input.slug,
      input.provider,
      input.subject,
      Number(input.recipientCount || 0),
      Number(input.sentCount || 0),
      Number(input.failedCount || 0),
      input.sentBy || "admin",
      now,
    );
    const created = db.prepare("SELECT * FROM newsletter_deliveries WHERE id = ?").get(id);
    return rowToDelivery(created);
  }
}

export function createNewsletterStore(env) {
  if (env && env.DB) {
    return new D1NewsletterStore(env.DB);
  }
  const dbPath =
    (env && (env.PORTALESS_SQLITE_PATH || env.PORTALESS_DB_PATH)) || ".portaless/portaless.db";
  return new SqliteNewsletterStore(dbPath);
}

function oauthEnv(env) {
  if (!env) return {};
  if (env.PORTALESS_SQLITE_PATH || env.DB) return env;
  if (env.PORTALESS_DB_PATH) {
    return { ...env, PORTALESS_SQLITE_PATH: env.PORTALESS_DB_PATH };
  }
  return env;
}

function getEncryptionKey(env) {
  const key = env && env.PORTALESS_OAUTH_TOKEN_ENCRYPTION_KEY;
  if (!key || typeof key !== "string" || key.length < 32) {
    return null;
  }
  return key;
}

export async function getNewsletterProviderConfig(env) {
  const oauthStore = await createDeploymentOAuthStore(oauthEnv(env));
  if (!oauthStore) return null;
  const row = await oauthStore.getCredential(NEWSLETTER_CRED_KEY);
  if (!row) return null;

  let meta = {};
  try {
    meta = JSON.parse(row.accountLogin || "{}");
  } catch {
    meta = {};
  }

  let apiKey = "";
  if (row.accessTokenEnc) {
    const key = getEncryptionKey(env);
    if (!key) {
      throw new Error("PORTALESS_OAUTH_TOKEN_ENCRYPTION_KEY requerida para descifrar apiKey de newsletter");
    }
    apiKey = await decryptToken(row.accessTokenEnc, key);
  }

  return {
    provider: meta.provider || "",
    fromEmail: meta.fromEmail || "",
    fromName: meta.fromName || "",
    endpointUrl: meta.endpointUrl || "",
    apiKey,
    hasApiKey: Boolean(row.accessTokenEnc),
    connectedBy: row.connectedBy || "",
    updatedAt: row.updatedAt || "",
  };
}

export async function saveNewsletterProviderConfig(env, input, actor = "admin") {
  const oauthStore = await createDeploymentOAuthStore(oauthEnv(env));
  if (!oauthStore) {
    throw new Error("Persistencia no disponible para guardar configuración de newsletter");
  }

  const existing = await oauthStore.getCredential(NEWSLETTER_CRED_KEY);
  let encryptedApiKey = "";

  if (typeof input.apiKey === "string" && input.apiKey.trim()) {
    const key = getEncryptionKey(env);
    if (!key) {
      throw new Error("PORTALESS_OAUTH_TOKEN_ENCRYPTION_KEY (min 32 chars) requerida para cifrar apiKey");
    }
    encryptedApiKey = await encryptToken(input.apiKey.trim(), key);
  } else if (existing && existing.accessTokenEnc && input.preserveExistingApiKey !== false) {
    encryptedApiKey = existing.accessTokenEnc;
  }

  await oauthStore.saveCredential({
    provider: NEWSLETTER_CRED_KEY,
    accountLogin: JSON.stringify({
      provider: input.provider,
      fromEmail: input.fromEmail,
      fromName: input.fromName || "",
      endpointUrl: input.endpointUrl || "",
    }),
    accessTokenEnc: encryptedApiKey,
    refreshTokenEnc: null,
    accessExpiresAt: null,
    refreshExpiresAt: null,
    connectedBy: actor,
    updatedAt: new Date().toISOString(),
  });
}

export async function deleteNewsletterProviderConfig(env) {
  const oauthStore = await createDeploymentOAuthStore(oauthEnv(env));
  if (!oauthStore) return;
  await oauthStore.deleteCredential(NEWSLETTER_CRED_KEY);
}

async function getOrCreateUnsubHmacSecret(env) {
  const envSecret =
    (env && env.PORTALESS_OAUTH_TOKEN_ENCRYPTION_KEY) ||
    (env && env.PORTALESS_SESSION_SECRET) ||
    (env && env.IP_HASH_SALT);
  if (typeof envSecret === "string" && envSecret.length >= 16) {
    return envSecret;
  }
  const oauthStore = await createDeploymentOAuthStore(oauthEnv(env));
  if (oauthStore) {
    const row = await oauthStore.getCredential(NEWSLETTER_HMAC_KEY);
    if (row && row.accessTokenEnc) {
      return row.accessTokenEnc;
    }
    const generated = generateOpaqueToken(32);
    await oauthStore.saveCredential({
      provider: NEWSLETTER_HMAC_KEY,
      accountLogin: "hmac",
      accessTokenEnc: generated,
      refreshTokenEnc: null,
      accessExpiresAt: null,
      refreshExpiresAt: null,
      connectedBy: "system",
      updatedAt: new Date().toISOString(),
    });
    return generated;
  }
  return "portaless-ephemeral-unsub-fallback";
}

export async function createSignedUnsubscribeParam(subscriberId, env) {
  const secret = await getOrCreateUnsubHmacSecret(env);
  const sig = await signHmacHex(secret, subscriberId);
  return `${subscriberId}.${sig}`;
}

export async function verifySignedUnsubscribeParam(param, env) {
  if (typeof param !== "string" || !param.includes(".")) return null;
  const dot = param.indexOf(".");
  const id = param.slice(0, dot);
  const sig = param.slice(dot + 1);
  if (!id || !sig) return null;
  const secret = await getOrCreateUnsubHmacSecret(env);
  const expected = await signHmacHex(secret, id);
  return constantTimeEqual(sig, expected) ? id : null;
}
