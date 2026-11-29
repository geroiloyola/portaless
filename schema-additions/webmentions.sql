-- -----------------------------------------------------------------------------
-- Webmentions entrantes (W3C Webmention) con moderación fail-closed.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS webmentions (
  id TEXT PRIMARY KEY,
  source_url TEXT NOT NULL,
  target_url TEXT NOT NULL,
  target_key TEXT NOT NULL,
  mention_type TEXT NOT NULL CHECK (mention_type IN ('mention', 'reply', 'like', 'repost')),
  author_name TEXT,
  author_url TEXT,
  excerpt TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'spam')) DEFAULT 'pending',
  verified_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (source_url, target_key)
);

CREATE INDEX IF NOT EXISTS idx_webmentions_target_status
  ON webmentions(target_key, status);
