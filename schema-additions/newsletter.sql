-- -----------------------------------------------------------------------------
-- Newsletter soberano (suscriptores con doble opt-in y registro de envíos).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS newsletter_subscribers (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'unsubscribed')),
  confirm_token_hash TEXT,
  unsubscribe_token_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  unsubscribed_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_status
  ON newsletter_subscribers(status);

CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_confirm_hash
  ON newsletter_subscribers(confirm_token_hash);

CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_unsub_hash
  ON newsletter_subscribers(unsubscribe_token_hash);

CREATE TABLE IF NOT EXISTS newsletter_deliveries (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  recipient_count INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  sent_by TEXT NOT NULL,
  sent_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_newsletter_deliveries_slug
  ON newsletter_deliveries(slug, sent_at DESC);
