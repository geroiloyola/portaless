-- -----------------------------------------------------------------------------
-- v0.12.0 -- Inbox ActivityPub real (Modo Nodo).
--
--   1. ap_followers: seguidores aceptados por este nodo. `actor_uri` es la
--      clave: un actor remoto aparece una sola vez. `status` distingue
--      'pending' (follow recibido, Accept aun no entregado) de 'accepted'
--      (Accept entregado) y 'revoked' (Undo procesado).
--   2. ap_inbox_activities: actividades entrantes ya procesadas, para
--      idempotencia (replay de `activity_id`) y para almacenar Create/Note
--      saneados. `deleted_at` es el tombstone de un Delete: la fila se conserva
--      (asi el `activity_id` original sigue reservado y un replay no lo
--      resucita) pero su contenido deja de ser visible.
--
-- Ninguna columna guarda material de firma: el payload se sanea antes de
-- persistirse y la firma HTTP solo se valida en memoria.
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS ap_followers (
  actor_uri TEXT PRIMARY KEY,
  inbox_uri TEXT NOT NULL,
  shared_inbox_uri TEXT,
  follow_activity_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ap_followers_status
  ON ap_followers(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS ap_inbox_activities (
  activity_id TEXT PRIMARY KEY,
  actor_uri TEXT NOT NULL,
  activity_type TEXT NOT NULL,
  object_id TEXT,
  payload_json TEXT NOT NULL,
  received_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_ap_inbox_activities_actor
  ON ap_inbox_activities(actor_uri, received_at DESC);
