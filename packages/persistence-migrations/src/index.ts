// Contrato de datos de Portaless: migraciones NUMERADAS hacia adelante.
//
// El problema que resuelve: hasta ahora `schema.sql` se re-aplicaba entero en
// cada arranque y cada store se auto-migraba con `ALTER TABLE ... ADD COLUMN`
// dispersos (swallow del dup-column). Funcionaba, pero no dejaba registro, ni
// orden, ni backup, ni proteccion contra una base MAS NUEVA que el codigo.
//
// Modelo:
//   - `schema_migrations` (version, name, applied_at) registra que migraciones
//     se aplicaron. La crea el runner.
//   - `SCHEMA_VERSION` es la version que este codigo espera. La forma COMPLETA
//     del schema vive en `schema.sql` (idempotente); las entradas de MIGRATIONS
//     son los deltas numerados.
//   - v1 = baseline: no lleva SQL (la crea `schema.sql`), solo deja registrada
//     la version para que futuras migraciones (v2, v3, ...) tengan una base.
//   - Fail-closed: si la base esta en una version MAYOR que el codigo, el
//     arranque se niega (no se degrada el schema en silencio).
//
// Modulo PURO (sin I/O, sin SQLite): lo importan el runner, el doctor y los
// tests, y tambien `functions/` y `server/`.

import { AP_FOLLOWERS_STATUS_INDEX_DDL, AP_FOLLOWERS_TABLE_DDL, AP_INBOX_ACTIVITIES_ACTOR_INDEX_DDL, AP_INBOX_ACTIVITIES_TABLE_DDL, COMMERCE_ENTITLEMENTS_LOOKUP_INDEX_DDL, COMMERCE_ENTITLEMENTS_TABLE_DDL, COMMERCE_MEMBERS_TABLE_DDL, COMMERCE_MEMBER_SESSIONS_TABLE_DDL, COMMERCE_OFFERS_TABLE_DDL, DID_KEY_EVENTS_DID_INDEX_DDL, DID_KEY_EVENTS_TABLE_DDL, GST_REPLAY_NONCES_EXPIRES_INDEX_DDL, GST_REPLAY_NONCES_TABLE_DDL, SLH_DSA_WITNESS_RECEIPTS_SEAL_INDEX_DDL, SLH_DSA_WITNESS_RECEIPTS_TABLE_DDL } from "./ddl";
import { API_KEYS_PREFIX_INDEX_DDL, API_KEYS_TABLE_DDL, TOTP_BACKUP_CODES_TABLE_DDL, TOTP_BACKUP_CODES_USER_INDEX_DDL, WEBHOOKS_ENABLED_INDEX_DDL, WEBHOOKS_TABLE_DDL, WEBHOOK_DELIVERIES_TABLE_DDL, WEBHOOK_DELIVERIES_WEBHOOK_INDEX_DDL, ACTORS_TABLE_DDL, CONTENT_VOTES_TABLE_DDL, CONTENT_VOTES_TARGET_INDEX_DDL, CONTENT_VOTE_JTIS_TABLE_DDL, FEDERATED_ITEMS_PUBLISHED_INDEX_DDL, FEDERATED_ITEMS_TABLE_DDL, FEDERATED_PEERS_TABLE_DDL, MCP_AUDIT_APPEND_ONLY_DDL, MCP_AUDIT_INDEX_DDL, MCP_AUDIT_NO_DELETE_DDL, MCP_AUDIT_TABLE_DDL, NEWSLETTER_DELIVERIES_SLUG_INDEX_DDL, NEWSLETTER_DELIVERIES_TABLE_DDL, NEWSLETTER_SUBSCRIBERS_CONFIRM_INDEX_DDL, NEWSLETTER_SUBSCRIBERS_STATUS_INDEX_DDL, NEWSLETTER_SUBSCRIBERS_TABLE_DDL, NEWSLETTER_SUBSCRIBERS_UNSUB_INDEX_DDL, PLUGIN_EMAIL_QUOTA_DDL, POSSE_SYNDICATIONS_SLUG_INDEX_DDL, POSSE_SYNDICATIONS_TABLE_DDL, PROVENANCE_EVENTS_HASH_INDEX_DDL, PROVENANCE_EVENTS_NO_DELETE_DDL, PROVENANCE_EVENTS_NO_UPDATE_DDL, PROVENANCE_EVENTS_TABLE_DDL, PROVENANCE_EVENTS_TARGET_INDEX_DDL, PUBLIC_RATE_LIMITS_TABLE_DDL, PUBLIC_RATE_LIMITS_WINDOW_INDEX_DDL, SLH_DSA_TIMESTAMP_SEALS_TABLE_DDL, SLH_DSA_TIMESTAMP_SEALS_SUBJECT_INDEX_DDL, PUBLICATIONS_STATUS_INDEX_DDL, PUBLICATIONS_TABLE_DDL, PUBLICATION_RUNS_SNAPSHOT_INDEX_DDL, PUBLICATION_RUNS_STATUS_INDEX_DDL, PUBLICATION_RUNS_TABLE_DDL, RESOLUTION_BUDGET_CONFIG_DDL, VOTER_REPUTATION_TABLE_DDL, VOTER_REPUTATION_WEIGHT_INDEX_DDL, WEBMENTIONS_TABLE_DDL, WEBMENTIONS_TARGET_STATUS_INDEX_DDL } from "./ddl";

