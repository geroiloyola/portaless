-- -----------------------------------------------------------------------------
-- v0.9.0 PQC híbrido (FIPS 204/205): sellos de timestamp de larga vida
-- SLH-DSA sobre GUS gt-*. Las claves públicas ML-DSA-65 y la evidencia de
-- firmas híbridas (votos, provenance, federación, claves del nodo) viven como
-- columnas retrocompatibles agregadas por la migración v24.
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS slh_dsa_timestamp_seals (
  seal_id TEXT PRIMARY KEY,
  subject_did TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  gus_timestamp TEXT NOT NULL,
  utc_timestamp TEXT NOT NULL,
  version INTEGER NOT NULL,
  alg TEXT NOT NULL,
  key_id TEXT NOT NULL,
  signature TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_slh_dsa_timestamp_seals_subject
  ON slh_dsa_timestamp_seals(subject_did, gus_timestamp);
