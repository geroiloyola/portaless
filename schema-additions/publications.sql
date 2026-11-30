-- -----------------------------------------------------------------------------
-- Publications del nodo editables desde /admin/publications (D1 y SQLite).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS publications (
  slug TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  flairs_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  lang TEXT NOT NULL DEFAULT 'es',
  pub_date TEXT NOT NULL,
  publish_at TEXT,
  author_id TEXT,
  repost_of_json TEXT,
  -- v21: provenance declarada (qué llave firmó cada cambio). Backfill seguro:
  -- las filas existentes quedan en 'manual' via el DEFAULT del ALTER/CREATE.
  provenance TEXT NOT NULL DEFAULT 'manual'
    CHECK (provenance IN ('manual', 'auto', 'revisada', 'organizacion', 'comunidad')),
  last_actor_did TEXT,
  last_actor_type TEXT CHECK (last_actor_type IN ('human', 'agent', 'org', 'community')),
  provenance_head TEXT,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_publications_status_pubdate
  ON publications(status, pub_date DESC);