export interface Migration {
  version: number;
  name: string;
  /** Statements idempotentes. Vacio en el baseline (lo cubre schema.sql). */
  statements: string[];
  /**
   * Columnas a agregar de forma IDEMPOTENTE (el runner chequea la columna con
   * `pragma_table_info` antes de ALTER ... ADD COLUMN). Es como se consolidan
   * los `ALTER TABLE` que antes vivian dispersos en cada store.
   */
  addColumns?: Array<{ table: string; column: string; type: string }>;
  /** Tables created by this delta, with their required columns (for preflight). */
  createsTables?: Record<string, string[]>;
}

/** Columnas historicas (consolidadas desde los stores, ver v2/v3). */
const IDENTITY_AND_ATTESTATION_COLUMNS = [
  { table: "site_identity_keys", column: "key_id", type: "TEXT" },
  { table: "site_identity_keys", column: "key_sequence", type: "INTEGER" },
  { table: "site_attestation_log", column: "att_jws", type: "TEXT" },
  { table: "site_trust_agent_verifications", column: "attestation_jti", type: "TEXT" },
  { table: "site_trust_agent_verifications", column: "attestation_jws", type: "TEXT" },
  { table: "site_trust_escrow_reports", column: "attestation_jti", type: "TEXT" },
  { table: "site_trust_escrow_reports", column: "attestation_jws", type: "TEXT" },
  { table: "site_trust_self_evaluations", column: "attestation_jti", type: "TEXT" },
  { table: "site_trust_self_evaluations", column: "attestation_jws", type: "TEXT" },
  { table: "site_trust_read_policies", column: "public_overrides", type: "TEXT" },
  { table: "usage_ledger", column: "reader_did", type: "TEXT" },
  { table: "authorized_escrow_providers", column: "public_key_jwk", type: "TEXT" },
];

const USER_AND_PLUGIN_COLUMNS = [
  { table: "users", column: "email", type: "TEXT" },
  { table: "users", column: "provider", type: "TEXT" },
  { table: "users", column: "totp_secret", type: "TEXT" },
  { table: "users", column: "totp_enabled_at", type: "TEXT" },
  { table: "users", column: "oauth_provider", type: "TEXT" },
  { table: "users", column: "oauth_subject", type: "TEXT" },
  { table: "plugin_artifacts", column: "manifest_json", type: "TEXT" },
];

const PAGE_REVISION_COLUMNS = [
  { table: "pages", column: "publication_id", type: "TEXT" },
  { table: "pages", column: "revision_id", type: "TEXT" },
  { table: "pages", column: "revision_no", type: "INTEGER" },
  { table: "pages", column: "content_hash", type: "TEXT" },
];

const PAGE_REVISION_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS page_revisions (
    revision_id TEXT PRIMARY KEY,
    publication_id TEXT NOT NULL,
    slug TEXT NOT NULL,
    revision_no INTEGER NOT NULL,
    parent_revision_id TEXT,
    content_hash TEXT NOT NULL,
    layout_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    created_by TEXT,
    approved_at TEXT,
    approved_by TEXT,
    UNIQUE (publication_id, revision_no)
  )`,
  "CREATE INDEX IF NOT EXISTS idx_page_revisions_public_history ON page_revisions (publication_id, approved_at, revision_no)",
  "CREATE TRIGGER IF NOT EXISTS page_revisions_no_update BEFORE UPDATE ON page_revisions BEGIN SELECT RAISE(ABORT, 'page_revision_immutable'); END",
  "CREATE TRIGGER IF NOT EXISTS page_revisions_no_delete BEFORE DELETE ON page_revisions BEGIN SELECT RAISE(ABORT, 'page_revision_immutable'); END",
];

const PAGE_REVISION_EVIDENCE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS page_revision_evidence (
    evidence_id TEXT PRIMARY KEY,
    revision_id TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    source TEXT NOT NULL,
    rules_version TEXT NOT NULL,
    sample_size INTEGER,
    weight REAL,
    calculation_json TEXT NOT NULL,
    proof_json TEXT,
    recorded_at TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS idx_page_revision_evidence_revision ON page_revision_evidence (revision_id, observed_at, evidence_id)",
  "CREATE TRIGGER IF NOT EXISTS page_revision_evidence_no_update BEFORE UPDATE ON page_revision_evidence BEGIN SELECT RAISE(ABORT, 'page_revision_evidence_immutable'); END",
  "CREATE TRIGGER IF NOT EXISTS page_revision_evidence_no_delete BEFORE DELETE ON page_revision_evidence BEGIN SELECT RAISE(ABORT, 'page_revision_evidence_immutable'); END",
];

const PAGE_REVISION_APPROVAL_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS page_revision_approvals (
    revision_id TEXT PRIMARY KEY,
    approved_at TEXT NOT NULL,
    approved_by TEXT
  )`,
  "CREATE INDEX IF NOT EXISTS idx_page_revision_approvals_approved_at ON page_revision_approvals (approved_at, revision_id)",
  "CREATE TRIGGER IF NOT EXISTS page_revision_approvals_no_update BEFORE UPDATE ON page_revision_approvals BEGIN SELECT RAISE(ABORT, 'page_revision_approval_immutable'); END",
  "CREATE TRIGGER IF NOT EXISTS page_revision_approvals_no_delete BEFORE DELETE ON page_revision_approvals BEGIN SELECT RAISE(ABORT, 'page_revision_approval_immutable'); END",
  "INSERT OR IGNORE INTO page_revision_approvals (revision_id, approved_at, approved_by) SELECT revision_id, approved_at, approved_by FROM page_revisions WHERE approved_at IS NOT NULL",
];

