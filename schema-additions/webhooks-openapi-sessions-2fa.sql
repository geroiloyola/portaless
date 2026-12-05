-- -----------------------------------------------------------------------------
-- v0.11.0 -- Capa de integraciones y seguridad de cuentas (Modo Nodo).
--
--   1. webhooks + webhook_deliveries: webhooks salientes firmados (HMAC-SHA256)
--      con trazabilidad de entregas que nunca guarda el secreto ni la firma.
--   2. api_keys: API keys de scopes minimos para la Content API. Solo se
--      persiste el prefijo publico y el SHA-256 del token.
--   3. totp_backup_codes: codigos de respaldo 2FA de un solo uso, guardados
--      unicamente como SHA-256 del codigo normalizado.
--
-- Las columnas de `sessions` que necesita el listado/revocacion de sesiones
-- (id, last_seen_at, user_agent, revoked_at) viven en la seccion
-- @portaless/auth de schema.sql y se agregan de forma idempotente en la
-- migracion v25 (ver packages/persistence-migrations/src/index.ts).
--
-- Ninguna de estas tablas guarda secretos en texto plano recuperable: el
-- secreto de firma de un webhook se guarda sellado con AES-256-GCM
-- (secret_enc + secret_iv) y el resto son hashes SHA-256.
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS webhooks (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  secret_enc TEXT NOT NULL,
  secret_iv TEXT NOT NULL,
  events_json TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_webhooks_enabled ON webhooks(enabled);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  status_code INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  delivered_at TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook
  ON webhook_deliveries(webhook_id, created_at DESC);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  expires_at TEXT,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_api_keys_prefix ON api_keys(key_prefix);

CREATE TABLE IF NOT EXISTS totp_backup_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  code_hash TEXT NOT NULL UNIQUE,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_totp_backup_codes_user
  ON totp_backup_codes(user_id, used_at);
