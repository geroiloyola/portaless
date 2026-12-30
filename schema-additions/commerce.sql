-- -----------------------------------------------------------------------------
-- M-20A — Rieles transaccionales NEUTRALES (migracion v29).
-- El Core NUNCA incluye checkout propio ni pasarelas de pago: estas tablas solo
-- registran ofertas declarativas, identidades de comprador, derechos
-- (entitlements) idempotentes otorgados por sistemas externos via API neutral
-- y sesiones de lector. Cero columnas de tarjetas/pagos.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS commerce_offers (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  summary TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('subscription','one_time','access','good','service')),
  display_price TEXT,
  currency TEXT,
  billing_interval TEXT CHECK (billing_interval IN ('one_time','day','week','month','year') OR billing_interval IS NULL),
  checkout_url TEXT,
  terms_url TEXT,
  fulfillment_summary TEXT,
  trust_mode TEXT NOT NULL DEFAULT 'optional' CHECK (trust_mode IN ('off','optional','required')),
  metadata_json TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS commerce_members (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  email_verified_at TEXT,
  display_name TEXT,
  reader_did TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','revoked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS commerce_entitlements (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES commerce_members(id) ON DELETE CASCADE,
  offer_id TEXT NOT NULL REFERENCES commerce_offers(id),
  grant_source TEXT NOT NULL,
  external_ref TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('active','trialing','past_due','canceled','expired','revoked')),
  current_period_end TEXT,
  trust_receipt_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_commerce_entitlements_lookup
  ON commerce_entitlements(member_id, offer_id, status, current_period_end);

-- token_hash guarda SHA-256 hex del token (nunca el token en claro).
CREATE TABLE IF NOT EXISTS commerce_member_sessions (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES commerce_members(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('magic_link','session')),
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
