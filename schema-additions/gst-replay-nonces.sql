-- -----------------------------------------------------------------------------
-- v1.9.0 (Fase 2, Lote 2.2) -- Migración v28: anti-replay de sellos GST v2
-- -----------------------------------------------------------------------------
-- nonce_hash (SHA-256 del nonce, nunca el nonce crudo) es PRIMARY KEY: el
-- INSERT OR IGNORE atómico es la detección de replay (fail-closed, sin carrera
-- TOCTOU SELECT -> INSERT). expires_at (epoch s) con índice y purga acotada
-- (LIMIT 100) en cada escritura: ver packages/persistence-migrations/src/replay-store.ts.

CREATE TABLE IF NOT EXISTS gst_replay_nonces (
  nonce_hash TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  issuer_id TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_gst_replay_nonces_expires
  ON gst_replay_nonces(expires_at);
