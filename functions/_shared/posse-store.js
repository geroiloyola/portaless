// D1 & SQLite storage adapter for POSSE credentials (encrypted in
// deployment_credentials) and syndication mirrors (posse_syndications).

import { openSqlite } from "@portaless/sqlite-driver";
import { createDeploymentOAuthStore } from "@portaless/deploy-engine/oauth-store";
import { decryptToken, encryptToken } from "@portaless/deploy-engine/token-crypto";
import {
  POSSE_SYNDICATIONS_SLUG_INDEX_DDL,
  POSSE_SYNDICATIONS_TABLE_DDL,
} from "@portaless/persistence-migrations/ddl";

const ATPROTO_CRED_KEY = "posse:atproto";
const MASTODON_CRED_KEY = "posse:mastodon";

function rowToMirror(row) {
  return {
    id: row.id,
    slug: row.slug,
    provider: row.provider,
    remoteUri: row.remote_uri || "",
    remoteUrl: row.remote_url || "",
    status: row.status,
    errorMessage: row.error_message || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

class D1PosseSyndicationStore {
  constructor(db) {
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.db.prepare(POSSE_SYNDICATIONS_TABLE_DDL).bind().run();
        await this.db.prepare(POSSE_SYNDICATIONS_SLUG_INDEX_DDL).bind().run();
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async listBySlug(slug) {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare("SELECT id, slug, provider, remote_uri, remote_url, status, error_message, created_at, updated_at FROM posse_syndications WHERE slug = ? ORDER BY provider ASC")
      .bind(slug)
      .all();
    return (results ?? []).map(rowToMirror);
  }

  async getBySlugAndProvider(slug, provider) {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare("SELECT id, slug, provider, remote_uri, remote_url, status, error_message, created_at, updated_at FROM posse_syndications WHERE slug = ? AND provider = ? LIMIT 1")
      .bind(slug, provider)
      .all();
    return results?.[0] ? rowToMirror(results[0]) : null;
  }

  async upsert(entry) {
    await this.ensureSchema();
    const nowIso = new Date().toISOString();
    const id = entry.id || `${entry.slug}:${entry.provider}`;
    await this.db
      .prepare(
        `INSERT INTO posse_syndications (id, slug, provider, remote_uri, remote_url, status, error_message, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(slug, provider) DO UPDATE SET
           remote_uri = excluded.remote_uri,
           remote_url = excluded.remote_url,
           status = excluded.status,
           error_message = excluded.error_message,
           updated_at = excluded.updated_at`
      )
      .bind(
        id,
        entry.slug,
        entry.provider,
        entry.remoteUri || "",
        entry.remoteUrl || "",
        entry.status,
        entry.errorMessage ?? null,
        entry.createdAt || nowIso,
        nowIso
      )
      .run();
    return this.getBySlugAndProvider(entry.slug, entry.provider);
  }
}

class SqlitePosseSyndicationStore {
  constructor(db) {
    this.db = db;
    this.db.exec(POSSE_SYNDICATIONS_TABLE_DDL);
    this.db.exec(POSSE_SYNDICATIONS_SLUG_INDEX_DDL);
  }

  async listBySlug(slug) {
    const rows = this.db
      .prepare("SELECT id, slug, provider, remote_uri, remote_url, status, error_message, created_at, updated_at FROM posse_syndications WHERE slug = ? ORDER BY provider ASC")
      .all(slug);
    return rows.map(rowToMirror);
  }

  async getBySlugAndProvider(slug, provider) {
    const row = this.db
      .prepare("SELECT id, slug, provider, remote_uri, remote_url, status, error_message, created_at, updated_at FROM posse_syndications WHERE slug = ? AND provider = ? LIMIT 1")
      .get(slug, provider);
    return row ? rowToMirror(row) : null;
  }

  async upsert(entry) {
    const nowIso = new Date().toISOString();
    const id = entry.id || `${entry.slug}:${entry.provider}`;
    this.db
      .prepare(
        `INSERT INTO posse_syndications (id, slug, provider, remote_uri, remote_url, status, error_message, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(slug, provider) DO UPDATE SET
           remote_uri = excluded.remote_uri,
           remote_url = excluded.remote_url,
           status = excluded.status,
           error_message = excluded.error_message,
           updated_at = excluded.updated_at`
      )
      .run(
        id,
        entry.slug,
        entry.provider,
        entry.remoteUri || "",
        entry.remoteUrl || "",
        entry.status,
        entry.errorMessage ?? null,
        entry.createdAt || nowIso,
        nowIso
      );
    return this.getBySlugAndProvider(entry.slug, entry.provider);
  }
}

export async function createPosseSyndicationStore(env = {}) {
  if (env?.DB) return new D1PosseSyndicationStore(env.DB);
  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return new SqlitePosseSyndicationStore(db);
  }
  return null;
}

function parseMeta(raw) {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return {};
  }
}

export async function getPublicPosseConfig(env = {}) {
  const oauthStore = await createDeploymentOAuthStore(env);
  const [atCred, mastoCred] = await Promise.all([
    oauthStore.getCredential(ATPROTO_CRED_KEY),
    oauthStore.getCredential(MASTODON_CRED_KEY),
  ]);

  const atMeta = parseMeta(atCred?.accountLogin);
  const mastoMeta = parseMeta(mastoCred?.accountLogin);

  return {
    atproto: {
      configured: Boolean(atCred?.accessTokenEnc && atMeta.identifier),
      pdsUrl: atMeta.pdsUrl || "https://bsky.social",
      identifier: atMeta.identifier || "",
    },
    mastodon: {
      configured: Boolean(mastoCred?.accessTokenEnc && mastoMeta.instanceUrl),
      instanceUrl: mastoMeta.instanceUrl || "",
    },
  };
}

export async function getDecryptedPosseSecrets(env = {}) {
  const encryptionKey = env?.PORTALESS_OAUTH_TOKEN_ENCRYPTION_KEY;
  if (!encryptionKey || encryptionKey.length < 32) {
    return { atproto: null, mastodon: null };
  }
  const oauthStore = await createDeploymentOAuthStore(env);
  const [atCred, mastoCred] = await Promise.all([
    oauthStore.getCredential(ATPROTO_CRED_KEY),
    oauthStore.getCredential(MASTODON_CRED_KEY),
  ]);

  let atproto = null;
  if (atCred?.accessTokenEnc) {
    const meta = parseMeta(atCred.accountLogin);
    if (meta.identifier) {
      atproto = {
        pdsUrl: meta.pdsUrl || "https://bsky.social",
        identifier: meta.identifier,
        appPassword: await decryptToken(atCred.accessTokenEnc, encryptionKey),
      };
    }
  }

  let mastodon = null;
  if (mastoCred?.accessTokenEnc) {
    const meta = parseMeta(mastoCred.accountLogin);
    if (meta.instanceUrl) {
      mastodon = {
        instanceUrl: meta.instanceUrl,
        accessToken: await decryptToken(mastoCred.accessTokenEnc, encryptionKey),
      };
    }
  }

  return { atproto, mastodon };
}

export async function savePosseProviderConfig(env, provider, config, actor = "admin") {
  const encryptionKey = env?.PORTALESS_OAUTH_TOKEN_ENCRYPTION_KEY;
  if (!encryptionKey || encryptionKey.length < 32) {
    const err = new Error("Falta PORTALESS_OAUTH_TOKEN_ENCRYPTION_KEY (>= 32 caracteres) para cifrar credenciales POSSE.");
    err.code = "encryption_key_missing";
    throw err;
  }

  const oauthStore = await createDeploymentOAuthStore(env);
  const credKey = provider === "atproto" ? ATPROTO_CRED_KEY : MASTODON_CRED_KEY;

  if (!config) {
    await oauthStore.deleteCredential(credKey);
    return;
  }

  const nowIso = new Date().toISOString();
  if (provider === "atproto") {
    const encSecret = await encryptToken(config.appPassword, encryptionKey);
    await oauthStore.saveCredential({
      provider: ATPROTO_CRED_KEY,
      accountLogin: JSON.stringify({ pdsUrl: config.pdsUrl, identifier: config.identifier }),
      accessTokenEnc: encSecret,
      refreshTokenEnc: null,
      accessExpiresAt: null,
      refreshExpiresAt: null,
      connectedBy: actor,
      updatedAt: nowIso,
    });
  } else {
    const encSecret = await encryptToken(config.accessToken, encryptionKey);
    await oauthStore.saveCredential({
      provider: MASTODON_CRED_KEY,
      accountLogin: JSON.stringify({ instanceUrl: config.instanceUrl }),
      accessTokenEnc: encSecret,
      refreshTokenEnc: null,
      accessExpiresAt: null,
      refreshExpiresAt: null,
      connectedBy: actor,
      updatedAt: nowIso,
    });
  }
}
