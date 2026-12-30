// DDL de tablas que NO tienen un schema.sql de paquete propio.
//
// Vive ACA (y no en el store que la usa) para que exista UNA sola fuente de
// verdad entre:
//   - el store que la ejecuta (CREATE TABLE IF NOT EXISTS al abrir), y
//   - la migracion numerada que la registra en el libro mayor.
// Este modulo es HOJA (no importa nada): puede entrar al bundle de Cloudflare
// Pages Functions (el gate de migraciones importa `index.ts`, que importa esto)
// sin arrastrar better-sqlite3 ni el sandbox.
//
// Regla: el `schema-additions/*.sql` correspondiente es la fuente del maestro
// `schema.sql`; un test de paridad (migrations.test.ts) verifica que el texto
// normalizado coincida con esta constante, asi no pueden divergir.

/**
 * Cuota diaria de email por plugin (capacidad `email:send`). PK compuesta
 * (plugin_id, day) para el contador atomico del rate limit. Espeja
 * schema-additions/plugin-email-quota.sql.
 */
export const PLUGIN_EMAIL_QUOTA_DDL =
  "CREATE TABLE IF NOT EXISTS plugin_email_quota (" +
  "plugin_id TEXT NOT NULL, " +
  "day TEXT NOT NULL, " +
  "count INTEGER NOT NULL DEFAULT 0, " +
  "PRIMARY KEY (plugin_id, day))";

