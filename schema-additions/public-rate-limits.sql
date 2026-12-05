-- -----------------------------------------------------------------------------
-- Rate limits persistentes para endpoints publicos (votos, webmentions,
-- newsletter). Generaliza el patron de auth_rate_limits con namespace por
-- bucket y clave hasheada (SHA-256 de IP/identificador, nunca en claro).
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public_rate_limits (
  bucket TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (bucket, key_hash, window_start)
);

CREATE INDEX IF NOT EXISTS idx_public_rate_limits_window
  ON public_rate_limits(window_start);
