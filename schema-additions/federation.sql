-- -----------------------------------------------------------------------------
-- Federación de contenido entre nodos Portaless firmada por did:apw.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS federated_peers (
  id TEXT PRIMARY KEY,
  origin TEXT NOT NULL UNIQUE,
  did TEXT NOT NULL,
  public_key_b64 TEXT NOT NULL,
  display_name TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'paused')) DEFAULT 'active',
  last_synced_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  pqc_alg TEXT,
  ml_dsa65_public_key TEXT
);

CREATE TABLE IF NOT EXISTS federated_items (
  id TEXT PRIMARY KEY,
  peer_id TEXT NOT NULL REFERENCES federated_peers(id) ON DELETE CASCADE,
  peer_origin TEXT NOT NULL,
  peer_did TEXT NOT NULL,
  slug TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  flairs_json TEXT NOT NULL,
  published_at TEXT NOT NULL,
  verified_at TEXT NOT NULL,
  UNIQUE (peer_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_federated_items_published
  ON federated_items(published_at DESC);