const MCP_AUDIT_EVENT_STATEMENTS = [MCP_AUDIT_TABLE_DDL, MCP_AUDIT_INDEX_DDL, MCP_AUDIT_APPEND_ONLY_DDL, MCP_AUDIT_NO_DELETE_DDL];

/**
 * v4 -- capacidad `email:send` (TASK 5). Tablas nuevas del sprint de email:
 *   - `plugin_email_quota` (cuota diaria por plugin: el rate limit en la base).
 *   - `site_settings` (config del sitio, incluida la de email) ya existia desde
 *     la Fase 6, asi que es baseline (v1); NO se re-crea aca.
 * Idempotentes (CREATE TABLE IF NOT EXISTS): una base nueva ya las tiene por
 * `schema.sql` y esto es no-op; una base vieja las crea al migrar.
 *
 * La DDL se importa de `./ddl.ts` (fuente unica compartida con el store). Una
 * vez que esta migracion se libere, su SQL queda CONGELADO (es historia del
 * libro mayor): cualquier cambio futuro va en una migracion nueva (v5+), no
 * editando esta.
 */
const EMAIL_CAPABILITY_STATEMENTS = [PLUGIN_EMAIL_QUOTA_DDL];
const PUBLICATION_RUNS_STATEMENTS = [PUBLICATION_RUNS_TABLE_DDL, PUBLICATION_RUNS_SNAPSHOT_INDEX_DDL, PUBLICATION_RUNS_STATUS_INDEX_DDL];
const RESOLUTION_BUDGET_CONFIG_STATEMENTS = [RESOLUTION_BUDGET_CONFIG_DDL];

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "baseline", statements: [] },
  {
    version: 2,
    name: "identity_and_attestation_columns",
    statements: [],
    addColumns: IDENTITY_AND_ATTESTATION_COLUMNS,
  },
  {
    version: 3,
    name: "user_and_plugin_columns",
    statements: [],
    addColumns: USER_AND_PLUGIN_COLUMNS,
  },
  {
    version: 4,
    name: "email_capabilities",
    statements: EMAIL_CAPABILITY_STATEMENTS,
    createsTables: { plugin_email_quota: ["plugin_id", "day", "count"] },
  },
  {
    version: 5,
    name: "page_revision_history",
    statements: PAGE_REVISION_STATEMENTS,
    addColumns: PAGE_REVISION_COLUMNS,
    createsTables: { page_revisions: ["revision_id", "publication_id", "slug", "revision_no", "parent_revision_id", "content_hash", "layout_json", "created_at", "created_by", "approved_at", "approved_by"] },
  },
  {
    version: 6,
    name: "page_revision_evidence",
    statements: PAGE_REVISION_EVIDENCE_STATEMENTS,
    createsTables: { page_revision_evidence: ["evidence_id", "revision_id", "observed_at", "source", "rules_version", "sample_size", "weight", "calculation_json", "proof_json", "recorded_at"] },
  },
  {
    version: 7,
    name: "page_revision_approvals",
    statements: PAGE_REVISION_APPROVAL_STATEMENTS,
    createsTables: { page_revision_approvals: ["revision_id", "approved_at", "approved_by"] },
  },
  {
    version: 8,
    name: "mcp_audit_events",
    statements: MCP_AUDIT_EVENT_STATEMENTS,
    createsTables: { mcp_audit_events: ["event_id", "timestamp", "agent_key_id", "tool_name", "capability_id", "outcome", "error_code", "subject_id", "revision_id"] },
  },
  {
    version: 9,
    name: "publication_runs",
    statements: PUBLICATION_RUNS_STATEMENTS,
    createsTables: { publication_runs: ["id", "site_id", "provider", "snapshot_hash", "revision_ids_json", "status", "attempts", "started_at", "finished_at", "error_code", "commit_sha", "pages_url"] },
  },
  {
    version: 10,
    name: "resolution_budget_config",
    statements: RESOLUTION_BUDGET_CONFIG_STATEMENTS,
    createsTables: { resolution_budget_config: ["id", "config_json", "revision", "updated_at", "updated_by"] },
  },
  {
    version: 11,
    name: "session_mfa_verified",
    statements: [],
    addColumns: [{ table: "sessions", column: "mfa_verified", type: "INTEGER NOT NULL DEFAULT 0" }],
  },
  {
    version: 12,
    name: "publications",
    statements: [PUBLICATIONS_TABLE_DDL, PUBLICATIONS_STATUS_INDEX_DDL],
    createsTables: {
      publications: ["slug", "title", "description", "body", "flairs_json", "status", "lang", "pub_date", "updated_at", "updated_by"],
    },
  },
  {
    version: 13,
    name: "posse_syndications",
    statements: [POSSE_SYNDICATIONS_TABLE_DDL, POSSE_SYNDICATIONS_SLUG_INDEX_DDL],
    createsTables: {
      posse_syndications: ["id", "slug", "provider", "remote_uri", "remote_url", "status", "error_message", "created_at", "updated_at"],
    },
  },
  {
    version: 14,
    name: "publications_publish_at",
    statements: [],
    addColumns: [{ table: "publications", column: "publish_at", type: "TEXT" }],
  },
  {
    version: 15,
    name: "content_votes",
    statements: [CONTENT_VOTES_TABLE_DDL, CONTENT_VOTES_TARGET_INDEX_DDL, CONTENT_VOTE_JTIS_TABLE_DDL],
    createsTables: {
      // Las columnas PQC (hybrid_alg, ml_dsa65_signature) las agrega v24 por
      // ALTER TABLE: declararlas aqui duplicaba el contrato y hacia que una
      // base v15 "pareciera" tener columnas que su DDL no crea.
      content_votes: ["target_key", "voter_did", "vote", "jti", "issued_at", "signature", "updated_at"],
      content_vote_jtis: ["jti", "used_at"],
    },
  },
  {
    version: 16,
    name: "publications_author_id",
    statements: [],
    addColumns: [{ table: "publications", column: "author_id", type: "TEXT" }],
  },
  {
    version: 17,
    name: "newsletter",
    statements: [
      NEWSLETTER_SUBSCRIBERS_TABLE_DDL,
      NEWSLETTER_SUBSCRIBERS_STATUS_INDEX_DDL,
      NEWSLETTER_SUBSCRIBERS_CONFIRM_INDEX_DDL,
      NEWSLETTER_SUBSCRIBERS_UNSUB_INDEX_DDL,
      NEWSLETTER_DELIVERIES_TABLE_DDL,
      NEWSLETTER_DELIVERIES_SLUG_INDEX_DDL,
    ],
    createsTables: {
      newsletter_subscribers: [
        "id",
        "email",
        "status",
        "confirm_token_hash",
        "unsubscribe_token_hash",
        "created_at",
        "confirmed_at",
        "unsubscribed_at",
        "updated_at",
      ],
      newsletter_deliveries: [
        "id",
        "slug",
        "provider",
        "subject",
        "recipient_count",
        "sent_count",
        "failed_count",
        "sent_by",
        "sent_at",
      ],
    },
  },
  {
    version: 18,
    name: "webmentions",
    statements: [WEBMENTIONS_TABLE_DDL, WEBMENTIONS_TARGET_STATUS_INDEX_DDL],
    createsTables: {
      webmentions: [
        "id",
        "source_url",
        "target_url",
        "target_key",
        "mention_type",
        "author_name",
        "author_url",
        "excerpt",
        "status",
        "verified_at",
        "created_at",
        "updated_at",
      ],
    },
  },
  {
    version: 19,
    name: "federation",
    statements: [
      FEDERATED_PEERS_TABLE_DDL,
      FEDERATED_ITEMS_TABLE_DDL,
      FEDERATED_ITEMS_PUBLISHED_INDEX_DDL,
    ],
    createsTables: {
      federated_peers: [
        "id",
        "origin",
        "did",
        "public_key_b64",
        "display_name",
        "status",
        "last_synced_at",
        "last_error",
        "created_at",
        "updated_at",
      ],
      federated_items: [
        "id",
        "peer_id",
        "peer_origin",
        "peer_did",
        "slug",
        "url",
        "title",
        "description",
        "flairs_json",
        "published_at",
        "verified_at",
      ],
    },
  },
  {
    version: 20,
    name: "publications_repost_of",
    statements: [],
    addColumns: [{ table: "publications", column: "repost_of_json", type: "TEXT" }],
  },
  {
    version: 21,
    name: "provenance_declared",
    statements: [
      ACTORS_TABLE_DDL,
      PROVENANCE_EVENTS_TABLE_DDL,
      PROVENANCE_EVENTS_TARGET_INDEX_DDL,
      PROVENANCE_EVENTS_HASH_INDEX_DDL,
      PROVENANCE_EVENTS_NO_UPDATE_DDL,
      PROVENANCE_EVENTS_NO_DELETE_DDL,
      // Backfill seguro: el DEFAULT 'manual' del ALTER (addColumns, que corre
      // DESPUES de estos statements) rellena las filas existentes.
    ],
    addColumns: [
      { table: "publications", column: "provenance", type: "TEXT NOT NULL DEFAULT 'manual'" },
      { table: "publications", column: "last_actor_did", type: "TEXT" },
      { table: "publications", column: "last_actor_type", type: "TEXT" },
      { table: "publications", column: "provenance_head", type: "TEXT" },
    ],
    createsTables: {
      actors: ["did", "type", "display_name", "verification", "members_json", "created_at", "updated_at"],
      provenance_events: [
        "event_id",
        "target_type",
        "target_key",
        "actor_did",
        "actor_type",
        "action",
        "prev_hash",
        "event_hash",
        "signature",
        "metadata_json",
        "created_at",
      ],
    },
  },
  {
    version: 22,
    name: "voter_reputation_groups",
    statements: [VOTER_REPUTATION_TABLE_DDL, VOTER_REPUTATION_WEIGHT_INDEX_DDL],
    addColumns: [
      // v22: verificacion de grupos sobre `actors` (idempotente: el runner
      // chequea pragma_table_info antes del ALTER).
      { table: "actors", column: "org_handle", type: "TEXT" },
      { table: "actors", column: "did_doc_url", type: "TEXT" },
      { table: "actors", column: "verified_at", type: "TEXT" },
      { table: "actors", column: "verification_proof_json", type: "TEXT" },
    ],
    // `actors` la crea v21: aqui solo se le agregan las 4 columnas de
    // verificacion de grupos por ALTER TABLE (v0.13.0 quita la re-declaracion,
    // que duplicaba el contrato con la misma tabla en dos versiones).
    createsTables: {
      voter_reputation: [
        "did",
        "actor_type",
        "conduct_score",
        "witness_count",
        "verified_group",
        "reputation_weight",
        "computed_at",
      ],
    },
  },
  {
    version: 23,
    name: "public_rate_limits",
    statements: [PUBLIC_RATE_LIMITS_TABLE_DDL, PUBLIC_RATE_LIMITS_WINDOW_INDEX_DDL],
    // `slh_dsa_timestamp_seals` se declara solo en v24, que es la migracion
    // que la crea: tenerla aqui atribuia la tabla a la version equivocada.
    createsTables: {
      public_rate_limits: ["bucket", "key_hash", "window_start", "count"],
    },
  },
  {
    // v0.9.0 PQC hibrido: claves publicas ML-DSA-65 junto a las Ed25519,
    // evidencia de firmas hibridas en votos/provenance/federacion y sellos
    // de timestamp de larga vida SLH-DSA (FIPS 205) sobre GUS gt-*.
    version: 24,
    name: "pqc_hybrid",
    statements: [SLH_DSA_TIMESTAMP_SEALS_TABLE_DDL, SLH_DSA_TIMESTAMP_SEALS_SUBJECT_INDEX_DDL],
    addColumns: [
      { table: "site_identity_keys", column: "ml_dsa65_public_key", type: "TEXT" },
      { table: "site_identity_keys", column: "pqc_alg", type: "TEXT" },
      { table: "content_votes", column: "hybrid_alg", type: "TEXT" },
      { table: "content_votes", column: "ml_dsa65_signature", type: "TEXT" },
      { table: "provenance_events", column: "hybrid_alg", type: "TEXT" },
      { table: "provenance_events", column: "hybrid_signature", type: "TEXT" },
      { table: "provenance_events", column: "slh_seal", type: "TEXT" },
      { table: "federated_peers", column: "pqc_alg", type: "TEXT" },
      { table: "federated_peers", column: "ml_dsa65_public_key", type: "TEXT" },
    ],
    createsTables: {
      slh_dsa_timestamp_seals: [
        "seal_id",
        "subject_did",
        "content_hash",
        "gus_timestamp",
        "utc_timestamp",
        "version",
        "alg",
        "key_id",
        "signature",
        "created_at",
      ],
    },
  },
  {
    // v0.11.0 Fase 1B: capa de integraciones y seguridad de cuentas en Modo
    // Nodo -- webhooks salientes firmados, API keys de scopes minimos para la
    // Content API, codigos de respaldo 2FA de un solo uso y las columnas que
    // necesita el listado/revocacion de sesiones activas.
    version: 25,
    name: "webhooks_openapi_sessions_2fa",
    statements: [
      WEBHOOKS_TABLE_DDL,
      WEBHOOKS_ENABLED_INDEX_DDL,
      WEBHOOK_DELIVERIES_TABLE_DDL,
      WEBHOOK_DELIVERIES_WEBHOOK_INDEX_DDL,
      API_KEYS_TABLE_DDL,
      API_KEYS_PREFIX_INDEX_DDL,
      TOTP_BACKUP_CODES_TABLE_DDL,
      TOTP_BACKUP_CODES_USER_INDEX_DDL,
    ],
    addColumns: [
      // Sesiones activas: un id publico estable (nunca el token ni su hash),
      // la ultima vez visto, el user agent saneado y la revocacion inmediata.
      { table: "sessions", column: "id", type: "TEXT" },
      { table: "sessions", column: "last_seen_at", type: "TEXT" },
      { table: "sessions", column: "user_agent", type: "TEXT" },
      { table: "sessions", column: "revoked_at", type: "TEXT" },
    ],
    createsTables: {
      webhooks: [
        "id",
        "url",
        "secret_enc",
        "secret_iv",
        "events_json",
        "enabled",
        "created_by",
        "created_at",
        "updated_at",
      ],
      webhook_deliveries: [
        "id",
        "webhook_id",
        "event",
        "status_code",
        "attempts",
        "delivered_at",
        "error_code",
        "created_at",
      ],
      api_keys: [
        "id",
        "name",
        "key_prefix",
        "key_hash",
        "scopes_json",
        "created_by",
        "created_at",
        "last_used_at",
        "expires_at",
        "revoked_at",
      ],
      totp_backup_codes: ["id", "user_id", "code_hash", "used_at", "created_at"],
    },
  },
  {
    // v0.12.0 Fase 2: inbox ActivityPub real -- seguidores del nodo y
    // actividades entrantes ya procesadas (idempotencia por activity_id y
    // tombstones de Delete).
    version: 26,
    name: "activitypub_inbox",
    statements: [
      AP_FOLLOWERS_TABLE_DDL,
      AP_FOLLOWERS_STATUS_INDEX_DDL,
      AP_INBOX_ACTIVITIES_TABLE_DDL,
      AP_INBOX_ACTIVITIES_ACTOR_INDEX_DDL,
    ],
    createsTables: {
      ap_followers: [
        "actor_uri",
        "inbox_uri",
        "shared_inbox_uri",
        "follow_activity_id",
        "status",
        "created_at",
        "updated_at",
      ],
      ap_inbox_activities: [
        "activity_id",
        "actor_uri",
        "activity_type",
        "object_id",
        "payload_json",
        "received_at",
        "deleted_at",
      ],
    },
  },
  {
    // v0.14.0 Fase R3: Key Event Log de did:apw (inception/rotation/
    // revocation encadenados) y recibos de witnessing de sellos SLH-DSA.
    version: 27,
    name: "did_key_events",
    statements: [
      DID_KEY_EVENTS_TABLE_DDL,
      DID_KEY_EVENTS_DID_INDEX_DDL,
      SLH_DSA_WITNESS_RECEIPTS_TABLE_DDL,
      SLH_DSA_WITNESS_RECEIPTS_SEAL_INDEX_DDL,
    ],
    createsTables: {
      did_key_events: [
        "seq",
        "did",
        "event_type",
        "event_hash",
        "prev_event_hash",
        "ed25519_public_key",
        "ml_dsa65_public_key",
        "next_key_commitment",
        "reason",
        "signature_json",
        "occurred_at",
      ],
      slh_dsa_witness_receipts: [
        "id",
        "seal_hash",
        "gus_timestamp",
        "witness_id",
        "witness_alg",
        "log_url",
        "tree_size",
        "leaf_index",
        "root_hash",
        "inclusion_proof_json",
        "checkpoint_signature",
        "ml_dsa65_signature",
        "witnessed_at",
      ],
    },
  },
  {
    // v1.9.0 (Fase 2, Lote 2.2): anti-replay de sellos GST v2 (gst-v2).
    // gst_replay_nonces guarda el hash del nonce (nunca el nonce crudo) como
    // PRIMARY KEY: el INSERT OR IGNORE atómico detecta el replay sin carrera
    // TOCTOU. expires_at (epoch s, ISO-8601 TEXT) con índice de expiración y
    // purga acotada en SQLiteReplayStore (packages/.../replay-store.ts).
    version: 28,
    name: "v28_gst_v2_replay_store",
    statements: [GST_REPLAY_NONCES_TABLE_DDL, GST_REPLAY_NONCES_EXPIRES_INDEX_DDL],
    createsTables: {
      gst_replay_nonces: ["nonce_hash", "scope", "issuer_id", "seen_at", "expires_at"],
    },
  },
  {
    // M-20A: rieles transaccionales NEUTRALES. El Core NUNCA procesa cobros:
    // commerce_offers son ofertas declarativas (checkout_url externe configurada
    // por el dueño), commerce_members la identidad neutral del comprador,
    // commerce_entitlements los derechos idempotentes otorgados por sistemas
    // externos via API neutral (idempotency_key UNIQUE = anti-replay atomico) y
    // commerce_member_sessions la auth de lectores (solo SHA-256 del token).
    version: 29,
    name: "v29_neutral_commerce_rails",
    statements: [
      COMMERCE_OFFERS_TABLE_DDL,
      COMMERCE_MEMBERS_TABLE_DDL,
      COMMERCE_ENTITLEMENTS_TABLE_DDL,
      COMMERCE_ENTITLEMENTS_LOOKUP_INDEX_DDL,
      COMMERCE_MEMBER_SESSIONS_TABLE_DDL,
    ],
    addColumns: [
      // Paywall en Modo Nodo: las publicaciones del nodo declaran su acceso.
      // 'public' por defecto (legado); el cuerpo protegido solo sale por
      // /api/commerce/content/:slug con sesion y entitlement vigente.
      { table: "publications", column: "access", type: "TEXT NOT NULL DEFAULT 'public'" },
      { table: "publications", column: "teaser", type: "TEXT" },
      { table: "publications", column: "offer_slug", type: "TEXT" },
    ],
    createsTables: {
      commerce_offers: [
        "id", "slug", "name", "summary", "kind", "display_price", "currency",
        "billing_interval", "checkout_url", "terms_url", "fulfillment_summary",
        "trust_mode", "metadata_json", "active", "created_at", "updated_at",
      ],
      commerce_members: [
        "id", "email", "email_verified_at", "display_name", "reader_did",
        "status", "created_at", "updated_at",
      ],
      commerce_entitlements: [
        "id", "member_id", "offer_id", "grant_source", "external_ref",
        "idempotency_key", "status", "current_period_end", "trust_receipt_json",
        "created_at", "updated_at",
      ],
      commerce_member_sessions: [
        "id", "member_id", "token_hash", "purpose", "expires_at",
        "consumed_at", "revoked_at", "created_at",
      ],
    },
  },
];

