-- -----------------------------------------------------------------------------
-- v22 -- Reputacion anti-Sybil (F4) y verificacion de grupos (org/comunidad).
-- -----------------------------------------------------------------------------
-- voter_reputation guarda el peso deterministico [0.05, 1.0] de cada did,
-- calculado SOLO a partir de evidencia verificable en la base:
--   - reader_conduct_jti (conducta del lector: penaliza abuso/spam),
--   - witness_observations (testigos distintos que observaron al sujeto),
--   - actors (verificacion de identidad/grupo: node_key, org, comunidad).
-- Regla anti-Sybil F4: un did:key recien creado, sin testigos y sin historial
-- de conducta queda en el piso (<= 0.15), de modo que N dids desechables no
-- alcanzan el peso minimo para auto-certificar contenido.
-- El calculo vive en src/lib/voter-reputation-core.mjs (puro, deterministico);
-- esta tabla solo persiste el resultado (computed_at) para servirlo publico.

CREATE TABLE IF NOT EXISTS voter_reputation (
  did TEXT PRIMARY KEY,
  actor_type TEXT NOT NULL DEFAULT 'human' CHECK (actor_type IN ('human', 'agent', 'org', 'community')),
  conduct_score REAL NOT NULL DEFAULT 0,
  witness_count INTEGER NOT NULL DEFAULT 0,
  verified_group INTEGER NOT NULL DEFAULT 0,
  reputation_weight REAL NOT NULL DEFAULT 0.1 CHECK (reputation_weight BETWEEN 0.05 AND 1.0),
  computed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_voter_reputation_weight
  ON voter_reputation(reputation_weight DESC);
