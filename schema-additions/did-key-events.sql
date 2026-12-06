-- v0.14.0 (Fase R3) -- Key Event Log de did:apw y recibos de witnessing de
-- sellos SLH-DSA (migracion v27). La cadena de eventos es append-only:
-- (did, seq) identifica la transicion, `event_hash` es UNIQUE y
-- `next_key_commitment` compromete la clave siguiente antes de rotarla.

CREATE TABLE IF NOT EXISTS did_key_events (
  seq INTEGER NOT NULL,
  did TEXT NOT NULL,
  event_type TEXT NOT NULL,
  event_hash TEXT NOT NULL UNIQUE,
  prev_event_hash TEXT,
  ed25519_public_key TEXT,
  ml_dsa65_public_key TEXT,
  next_key_commitment TEXT,
  reason TEXT,
  signature_json TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (did, seq)
);

CREATE INDEX IF NOT EXISTS idx_did_key_events_did
  ON did_key_events(did, seq);

CREATE TABLE IF NOT EXISTS slh_dsa_witness_receipts (
  id TEXT PRIMARY KEY,
  seal_hash TEXT NOT NULL,
  gus_timestamp TEXT NOT NULL,
  witness_id TEXT NOT NULL,
  witness_alg TEXT NOT NULL,
  log_url TEXT NOT NULL,
  tree_size INTEGER NOT NULL,
  leaf_index INTEGER NOT NULL,
  root_hash TEXT NOT NULL,
  inclusion_proof_json TEXT NOT NULL,
  checkpoint_signature TEXT NOT NULL,
  ml_dsa65_signature TEXT,
  witnessed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_slh_dsa_witness_receipts_seal
  ON slh_dsa_witness_receipts(seal_hash, witnessed_at DESC);