export const MCP_AUDIT_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS mcp_audit_events (" +
  "event_id TEXT PRIMARY KEY, timestamp TEXT NOT NULL, agent_key_id TEXT NOT NULL, " +
  "tool_name TEXT NOT NULL, capability_id TEXT, outcome TEXT NOT NULL, error_code TEXT, " +
  "subject_id TEXT, revision_id TEXT)";
export const MCP_AUDIT_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_mcp_audit_events_timestamp ON mcp_audit_events(timestamp)";
export const MCP_AUDIT_APPEND_ONLY_DDL =
  "CREATE TRIGGER IF NOT EXISTS mcp_audit_events_no_update BEFORE UPDATE ON mcp_audit_events " +
  "BEGIN SELECT RAISE(ABORT, 'mcp audit events are append-only'); END";
export const MCP_AUDIT_NO_DELETE_DDL =
  "CREATE TRIGGER IF NOT EXISTS mcp_audit_events_no_delete BEFORE DELETE ON mcp_audit_events " +
  "BEGIN SELECT RAISE(ABORT, 'mcp audit events are append-only'); END";

export const PUBLICATION_RUNS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS publication_runs (" +
  "id TEXT PRIMARY KEY, site_id TEXT NOT NULL, provider TEXT NOT NULL, " +
  "snapshot_hash TEXT NOT NULL, revision_ids_json TEXT NOT NULL, status TEXT NOT NULL, " +
  "attempts INTEGER NOT NULL DEFAULT 1, started_at TEXT NOT NULL, finished_at TEXT, " +
  "error_code TEXT, commit_sha TEXT, pages_url TEXT)";
export const PUBLICATION_RUNS_SNAPSHOT_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_publication_runs_snapshot ON publication_runs(snapshot_hash, started_at DESC)";
export const PUBLICATION_RUNS_STATUS_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_publication_runs_status ON publication_runs(status, started_at DESC)";

export const RESOLUTION_BUDGET_CONFIG_DDL =
  "CREATE TABLE IF NOT EXISTS resolution_budget_config (" +
  "id INTEGER PRIMARY KEY CHECK (id = 1), config_json TEXT NOT NULL, " +
  "revision INTEGER NOT NULL CHECK (revision > 0), updated_at TEXT NOT NULL, updated_by TEXT NOT NULL)";

export const PUBLICATIONS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS publications (" +
  "slug TEXT PRIMARY KEY, " +
  "title TEXT NOT NULL, " +
  "description TEXT NOT NULL DEFAULT '', " +
  "body TEXT NOT NULL DEFAULT '', " +
  "flairs_json TEXT NOT NULL DEFAULT '[]', " +
  "status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')), " +
  "lang TEXT NOT NULL DEFAULT 'es', " +
  "pub_date TEXT NOT NULL, " +
  "publish_at TEXT, " +
  "author_id TEXT, " +
  "repost_of_json TEXT, " +
  "provenance TEXT NOT NULL DEFAULT 'manual' CHECK (provenance IN ('manual', 'auto', 'revisada', 'organizacion', 'comunidad')), " +
  "last_actor_did TEXT, " +
  "last_actor_type TEXT CHECK (last_actor_type IN ('human', 'agent', 'org', 'community')), " +
  "provenance_head TEXT, " +
  // M-20A (v29): control de acceso del paywall en Modo Nodo (ver
  // schema-additions/publications.sql).
  "access TEXT NOT NULL DEFAULT 'public', " +
  "teaser TEXT, " +
  "offer_slug TEXT, " +
  "updated_at TEXT NOT NULL, " +
  "updated_by TEXT)";

export const PUBLICATIONS_STATUS_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_publications_status_pubdate ON publications(status, pub_date DESC)";

/** v21: actores que firman eventos de provenance. Espeja schema-additions/provenance.sql. */
export const ACTORS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS actors (" +
  "did TEXT PRIMARY KEY, " +
  "type TEXT NOT NULL CHECK (type IN ('human', 'agent', 'org', 'community')), " +
  "display_name TEXT NOT NULL, " +
  "verification TEXT, " +
  "members_json TEXT, " +
  "created_at TEXT NOT NULL, " +
  "updated_at TEXT NOT NULL)";

/** v21: cadena de eventos de provenance firmada (append-only via triggers). */
export const PROVENANCE_EVENTS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS provenance_events (" +
  "event_id TEXT PRIMARY KEY, " +
  "target_type TEXT NOT NULL CHECK (target_type IN ('publication', 'page', 'vote', 'webmention')), " +
  "target_key TEXT NOT NULL, " +
  "actor_did TEXT NOT NULL, " +
  "actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent', 'org', 'community')), " +
  "action TEXT NOT NULL CHECK (action IN ('create', 'edit', 'approve', 'publish', 'vote')), " +
  "prev_hash TEXT, " +
  "event_hash TEXT NOT NULL, " +
  "signature TEXT NOT NULL, " +
  "metadata_json TEXT, " +
  "created_at TEXT NOT NULL, " +
  "hybrid_alg TEXT, " +
  "hybrid_signature TEXT, " +
  "slh_seal TEXT)";

export const PROVENANCE_EVENTS_TARGET_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_provenance_events_target ON provenance_events(target_type, target_key, created_at)";

export const PROVENANCE_EVENTS_HASH_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_provenance_events_hash ON provenance_events(event_hash)";

export const PROVENANCE_EVENTS_NO_UPDATE_DDL =
  "CREATE TRIGGER IF NOT EXISTS provenance_events_no_update BEFORE UPDATE ON provenance_events BEGIN SELECT RAISE(ABORT, 'provenance events are append-only'); END";

export const PROVENANCE_EVENTS_NO_DELETE_DDL =
  "CREATE TRIGGER IF NOT EXISTS provenance_events_no_delete BEFORE DELETE ON provenance_events BEGIN SELECT RAISE(ABORT, 'provenance events are append-only'); END";

/** v22: reputacion anti-Sybil (F4) persistida. Espeja schema-additions/voter-reputation.sql. */
export const VOTER_REPUTATION_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS voter_reputation (" +
  "did TEXT PRIMARY KEY, " +
  "actor_type TEXT NOT NULL DEFAULT 'human' CHECK (actor_type IN ('human', 'agent', 'org', 'community')), " +
  "conduct_score REAL NOT NULL DEFAULT 0, " +
  "witness_count INTEGER NOT NULL DEFAULT 0, " +
  "verified_group INTEGER NOT NULL DEFAULT 0, " +
  "reputation_weight REAL NOT NULL DEFAULT 0.1 CHECK (reputation_weight BETWEEN 0.05 AND 1.0), " +
  "computed_at TEXT NOT NULL)";

export const VOTER_REPUTATION_WEIGHT_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_voter_reputation_weight ON voter_reputation(reputation_weight DESC)";

export const POSSE_SYNDICATIONS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS posse_syndications (" +
  "id TEXT PRIMARY KEY, " +
  "slug TEXT NOT NULL, " +
  "provider TEXT NOT NULL CHECK (provider IN ('atproto', 'mastodon')), " +
  "remote_uri TEXT NOT NULL DEFAULT '', " +
  "remote_url TEXT NOT NULL DEFAULT '', " +
  "status TEXT NOT NULL CHECK (status IN ('synced', 'failed')), " +
  "error_message TEXT, " +
  "created_at TEXT NOT NULL, " +
  "updated_at TEXT NOT NULL, " +
  "UNIQUE (slug, provider))";

export const POSSE_SYNDICATIONS_SLUG_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_posse_syndications_slug ON posse_syndications(slug)";

export const CONTENT_VOTES_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS content_votes (" +
  "target_key TEXT NOT NULL, " +
  "voter_did TEXT NOT NULL, " +
  "vote INTEGER NOT NULL CHECK (vote IN (-1, 1)), " +
  "jti TEXT NOT NULL UNIQUE, " +
  "issued_at TEXT NOT NULL, " +
  "signature TEXT NOT NULL, " +
  "updated_at TEXT NOT NULL, " +
  "hybrid_alg TEXT, " +
  "ml_dsa65_signature TEXT, " +
  "PRIMARY KEY (target_key, voter_did))";

export const CONTENT_VOTES_TARGET_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_content_votes_target_issued ON content_votes(target_key, issued_at DESC)";

export const CONTENT_VOTE_JTIS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS content_vote_jtis (" +
  "jti TEXT PRIMARY KEY, " +
  "used_at TEXT NOT NULL)";

export const NEWSLETTER_SUBSCRIBERS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS newsletter_subscribers (" +
  "id TEXT PRIMARY KEY, " +
  "email TEXT NOT NULL UNIQUE, " +
  "status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'unsubscribed')), " +
  "confirm_token_hash TEXT, " +
  "unsubscribe_token_hash TEXT NOT NULL, " +
  "created_at TEXT NOT NULL, " +
  "confirmed_at TEXT, " +
  "unsubscribed_at TEXT, " +
  "updated_at TEXT NOT NULL)";

export const NEWSLETTER_SUBSCRIBERS_STATUS_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_status ON newsletter_subscribers(status)";

export const NEWSLETTER_SUBSCRIBERS_CONFIRM_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_confirm_hash ON newsletter_subscribers(confirm_token_hash)";

export const NEWSLETTER_SUBSCRIBERS_UNSUB_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_unsub_hash ON newsletter_subscribers(unsubscribe_token_hash)";

export const NEWSLETTER_DELIVERIES_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS newsletter_deliveries (" +
  "id TEXT PRIMARY KEY, " +
  "slug TEXT NOT NULL, " +
  "provider TEXT NOT NULL, " +
  "subject TEXT NOT NULL, " +
  "recipient_count INTEGER NOT NULL DEFAULT 0, " +
  "sent_count INTEGER NOT NULL DEFAULT 0, " +
  "failed_count INTEGER NOT NULL DEFAULT 0, " +
  "sent_by TEXT NOT NULL, " +
  "sent_at TEXT NOT NULL)";

export const NEWSLETTER_DELIVERIES_SLUG_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_newsletter_deliveries_slug ON newsletter_deliveries(slug, sent_at DESC)";

export const WEBMENTIONS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS webmentions (" +
  "id TEXT PRIMARY KEY, " +
  "source_url TEXT NOT NULL, " +
  "target_url TEXT NOT NULL, " +
  "target_key TEXT NOT NULL, " +
  "mention_type TEXT NOT NULL CHECK (mention_type IN ('mention', 'reply', 'like', 'repost')), " +
  "author_name TEXT, " +
  "author_url TEXT, " +
  "excerpt TEXT, " +
  "status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'spam')) DEFAULT 'pending', " +
  "verified_at TEXT NOT NULL, " +
  "created_at TEXT NOT NULL, " +
  "updated_at TEXT NOT NULL, " +
  "UNIQUE (source_url, target_key))";

export const WEBMENTIONS_TARGET_STATUS_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_webmentions_target_status ON webmentions(target_key, status)";

export const FEDERATED_PEERS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS federated_peers (" +
  "id TEXT PRIMARY KEY, " +
  "origin TEXT NOT NULL UNIQUE, " +
  "did TEXT NOT NULL, " +
  "public_key_b64 TEXT NOT NULL, " +
  "display_name TEXT, " +
  "status TEXT NOT NULL CHECK (status IN ('active', 'paused')) DEFAULT 'active', " +
  "last_synced_at TEXT, " +
  "last_error TEXT, " +
  "created_at TEXT NOT NULL, " +
  "updated_at TEXT NOT NULL, " +
  "pqc_alg TEXT, " +
  "ml_dsa65_public_key TEXT)";

export const FEDERATED_ITEMS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS federated_items (" +
  "id TEXT PRIMARY KEY, " +
  "peer_id TEXT NOT NULL REFERENCES federated_peers(id) ON DELETE CASCADE, " +
  "peer_origin TEXT NOT NULL, " +
  "peer_did TEXT NOT NULL, " +
  "slug TEXT NOT NULL, " +
  "url TEXT NOT NULL, " +
  "title TEXT NOT NULL, " +
  "description TEXT NOT NULL, " +
  "flairs_json TEXT NOT NULL, " +
  "published_at TEXT NOT NULL, " +
  "verified_at TEXT NOT NULL, " +
  "UNIQUE (peer_id, slug))";

export const FEDERATED_ITEMS_PUBLISHED_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_federated_items_published ON federated_items(published_at DESC)";

/**
 * Contadores de rate limit persistentes para endpoints publicos (votos,
 * webmentions, newsletter). Misma forma que auth_rate_limits (ventana fija,
 * window_start en ms desde epoch) pero con namespace por bucket y clave
 * hasheada: `key_hash` guarda SHA-256 de la IP o identificador, nunca el
 * valor en claro. Los stores D1/SQLite la crean al abrir (CREATE TABLE IF
 * EXISTS) y la migracion numerada la registra en el libro mayor.
 * Espeja schema-additions/public-rate-limits.sql.
 */
export const PUBLIC_RATE_LIMITS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS public_rate_limits (" +
  "bucket TEXT NOT NULL, " +
  "key_hash TEXT NOT NULL, " +
  "window_start INTEGER NOT NULL, " +
  "count INTEGER NOT NULL, " +
  "PRIMARY KEY (bucket, key_hash, window_start))";

export const PUBLIC_RATE_LIMITS_WINDOW_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_public_rate_limits_window ON public_rate_limits(window_start)";

/**
 * v0.9.0 (FIPS 205): sellos de timestamp de larga vida SLH-DSA sobre GUS
 * gt-*. Cada sello liga {subjectDid, contentHash, gusTimestamp} y guarda la
 * firma SLH-DSA y el keyId de la llave selladora. Espeja
 * schema-additions/pqc-hybrid.sql.
 */
export const SLH_DSA_TIMESTAMP_SEALS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS slh_dsa_timestamp_seals (" +
  "seal_id TEXT PRIMARY KEY, " +
  "subject_did TEXT NOT NULL, " +
  "content_hash TEXT NOT NULL, " +
  "gus_timestamp TEXT NOT NULL, " +
  "utc_timestamp TEXT NOT NULL, " +
  "version INTEGER NOT NULL, " +
  "alg TEXT NOT NULL, " +
  "key_id TEXT NOT NULL, " +
  "signature TEXT NOT NULL, " +
  "created_at TEXT NOT NULL)";

export const SLH_DSA_TIMESTAMP_SEALS_SUBJECT_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_slh_dsa_timestamp_seals_subject ON slh_dsa_timestamp_seals(subject_did, gus_timestamp)";

/**
 * v0.11.0: webhooks salientes firmados. El secreto de firma HMAC nunca se
 * guarda en claro: `secret_enc` es el ciphertext AES-256-GCM sellado con la
 * llave derivada de PORTALESS_WEBHOOK_SECRET_KEY y `secret_iv` su nonce.
 * Espeja schema-additions/webhooks-openapi-sessions-2fa.sql.
 */
export const WEBHOOKS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS webhooks (" +
  "id TEXT PRIMARY KEY, " +
  "url TEXT NOT NULL, " +
  "secret_enc TEXT NOT NULL, " +
  "secret_iv TEXT NOT NULL, " +
  "events_json TEXT NOT NULL, " +
  "enabled INTEGER NOT NULL DEFAULT 1, " +
  "created_by TEXT, " +
  "created_at TEXT NOT NULL, " +
  "updated_at TEXT NOT NULL)";

export const WEBHOOKS_ENABLED_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_webhooks_enabled ON webhooks(enabled)";

/** Trazabilidad de entregas: nunca guarda el secreto ni la firma enviada. */
export const WEBHOOK_DELIVERIES_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS webhook_deliveries (" +
  "id TEXT PRIMARY KEY, " +
  "webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE, " +
  "event TEXT NOT NULL, " +
  "status_code INTEGER, " +
  "attempts INTEGER NOT NULL DEFAULT 0, " +
  "delivered_at TEXT, " +
  "error_code TEXT, " +
  "created_at TEXT NOT NULL)";

export const WEBHOOK_DELIVERIES_WEBHOOK_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook ON webhook_deliveries(webhook_id, created_at DESC)";

/**
 * v0.11.0: API keys de scopes minimos para la Content API. En la base solo
 * viven el prefijo publico (`key_prefix`, sirve para identificar la key en el
 * panel) y `key_hash` = SHA-256 del token completo. El token se devuelve una
 * unica vez al crearlo.
 */
export const API_KEYS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS api_keys (" +
  "id TEXT PRIMARY KEY, " +
  "name TEXT NOT NULL, " +
  "key_prefix TEXT NOT NULL, " +
  "key_hash TEXT NOT NULL UNIQUE, " +
  "scopes_json TEXT NOT NULL, " +
  "created_by TEXT, " +
  "created_at TEXT NOT NULL, " +
  "last_used_at TEXT, " +
  "expires_at TEXT, " +
  "revoked_at TEXT)";

export const API_KEYS_PREFIX_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_api_keys_prefix ON api_keys(key_prefix)";

/**
 * v0.11.0: codigos de respaldo 2FA de un solo uso. `code_hash` es SHA-256 del
 * codigo normalizado (mayusculas, sin guiones); `used_at` marca el consumo
 * atomico y es lo que impide reutilizarlo.
 */
export const TOTP_BACKUP_CODES_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS totp_backup_codes (" +
  "id TEXT PRIMARY KEY, " +
  "user_id TEXT NOT NULL, " +
  "code_hash TEXT NOT NULL UNIQUE, " +
  "used_at TEXT, " +
  "created_at TEXT NOT NULL)";

export const TOTP_BACKUP_CODES_USER_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_totp_backup_codes_user ON totp_backup_codes(user_id, used_at)";




/**
 * v0.12.0: seguidores ActivityPub del nodo. `actor_uri` es la clave: un actor
 * remoto aparece una sola vez y su `status` pasa de 'pending' a 'accepted'
 * cuando el Accept sale, o a 'revoked' cuando llega el Undo. Espeja
 * schema-additions/activitypub-inbox.sql.
 */
export const AP_FOLLOWERS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS ap_followers (" +
  "actor_uri TEXT PRIMARY KEY, " +
  "inbox_uri TEXT NOT NULL, " +
  "shared_inbox_uri TEXT, " +
  "follow_activity_id TEXT, " +
  "status TEXT NOT NULL DEFAULT 'pending', " +
  "created_at TEXT NOT NULL, " +
  "updated_at TEXT NOT NULL)";

export const AP_FOLLOWERS_STATUS_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_ap_followers_status ON ap_followers(status, updated_at DESC)";

/**
 * v0.12.0: actividades entrantes ya procesadas. La clave es `activity_id`, lo
 * que da idempotencia ante replays. `deleted_at` marca el tombstone de un
 * Delete sin liberar el id original (un replay del Create no lo resucita).
 */
export const AP_INBOX_ACTIVITIES_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS ap_inbox_activities (" +
  "activity_id TEXT PRIMARY KEY, " +
  "actor_uri TEXT NOT NULL, " +
  "activity_type TEXT NOT NULL, " +
  "object_id TEXT, " +
  "payload_json TEXT NOT NULL, " +
  "received_at TEXT NOT NULL, " +
  "deleted_at TEXT)";

export const AP_INBOX_ACTIVITIES_ACTOR_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_ap_inbox_activities_actor ON ap_inbox_activities(actor_uri, received_at DESC)";

/**
 * v0.14.0 (Fase R3) — Key Event Log de did:apw: log append-only del ciclo de
 * vida de claves (estilo KERI/did:webvh). `(did, seq)` es la clave; la cadena
 * la forman `prev_event_hash` -> `event_hash`, y `next_key_commitment` es el
 * SHA-256 del bundle publico siguiente, asi una rotacion no puede revelar una
 * clave distinta a la comprometida.
 */
export const DID_KEY_EVENTS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS did_key_events (" +
  "seq INTEGER NOT NULL, " +
  "did TEXT NOT NULL, " +
  "event_type TEXT NOT NULL, " +
  "event_hash TEXT NOT NULL UNIQUE, " +
  "prev_event_hash TEXT, " +
  "ed25519_public_key TEXT, " +
  "ml_dsa65_public_key TEXT, " +
  "next_key_commitment TEXT, " +
  "reason TEXT, " +
  "signature_json TEXT NOT NULL, " +
  "occurred_at TEXT NOT NULL, " +
  "PRIMARY KEY (did, seq))";

export const DID_KEY_EVENTS_DID_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_did_key_events_did ON did_key_events(did, seq)";

/**
 * v0.14.0 (Fase R3) — recibos de witnessing/transparencia de sellos SLH-DSA.
 * `leaf_index` acompana a `tree_size` + `audit_path`: sin el no se puede
 * verificar la prueba de inclusion Merkle que viaja en `inclusion_proof_json`.
 */
export const SLH_DSA_WITNESS_RECEIPTS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS slh_dsa_witness_receipts (" +
  "id TEXT PRIMARY KEY, " +
  "seal_hash TEXT NOT NULL, " +
  "gus_timestamp TEXT NOT NULL, " +
  "witness_id TEXT NOT NULL, " +
  "witness_alg TEXT NOT NULL, " +
  "log_url TEXT NOT NULL, " +
  "tree_size INTEGER NOT NULL, " +
  "leaf_index INTEGER NOT NULL, " +
  "root_hash TEXT NOT NULL, " +
  "inclusion_proof_json TEXT NOT NULL, " +
  "checkpoint_signature TEXT NOT NULL, " +
  "ml_dsa65_signature TEXT, " +
  "witnessed_at TEXT NOT NULL)";

export const SLH_DSA_WITNESS_RECEIPTS_SEAL_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_slh_dsa_witness_receipts_seal ON slh_dsa_witness_receipts(seal_hash, witnessed_at DESC)";

// v1.9.0 (Fase 2, Lote 2.2) — migración v28: anti-replay de sellos GST v2.
// nonce_hash es PRIMARY KEY: el INSERT atómico con UNIQUE es la detección de
// replay (sin carrera TOCTOU SELECT -> INSERT). expires_at (epoch s) con
// purga acotada en cada escritura da el TTL. Ver replay-store.ts.
export const GST_REPLAY_NONCES_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS gst_replay_nonces (" +
  "nonce_hash TEXT PRIMARY KEY, " +
  "scope TEXT NOT NULL, " +
  "issuer_id TEXT NOT NULL, " +
  "seen_at TEXT NOT NULL, " +
  "expires_at TEXT NOT NULL)";

export const GST_REPLAY_NONCES_EXPIRES_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_gst_replay_nonces_expires ON gst_replay_nonces(expires_at)";

// ---------------------------------------------------------------------------
// M-20A — rieles transaccionales NEUTRALES (v29). Cero nombres de pasarela,
// cero columnas de tarjetas/pagos: el Core solo registra ofertas declarativas,
// identidades de comprador, derechos (entitlements) idempotentes otorgados por
// sistemas externos y sesiones de lector. Espeja schema-additions/commerce.sql.
// ---------------------------------------------------------------------------

export const COMMERCE_OFFERS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS commerce_offers (" +
  "id TEXT PRIMARY KEY, " +
  "slug TEXT NOT NULL UNIQUE, " +
  "name TEXT NOT NULL, " +
  "summary TEXT NOT NULL, " +
  "kind TEXT NOT NULL CHECK (kind IN ('subscription','one_time','access','good','service')), " +
  "display_price TEXT, " +
  "currency TEXT, " +
  "billing_interval TEXT CHECK (billing_interval IN ('one_time','day','week','month','year') OR billing_interval IS NULL), " +
  "checkout_url TEXT, " +
  "terms_url TEXT, " +
  "fulfillment_summary TEXT, " +
  "trust_mode TEXT NOT NULL DEFAULT 'optional' CHECK (trust_mode IN ('off','optional','required')), " +
  "metadata_json TEXT, " +
  "active INTEGER NOT NULL DEFAULT 1, " +
  "created_at TEXT NOT NULL, " +
  "updated_at TEXT NOT NULL)";

export const COMMERCE_MEMBERS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS commerce_members (" +
  "id TEXT PRIMARY KEY, " +
  "email TEXT NOT NULL UNIQUE, " +
  "email_verified_at TEXT, " +
  "display_name TEXT, " +
  "reader_did TEXT, " +
  "status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','revoked')), " +
  "created_at TEXT NOT NULL, " +
  "updated_at TEXT NOT NULL)";

export const COMMERCE_ENTITLEMENTS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS commerce_entitlements (" +
  "id TEXT PRIMARY KEY, " +
  "member_id TEXT NOT NULL REFERENCES commerce_members(id) ON DELETE CASCADE, " +
  "offer_id TEXT NOT NULL REFERENCES commerce_offers(id), " +
  "grant_source TEXT NOT NULL, " +
  "external_ref TEXT, " +
  "idempotency_key TEXT NOT NULL UNIQUE, " +
  "status TEXT NOT NULL CHECK (status IN ('active','trialing','past_due','canceled','expired','revoked')), " +
  "current_period_end TEXT, " +
  "trust_receipt_json TEXT, " +
  "created_at TEXT NOT NULL, " +
  "updated_at TEXT NOT NULL)";

export const COMMERCE_ENTITLEMENTS_LOOKUP_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS idx_commerce_entitlements_lookup ON commerce_entitlements(member_id, offer_id, status, current_period_end)";

// token_hash guarda SHA-256 hex del token (nunca el token en claro); el UNIQUE
// sobre token_hash hace la busqueda por token O(1) con indice automatico.
export const COMMERCE_MEMBER_SESSIONS_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS commerce_member_sessions (" +
  "id TEXT PRIMARY KEY, " +
  "member_id TEXT NOT NULL REFERENCES commerce_members(id) ON DELETE CASCADE, " +
  "token_hash TEXT NOT NULL UNIQUE, " +
  "purpose TEXT NOT NULL CHECK (purpose IN ('magic_link','session')), " +
  "expires_at TEXT NOT NULL, " +
  "consumed_at TEXT, " +
  "revoked_at TEXT, " +
  "created_at TEXT NOT NULL)";