/**
 * Column contract used before adopting an unversioned database and whenever a
 * database claims the current schema version. Keep this independent of
 * schema.sql so edge middleware and doctor can check it without filesystem IO.
 * The v2/v3 columns are appended from the migration declarations below.
 */
export const REQUIRED_SCHEMA_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  users: ["username", "password_hash", "role", "created_at", "email", "provider", "totp_secret", "totp_enabled_at", "oauth_provider", "oauth_subject"],
  sessions: ["token", "username", "role", "created_at", "expires_at", "mfa_verified", "id", "last_seen_at", "user_agent", "revoked_at"],
  auth_mfa_challenges: ["token", "username", "role", "expires_at", "failed_attempts"],
  auth_rate_limits: ["bucket", "window_start", "count"],
  permission_grants: ["subject_type", "subject_id", "capability_id", "granted", "granted_at", "granted_by"],
  pages: ["slug", "layout_json", "updated_at", "updated_by", "publication_id", "revision_id", "revision_no", "content_hash"],
  publications: ["slug", "title", "description", "body", "flairs_json", "status", "lang", "pub_date", "publish_at", "author_id", "repost_of_json", "provenance", "last_actor_did", "last_actor_type", "provenance_head", "access", "teaser", "offer_slug", "updated_at", "updated_by"],
  actors: ["did", "type", "display_name", "verification", "members_json", "created_at", "updated_at", "org_handle", "did_doc_url", "verified_at", "verification_proof_json"],
  voter_reputation: ["did", "actor_type", "conduct_score", "witness_count", "verified_group", "reputation_weight", "computed_at"],
  provenance_events: ["event_id", "target_type", "target_key", "actor_did", "actor_type", "action", "prev_hash", "event_hash", "signature", "metadata_json", "created_at", "hybrid_alg", "hybrid_signature", "slh_seal"],
  posse_syndications: ["id", "slug", "provider", "remote_uri", "remote_url", "status", "error_message", "created_at", "updated_at"],
  content_votes: ["target_key", "voter_did", "vote", "jti", "issued_at", "signature", "updated_at"],
  content_vote_jtis: ["jti", "used_at"],
  newsletter_subscribers: ["id", "email", "status", "confirm_token_hash", "unsubscribe_token_hash", "created_at", "confirmed_at", "unsubscribed_at", "updated_at"],
  newsletter_deliveries: ["id", "slug", "provider", "subject", "recipient_count", "sent_count", "failed_count", "sent_by", "sent_at"],
  webmentions: ["id", "source_url", "target_url", "target_key", "mention_type", "author_name", "author_url", "excerpt", "status", "verified_at", "created_at", "updated_at"],
  public_rate_limits: ["bucket", "key_hash", "window_start", "count"],
  federated_peers: ["id", "origin", "did", "public_key_b64", "display_name", "status", "last_synced_at", "last_error", "created_at", "updated_at", "pqc_alg", "ml_dsa65_public_key"],
  federated_items: ["id", "peer_id", "peer_origin", "peer_did", "slug", "url", "title", "description", "flairs_json", "published_at", "verified_at"],
  page_revisions: ["revision_id", "publication_id", "slug", "revision_no", "parent_revision_id", "content_hash", "layout_json", "created_at", "created_by", "approved_at", "approved_by"],
  page_revision_evidence: ["evidence_id", "revision_id", "observed_at", "source", "rules_version", "sample_size", "weight", "calculation_json", "proof_json", "recorded_at"],
  page_revision_approvals: ["revision_id", "approved_at", "approved_by"],
  site_identity: ["site_id", "did", "domain", "public_key_jwk", "private_key_jwk_encrypted", "private_key_encryption_iv", "key_algorithm", "created_at", "created_by"],
  capability_bridge_tokens: ["token", "plugin_name", "granted_capabilities_json", "issued_at", "expires_at"],
  webbotauth_nonces: ["nonce", "expires_at"],
  mcp_agent_tokens: ["token_hash", "agent_key_id", "display_name", "created_at", "revoked"],
  mcp_audit_events: ["event_id", "timestamp", "agent_key_id", "tool_name", "capability_id", "outcome", "error_code", "subject_id", "revision_id"],
  publication_runs: ["id", "site_id", "provider", "snapshot_hash", "revision_ids_json", "status", "attempts", "started_at", "finished_at", "error_code", "commit_sha", "pages_url"],
  resolution_budget_config: ["id", "config_json", "revision", "updated_at", "updated_by"],
  site_atproto_links: ["site_id", "handle", "added_at"],
  cloud_images: ["image_id", "content_hash", "content_type", "byte_length", "declared_origin", "site_id", "site_did", "key_id", "key_algorithm", "signed_at", "sidecar_json", "bytes", "created_by", "created_at"],
  site_skin: ["site_id", "skin", "tokens_json", "updated_at"],
  settlement_provider_activations: ["provider_id", "credential_enc", "metadata_json", "verified_at", "activated_by"],
  deployment_oauth_states: ["state", "provider", "code_verifier", "user_id", "expires_at"],
  deployment_credentials: ["provider", "account_login", "access_token_enc", "refresh_token_enc", "access_expires_at", "refresh_expires_at", "connected_by", "updated_at"],
  element_packs: ["name", "pack_json", "updated_at"],
  theme_packs: ["name", "pack_json", "updated_at"],
  community_attestations: ["iss", "jti", "site_id", "sub", "category", "val", "iat", "jws", "emitter_first_seen_iat", "received_at"],
  activity_events: ["id", "kind", "actor", "subject", "detail", "occurred_at"],
  plugin_artifacts: ["publisher", "name", "version", "code_hash", "total_bytes", "chunk_count", "created_at", "manifest_json"],
  plugin_artifact_chunks: ["publisher", "name", "version", "seq", "data"],
  plugin_storage: ["plugin_id", "key", "value_json", "size_bytes", "updated_at"],
  plugin_email_quota: ["plugin_id", "day", "count"],
  site_identity_keys: ["kid", "site_id", "public_key_jwk", "private_key_encrypted", "private_key_encryption_iv", "key_algorithm", "valid_from", "valid_to", "key_id", "key_sequence", "ml_dsa65_public_key", "pqc_alg"],
  site_attestation_log: ["site_id", "seq", "entry_jws", "entry_hash", "prev_hash", "att_hash", "kid", "ts", "att_jws"],
  site_trust_agent_verifications: ["site_id", "category", "verified", "detail_json", "agent_key_id", "verified_at", "attestation_jws", "attestation_jti"],
  site_trust_escrow_reports: ["site_id", "transaction_outcome", "escrow_provider", "amount_currency", "reported_at", "attestation_jws", "attestation_jti"],
  site_trust_self_evaluations: ["site_id", "category", "declared_value", "evidence_url", "declared_by", "declared_at", "attestation_jws", "attestation_jti"],
  usage_ledger: ["period", "operator_key_id", "operator_name_claimed", "requests_total", "requests_charged", "requests_free_tier", "revenue_usd", "policy_violations_detected", "first_seen", "last_seen", "reader_did"],
  authorized_escrow_providers: ["provider_id", "api_key_hash", "display_name", "active", "authorized_at", "authorized_by", "public_key_jwk"],
  webhooks: ["id", "url", "secret_enc", "secret_iv", "events_json", "enabled", "created_by", "created_at", "updated_at"],
  webhook_deliveries: ["id", "webhook_id", "event", "status_code", "attempts", "delivered_at", "error_code", "created_at"],
  api_keys: ["id", "name", "key_prefix", "key_hash", "scopes_json", "created_by", "created_at", "last_used_at", "expires_at", "revoked_at"],
  totp_backup_codes: ["id", "user_id", "code_hash", "used_at", "created_at"],
  ap_followers: ["actor_uri", "inbox_uri", "shared_inbox_uri", "follow_activity_id", "status", "created_at", "updated_at"],
  ap_inbox_activities: ["activity_id", "actor_uri", "activity_type", "object_id", "payload_json", "received_at", "deleted_at"],
  // v0.14.0 (v27): Key Event Log de did:apw y recibos de witnessing SLH-DSA.
  did_key_events: ["seq", "did", "event_type", "event_hash", "prev_event_hash", "signature_json", "occurred_at"],
  slh_dsa_witness_receipts: ["id", "seal_hash", "gus_timestamp", "witness_id", "witness_alg", "log_url", "tree_size", "leaf_index", "root_hash", "inclusion_proof_json", "checkpoint_signature", "ml_dsa65_signature", "witnessed_at"],
  // v1.9.0 (v28): anti-replay GST v2.
  gst_replay_nonces: ["nonce_hash", "scope", "issuer_id", "seen_at", "expires_at"],
  // M-20A (v29): rieles transaccionales neutrales.
  commerce_offers: [
    "id", "slug", "name", "summary", "kind", "display_price", "currency",
    "billing_interval", "checkout_url", "terms_url", "fulfillment_summary",
    "trust_mode", "metadata_json", "active", "created_at", "updated_at",
  ],
  commerce_members: [
    "id", "email", "email_verified_at", "display_name", "reader_did",
    "status", "created_at", "updated_at",
  ],
  commerce_entitlements: [
    "id", "member_id", "offer_id", "grant_source", "external_ref",
    "idempotency_key", "status", "current_period_end", "trust_receipt_json",
    "created_at", "updated_at",
  ],
  commerce_member_sessions: [
    "id", "member_id", "token_hash", "purpose", "expires_at",
    "consumed_at", "revoked_at", "created_at",
  ],
};

