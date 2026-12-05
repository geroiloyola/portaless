-- -----------------------------------------------------------------------------
-- Votos por contenido firmados criptograficamente por DID (D1 y SQLite).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS content_votes (
  target_key TEXT NOT NULL,
  voter_did TEXT NOT NULL,
  vote INTEGER NOT NULL CHECK (vote IN (-1, 1)),
  jti TEXT NOT NULL UNIQUE,
  issued_at TEXT NOT NULL,
  signature TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  hybrid_alg TEXT,
  ml_dsa65_signature TEXT,
  PRIMARY KEY (target_key, voter_did)
);

CREATE INDEX IF NOT EXISTS idx_content_votes_target_issued
  ON content_votes(target_key, issued_at DESC);

CREATE TABLE IF NOT EXISTS content_vote_jtis (
  jti TEXT PRIMARY KEY,
  used_at TEXT NOT NULL
);
