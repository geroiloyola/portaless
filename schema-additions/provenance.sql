-- -----------------------------------------------------------------------------
-- v21 -- Provenance declarada: actores y cadena de eventos firmada (Ed25519).
-- Cada evento declara qué llave (did:key) firmó la creación/edición/aprobación
-- de un target. Append-only: los triggers bloquean UPDATE y DELETE.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS actors (
  did TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('human', 'agent', 'org', 'community')),
  display_name TEXT NOT NULL,
  verification TEXT,
  members_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- v22: verificacion de grupos (organizacion / comunidad). En bases viejas
  -- las agrega la migracion v22 (ALTER TABLE idempotente via addColumns).
  org_handle TEXT,
  did_doc_url TEXT,
  verified_at TEXT,
  verification_proof_json TEXT
);

CREATE TABLE IF NOT EXISTS provenance_events (
  event_id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('publication', 'page', 'vote', 'webmention')),
  target_key TEXT NOT NULL,
  actor_did TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent', 'org', 'community')),
  action TEXT NOT NULL CHECK (action IN ('create', 'edit', 'approve', 'publish', 'vote')),
  prev_hash TEXT,
  event_hash TEXT NOT NULL,
  signature TEXT NOT NULL,
  metadata_json TEXT,
  created_at TEXT NOT NULL,
  hybrid_alg TEXT,
  hybrid_signature TEXT,
  slh_seal TEXT
);

CREATE INDEX IF NOT EXISTS idx_provenance_events_target
  ON provenance_events(target_type, target_key, created_at);

CREATE INDEX IF NOT EXISTS idx_provenance_events_hash
  ON provenance_events(event_hash);

CREATE TRIGGER IF NOT EXISTS provenance_events_no_update
  BEFORE UPDATE ON provenance_events
  BEGIN SELECT RAISE(ABORT, 'provenance events are append-only'); END;

CREATE TRIGGER IF NOT EXISTS provenance_events_no_delete
  BEFORE DELETE ON provenance_events
  BEGIN SELECT RAISE(ABORT, 'provenance events are append-only'); END;
