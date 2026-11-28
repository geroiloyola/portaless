-- -----------------------------------------------------------------------------
-- Espejos de sindicación POSSE (AT Protocol / Bluesky y Mastodon).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS posse_syndications (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('atproto', 'mastodon')),
  remote_uri TEXT NOT NULL DEFAULT '',
  remote_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('synced', 'failed')),
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (slug, provider)
);

CREATE INDEX IF NOT EXISTS idx_posse_syndications_slug
  ON posse_syndications(slug);