export const BASELINE_REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  users: ["username", "password_hash", "role", "created_at"],
  pages: ["slug", "layout_json", "updated_at"],
};

export function missingSchemaColumns(
  actual: Readonly<Record<string, readonly string[]>>,
  contract: Readonly<Record<string, readonly string[]>> = REQUIRED_SCHEMA_COLUMNS,
): string[] {
  const missing: string[] = [];
  for (const [table, required] of Object.entries(contract)) {
    const actualColumns = new Set(actual[table] ?? []);
    if (!(table in actual)) missing.push(`${table} (tabla)`);
    for (const column of required) {
      if (!actualColumns.has(column)) missing.push(`${table}.${column}`);
    }
  }
  return missing;
}

export class SchemaContractError extends Error {
  constructor(public readonly missing: string[]) {
    super(`El esquema real no cumple el contrato de Portaless: ${missing.join(", ")}`);
    this.name = "SchemaContractError";
  }
}

/** Version del schema que ESTE codigo espera (el maximo de MIGRATIONS). */
export function schemaVersion(): number {
  return MIGRATIONS.reduce((max, m) => Math.max(max, m.version), 0);
}

/** Migraciones pendientes para una base que esta en `current`. */
export function pendingFrom(current: number): Migration[] {
  return MIGRATIONS.filter((m) => m.version > current).sort((a, b) => a.version - b.version);
}

export class SchemaNewerThanCodeError extends Error {
  constructor(
    public readonly dbVersion: number,
    public readonly codeVersion: number,
  ) {
    super(
      `La base esta en la version ${dbVersion} y este codigo espera la ${codeVersion}. ` +
        "Actualiza el codigo (git pull / nueva imagen) antes de arrancar: no se degrada el schema.",
    );
    this.name = "SchemaNewerThanCodeError";
  }
}

/** Fail-closed: una base mas nueva que el codigo NO arranca. */
export function assertCompatible(dbVersion: number, codeVersion = schemaVersion()): void {
  if (dbVersion > codeVersion) throw new SchemaNewerThanCodeError(dbVersion, codeVersion);
}
