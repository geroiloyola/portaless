// Contrato de datos: migraciones numeradas (packages/persistence-migrations).
// Pure logic (version/pending/fail-closed) + runner SQLite real (backup,
// transaccion, idempotencia, dry-run). Sin DB externa: archivo temporal.
import { afterEach, describe, expect, it } from "vitest";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  MIGRATIONS,
  SchemaNewerThanCodeError,
  assertCompatible,
  pendingFrom,
  schemaVersion,
} from "../../packages/persistence-migrations/src/index";
import { PLUGIN_EMAIL_QUOTA_DDL, RESOLUTION_BUDGET_CONFIG_DDL } from "../../packages/persistence-migrations/src/ddl";
import { SLH_DSA_TIMESTAMP_SEALS_TABLE_DDL, SLH_DSA_TIMESTAMP_SEALS_SUBJECT_INDEX_DDL } from "../../packages/persistence-migrations/src/ddl";
import {
  API_KEYS_PREFIX_INDEX_DDL,
  API_KEYS_TABLE_DDL,
  TOTP_BACKUP_CODES_TABLE_DDL,
  TOTP_BACKUP_CODES_USER_INDEX_DDL,
  WEBHOOKS_ENABLED_INDEX_DDL,
  WEBHOOKS_TABLE_DDL,
  WEBHOOK_DELIVERIES_TABLE_DDL,
  WEBHOOK_DELIVERIES_WEBHOOK_INDEX_DDL,
} from "../../packages/persistence-migrations/src/ddl";
import { MCP_AUDIT_APPEND_ONLY_DDL, MCP_AUDIT_INDEX_DDL, MCP_AUDIT_NO_DELETE_DDL, MCP_AUDIT_TABLE_DDL } from "../../packages/persistence-migrations/src/ddl";
import {
  AP_FOLLOWERS_STATUS_INDEX_DDL,
  AP_FOLLOWERS_TABLE_DDL,
  AP_INBOX_ACTIVITIES_ACTOR_INDEX_DDL,
  AP_INBOX_ACTIVITIES_TABLE_DDL,
} from "../../packages/persistence-migrations/src/ddl";
import { currentVersion, migrateSqlite } from "../../packages/persistence-migrations/src/runner";
import { SQLiteReplayStore, hashNonce } from "../../packages/persistence-migrations/src/replay-store";
import { GST_REPLAY_NONCES_TABLE_DDL, GST_REPLAY_NONCES_EXPIRES_INDEX_DDL } from "../../packages/persistence-migrations/src/ddl";
import {
  COMMERCE_ENTITLEMENTS_LOOKUP_INDEX_DDL,
  COMMERCE_ENTITLEMENTS_TABLE_DDL,
  COMMERCE_MEMBERS_TABLE_DDL,
  COMMERCE_MEMBER_SESSIONS_TABLE_DDL,
  COMMERCE_OFFERS_TABLE_DDL,
} from "../../packages/persistence-migrations/src/ddl";
import { openSqlite } from "../../packages/sqlite-driver/src/open";
import { applySchema } from "../../scripts/setup.mjs";

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "portaless-mig-"));
  cleanup.push(dir);
  return join(dir, "portaless.db");
}

async function makeHistoricalDb(path: string, version: number): Promise<void> {
  await applySchema(path, { quiet: true });
  const db = new Database(path);
  try {
    db.exec("DROP INDEX IF EXISTS idx_users_oauth");
    db.exec("DROP INDEX IF EXISTS idx_site_identity_keys_seq");
    db.exec("DROP INDEX IF EXISTS idx_site_trust_agent_jti");
    db.exec("DROP INDEX IF EXISTS idx_site_trust_escrow_jti");
    const oldColumns = [
      ...(version < 2 ? [
        ["site_identity_keys", "key_id"], ["site_identity_keys", "key_sequence"],
        ["site_attestation_log", "att_jws"],
        ["site_trust_agent_verifications", "attestation_jti"], ["site_trust_agent_verifications", "attestation_jws"],
        ["site_trust_escrow_reports", "attestation_jti"], ["site_trust_escrow_reports", "attestation_jws"],
        ["site_trust_self_evaluations", "attestation_jti"], ["site_trust_self_evaluations", "attestation_jws"],
        ["usage_ledger", "reader_did"], ["authorized_escrow_providers", "public_key_jwk"],
      ] : []),
      ...(version < 3 ? [
        ["users", "email"], ["users", "provider"], ["users", "totp_secret"], ["users", "totp_enabled_at"],
        ["users", "oauth_provider"], ["users", "oauth_subject"], ["plugin_artifacts", "manifest_json"],
      ] : []),
    ];
    for (const [table, column] of oldColumns) {
      const columns = db.prepare("SELECT name FROM pragma_table_info(?)").all(table).map((row: any) => row.name);
      if (columns.includes(column)) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    }
    if (version < 4) db.exec("DROP TABLE IF EXISTS plugin_email_quota");
    if (version < 10) db.exec("DROP TABLE IF EXISTS resolution_budget_config");
    if (version < 29) {
      // v29 (M-20A): las tablas commerce se crearon despues; una base
      // historica no las tiene (hijas primero por las FK).
      db.exec("DROP TABLE IF EXISTS commerce_member_sessions");
      db.exec("DROP TABLE IF EXISTS commerce_entitlements");
      db.exec("DROP TABLE IF EXISTS commerce_members");
      db.exec("DROP TABLE IF EXISTS commerce_offers");
      // Tampoco las columnas de acceso del paywall en publications.
      for (const column of ["offer_slug", "teaser", "access"]) {
        const cols = db.prepare("SELECT name FROM pragma_table_info('publications')").all().map((row) => row.name);
        if (cols.includes(column)) db.exec(`ALTER TABLE publications DROP COLUMN ${column}`);
      }
    }
    db.exec("DELETE FROM schema_migrations WHERE version > " + Number(version));
    db.prepare("INSERT OR REPLACE INTO users (username,password_hash,role,created_at) VALUES (?,?,?,?)")
      .run("historical-admin", "preserved-hash", "admin", "2020-01-01T00:00:00.000Z");
    db.prepare("INSERT OR REPLACE INTO pages (slug,layout_json,updated_at,updated_by) VALUES (?,?,?,?)")
      .run("historical-page", JSON.stringify({ title: "Keep me" }), "2020-01-02T00:00:00.000Z", "historical-admin");
    db.prepare("INSERT OR REPLACE INTO site_skin (site_id,skin,tokens_json,updated_at) VALUES (?,?,?,?)")
      .run("default", "base", JSON.stringify({ accent: "#abc123" }), "2020-01-03T00:00:00.000Z");
  } finally {
    db.close();
  }
}

describe("migraciones: logica pura", () => {
  it("el baseline es v1 y schemaVersion es el maximo", () => {
    expect(MIGRATIONS[0]).toMatchObject({ version: 1, name: "baseline" });
    expect(schemaVersion()).toBe(Math.max(...MIGRATIONS.map((m) => m.version)));
  });

  it("pendingFrom devuelve solo lo que falta, ordenado", () => {
    expect(pendingFrom(schemaVersion())).toEqual([]);
    expect(pendingFrom(0).map((m) => m.version)).toEqual([...MIGRATIONS].map((m) => m.version).sort((a, b) => a - b));
  });

  it("assertCompatible: una base mas nueva que el codigo es fail-closed", () => {
    expect(() => assertCompatible(schemaVersion())).not.toThrow();
    expect(() => assertCompatible(schemaVersion() + 1)).toThrow(SchemaNewerThanCodeError);
  });
});

describe("migraciones: runner SQLite", () => {
  it("base inexistente: no hace nada (schema.sql la crea al arrancar)", async () => {
    const result = await migrateSqlite(tempDb());
    expect(result).toMatchObject({ from: 0, to: 0, applied: [] });
  });

  it("leer currentVersion no crea ni altera schema_migrations", async () => {
    const path = tempDb();
    const db = new Database(path);
    db.exec("CREATE TABLE legacy_marker (id TEXT PRIMARY KEY)");
    expect(currentVersion(db)).toBe(0);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get()).toBeUndefined();
    db.close();
  });

  it("DB nueva: bootstrap baseline, ejecuta deltas y no crea backup de pre-upgrade", async () => {
    const path = tempDb();
    await applySchema(path, { quiet: true });
    const db = await openSqlite(path);
    expect(currentVersion(db)).toBe(schemaVersion());
    db.close();
    // Y no queda nada pendiente.
    const result = await migrateSqlite(path);
    expect(result.applied).toEqual([]);
    expect(result.from).toBe(schemaVersion());
    expect(existsSync(join(resolve(path, ".."), "backups"))).toBe(false);
  });

  it("no adopta una base pre-versionada sin att_jws como actual", async () => {
    const path = tempDb();
    await applySchema(path, { quiet: true });
    const db = await openSqlite(path);
    try {
      db.exec("ALTER TABLE site_attestation_log DROP COLUMN att_jws");
      db.exec("DROP TABLE schema_migrations");
    } finally {
      db.close();
    }
    const status = await migrationStatus({ PORTALESS_SQLITE_PATH: path });
    expect(status).toMatchObject({ legacy: true, pending: true });
    expect(status?.schemaErrors).toContain("site_attestation_log.att_jws");
  });

  it("idempotente: re-ejecutar no aplica nada", async () => {
    const path = tempDb();
    await applySchema(path, { quiet: true });
    await migrateSqlite(path);
    const again = await migrateSqlite(path);
    expect(again.applied).toEqual([]);
    expect(again.from).toBe(schemaVersion());
  });

  it("--dry-run no toca la base ni hace backup", async () => {
    const path = tempDb();
    await applySchema(path, { quiet: true });
    const pre = await openSqlite(path);
    pre.exec("DROP TABLE schema_migrations"); // base vieja
    pre.close();
    const dry = await migrateSqlite(path, { dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.applied.length).toBeGreaterThan(0);
    expect(dry.backupPath).toBeNull();
    const db = await openSqlite(path);
    expect(currentVersion(db)).toBe(0); // el dry-run NO estampo
    db.close();
  });

  it("fail-closed: una base mas nueva que el codigo NO migra", async () => {
    const path = tempDb();
    await applySchema(path, { quiet: true });
    const db = await openSqlite(path);
    db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
      schemaVersion() + 5,
      "future",
      new Date().toISOString(),
    );
    db.close();
    await expect(migrateSqlite(path)).rejects.toThrow(SchemaNewerThanCodeError);
  });

  it("backup antes de migrar: deja un archivo en <dir>/backups", async () => {
    const path = tempDb();
    await applySchema(path, { quiet: true });
    // Simular una base VIEJA: dejar registrada solo la v1 (el resto es delta).
    const pre = await openSqlite(path);
    pre.prepare("DELETE FROM schema_migrations WHERE version > 1").run();
    pre.close();
    const result = await migrateSqlite(path);
    expect(result.applied.length).toBeGreaterThan(0);
    expect(result.backupPath).toBeTruthy();
    expect(existsSync(result.backupPath!)).toBe(true);
    expect(readdirSync(join(resolve(path, ".."), "backups")).length).toBeGreaterThan(0);
  });
});

describe("upgrade histórico y recuperación", () => {
  it("v22 preserves preexisting actors byte-for-byte and adds only NULL verification defaults", async () => {
    const path = tempDb();
    await makeHistoricalDb(path, 21);
    const beforeDb = new Database(path);
    const columns = ["org_handle", "did_doc_url", "verified_at", "verification_proof_json"];
    for (const column of columns) beforeDb.exec(`ALTER TABLE actors DROP COLUMN ${column}`);
    beforeDb.prepare("INSERT INTO actors (did,type,display_name,verification,members_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
      .run("did:key:existing", "human", "Preserved actor", null, null, "2020-01-01", "2020-01-02");
    const before = beforeDb.prepare("SELECT * FROM actors ORDER BY did").all();
    beforeDb.close();
    const result = await migrateSqlite(path);
    expect(result).toMatchObject({
      from: 21,
      to: 29,
      applied: ["voter_reputation_groups", "public_rate_limits", "pqc_hybrid", "webhooks_openapi_sessions_2fa", "activitypub_inbox", "did_key_events", "v28_gst_v2_replay_store", "v29_neutral_commerce_rails"],
    });
    expect(result.backupPath).toBeTruthy();
    const db = new Database(path);
    expect(db.prepare("SELECT did,type,display_name,verification,members_json,created_at,updated_at FROM actors ORDER BY did").all()).toEqual(before);
    expect(db.prepare("SELECT org_handle,did_doc_url,verified_at,verification_proof_json FROM actors").all()).toEqual(before.map(() => ({ org_handle: null, did_doc_url: null, verified_at: null, verification_proof_json: null })));
    db.close();
    expect((await migrateSqlite(path)).applied).toEqual([]);
  });
  it("migra desde v1 con backup previo y conserva usuarios, páginas y configuración", async () => {
    const path = tempDb();
    await makeHistoricalDb(path, 1);

    const result = await migrateSqlite(path);
    expect(result.from).toBe(1);
    expect(result.to).toBe(schemaVersion());
    expect(result.applied).toEqual(["identity_and_attestation_columns", "user_and_plugin_columns", "email_capabilities", "page_revision_history", "page_revision_evidence", "page_revision_approvals", "mcp_audit_events", "publication_runs", "resolution_budget_config", "session_mfa_verified", "publications", "posse_syndications", "publications_publish_at", "content_votes", "publications_author_id", "newsletter", "webmentions", "federation", "publications_repost_of", "provenance_declared", "voter_reputation_groups", "public_rate_limits", "pqc_hybrid", "webhooks_openapi_sessions_2fa", "activitypub_inbox", "did_key_events", "v28_gst_v2_replay_store", "v29_neutral_commerce_rails"]);
    expect(result.backupPath).toBeTruthy();

    const upgraded = await openSqlite(path);
    expect(currentVersion(upgraded)).toBe(schemaVersion());
    expect(upgraded.prepare("SELECT username,password_hash FROM users WHERE username='historical-admin'").get()).toMatchObject({
      username: "historical-admin",
      password_hash: "preserved-hash",
    });
    expect(JSON.parse(upgraded.prepare("SELECT layout_json FROM pages WHERE slug='historical-page'").get().layout_json).title).toBe("Keep me");
    expect(upgraded.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='page_revisions'").get()).toBeTruthy();
    expect(upgraded.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='page_revision_evidence'").get()).toBeTruthy();
    expect(JSON.parse(upgraded.prepare("SELECT tokens_json FROM site_skin WHERE site_id='default'").get().tokens_json).accent).toBe("#abc123");
    upgraded.close();

    const backup = await openSqlite(result.backupPath!);
    expect(currentVersion(backup)).toBe(1);
    expect(backup.prepare("SELECT username FROM users WHERE username='historical-admin'").get()).toBeTruthy();
    expect(backup.prepare("SELECT name FROM pragma_table_info('users') WHERE name='email'").get()).toBeUndefined();
    expect(backup.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='plugin_email_quota'").get()).toBeUndefined();
    backup.close();
  });

  it("si v3 falla, revierte ese delta; restaura el backup y completa el upgrade", async () => {
    const path = tempDb();
    await makeHistoricalDb(path, 2);
    const db = await openSqlite(path);
    db.exec(`CREATE TRIGGER fail_version_three BEFORE INSERT ON schema_migrations
      WHEN NEW.version = 3 BEGIN SELECT RAISE(ABORT, 'injected v3 failure'); END`);
    db.close();

    await expect(migrateSqlite(path)).rejects.toThrow("injected v3 failure");
    const backupPath = join(resolve(path, ".."), "backups");
    const backupFile = readdirSync(backupPath)
      .filter((name) => name.startsWith("db-v2-"))
      .map((name) => join(backupPath, name))
      .find((file) => existsSync(file));
    expect(backupFile).toBeTruthy();

    const failed = await openSqlite(path);
    expect(currentVersion(failed)).toBe(2);
    expect(failed.prepare("SELECT name FROM pragma_table_info('users') WHERE name='email'").get()).toBeUndefined();
    expect(failed.prepare("SELECT username FROM users WHERE username='historical-admin'").get()).toBeTruthy();
    failed.close();

    const restoredPath = join(resolve(path, ".."), "restored.db");
    copyFileSync(backupFile!, restoredPath);
    const restored = await openSqlite(restoredPath);
    expect(currentVersion(restored)).toBe(2);
    expect(restored.prepare("SELECT username FROM users WHERE username='historical-admin'").get()).toBeTruthy();
    restored.exec("DROP TRIGGER fail_version_three");
    restored.close();

    const recovered = await migrateSqlite(restoredPath);
    expect(recovered.from).toBe(2);
    expect(recovered.to).toBe(schemaVersion());
    expect(recovered.applied).toEqual(["user_and_plugin_columns", "email_capabilities", "page_revision_history", "page_revision_evidence", "page_revision_approvals", "mcp_audit_events", "publication_runs", "resolution_budget_config", "session_mfa_verified", "publications", "posse_syndications", "publications_publish_at", "content_votes", "publications_author_id", "newsletter", "webmentions", "federation", "publications_repost_of", "provenance_declared", "voter_reputation_groups", "public_rate_limits", "pqc_hybrid", "webhooks_openapi_sessions_2fa", "activitypub_inbox", "did_key_events", "v28_gst_v2_replay_store", "v29_neutral_commerce_rails"]);
    const finalDb = await openSqlite(restoredPath);
    expect(currentVersion(finalDb)).toBe(schemaVersion());
    expect(finalDb.prepare("SELECT username FROM users WHERE username='historical-admin'").get()).toBeTruthy();
    finalDb.close();
  });
});

// --- v2/v3: consolidacion de los ALTER TABLE dispersos + gate de migraciones ---
import { applyColumnMigrations } from "../../packages/persistence-migrations/src/runner";
import { migrationStatus } from "../../packages/persistence-migrations/src/gate";
import { REQUIRED_SCHEMA_COLUMNS } from "../../packages/persistence-migrations/src/index";
import Database from "better-sqlite3";

describe("migraciones v2/v3: columnas historicas consolidadas", () => {
  it("v2/v3 declaran las columnas que antes vivian dispersas en los stores", () => {
    const cols = MIGRATIONS.flatMap((m) => m.addColumns ?? []);
    const has = (t: string, c: string) => cols.some((x) => x.table === t && x.column === c);
    for (const [t, c] of [
      ["site_identity_keys", "key_id"], ["site_identity_keys", "key_sequence"],
      ["site_attestation_log", "att_jws"], ["site_trust_self_evaluations", "attestation_jws"],
      ["site_trust_read_policies", "public_overrides"], ["usage_ledger", "reader_did"],
      ["authorized_escrow_providers", "public_key_jwk"],
      ["users", "email"], ["users", "oauth_subject"], ["plugin_artifacts", "manifest_json"],
    ] as const) expect(has(t, c), `${t}.${c}`).toBe(true);
  });

  it("applyColumnMigrations agrega columnas a una tabla vieja y es idempotente", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE users (username TEXT PRIMARY KEY, password_hash TEXT, role TEXT, created_at TEXT)");
    db.prepare("INSERT INTO users VALUES ('a','h','admin','t')").run();
    applyColumnMigrations(db);
    applyColumnMigrations(db); // no revienta
    const cols = db.prepare("SELECT name FROM pragma_table_info('users')").all().map((r: any) => r.name);
    expect(cols).toContain("email");
    expect(cols).toContain("oauth_subject");
    expect(db.prepare("SELECT username FROM users").get()).toMatchObject({ username: "a" });
    db.close();
  });

  it("migrateSqlite agrega las columnas de v2/v3 a una base pre-versionada", async () => {
    const path = tempDb();
    await applySchema(path, { quiet: true });
    const db = new Database(path);
    db.exec("DROP INDEX IF EXISTS idx_users_oauth");
    db.exec("DROP INDEX IF EXISTS idx_site_identity_keys_seq");
    db.exec("DROP TABLE schema_migrations");
    db.exec("ALTER TABLE users DROP COLUMN email");
    db.exec("ALTER TABLE users DROP COLUMN oauth_subject");
    db.exec("ALTER TABLE usage_ledger DROP COLUMN reader_did");
    db.exec("ALTER TABLE site_identity_keys DROP COLUMN key_id");
    db.exec("ALTER TABLE site_identity_keys DROP COLUMN key_sequence");
    db.exec("ALTER TABLE plugin_artifacts DROP COLUMN manifest_json");
    db.exec("DROP TABLE plugin_email_quota");
    db.prepare("INSERT INTO users (username,password_hash,role,created_at) VALUES ('legacy','h','admin','t')").run();
    db.close();
    const result = await migrateSqlite(path);
    expect(result.to).toBe(schemaVersion());
    const check = new Database(path);
    expect(check.prepare("SELECT name FROM pragma_table_info('users')").all().map((r: any) => r.name)).toContain("email");
    expect(check.prepare("SELECT username FROM users").get()).toMatchObject({ username: "legacy" });
    check.close();
  });
});

describe("gate de migraciones", () => {
  it("sin base -> null (hosting estatico, no hay gate)", async () => {
    expect(await migrationStatus({})).toBeNull();
  });

  it("path inexistente -> null y NO crea el archivo (R8)", async () => {
    const path = join(tempDb(), "no-existe.sqlite");
    expect(existsSync(path)).toBe(false);
    expect(await migrationStatus({ PORTALESS_SQLITE_PATH: path })).toBeNull();
    expect(existsSync(path)).toBe(false); // el gate no debe crear una DB vacia
  });

  it("base al dia -> pending=false, newer=false", async () => {
    const path = tempDb();
    await applySchema(path, { quiet: true });
    await migrateSqlite(path);
    const status = await migrationStatus({ PORTALESS_SQLITE_PATH: path });
    expect(status).toMatchObject({ pending: false, newer: false, codeVersion: schemaVersion() });
  });

  it("R1: base pre-versionada inicializada -> NO bloquea (schema.sql es la forma actual)", async () => {
    const path = tempDb();
    await applySchema(path, { quiet: true });
    const db = await openSqlite(path);
    db.exec("DROP TABLE schema_migrations"); // base creada por schema.sql, sin libro mayor
    db.close();
    const status = await migrationStatus({ PORTALESS_SQLITE_PATH: path });
    expect(status).toMatchObject({ pending: false, newer: false });
  });

  it("base sin ledger y sin columna requerida queda pendiente; migrar restaura el contrato", async () => {
    const path = tempDb();
    await applySchema(path, { quiet: true });
    const db = await openSqlite(path);
    db.exec("DROP TABLE schema_migrations");
    db.exec("ALTER TABLE users DROP COLUMN email");
    db.close();

    const before = await migrationStatus({ PORTALESS_SQLITE_PATH: path });
    expect(before).toMatchObject({ legacy: true, pending: true });
    expect(before?.schemaErrors).toContain("users.email");

    const result = await migrateSqlite(path);
    expect(result.applied).toContain("user_and_plugin_columns");
    const after = await migrationStatus({ PORTALESS_SQLITE_PATH: path });
    expect(after).toMatchObject({ dbVersion: schemaVersion(), pending: false, invalid: false });
  });

  it("ledger actual no oculta una columna real ausente", async () => {
    const path = tempDb();
    await applySchema(path, { quiet: true });
    const db = await openSqlite(path);
    db.exec("ALTER TABLE users DROP COLUMN email");
    db.close();
    const status = await migrationStatus({ PORTALESS_SQLITE_PATH: path });
    expect(status).toMatchObject({ dbVersion: schemaVersion(), pending: true, invalid: true });
    await expect(migrateSqlite(path)).rejects.toThrow(/users.email/);
  });

  it("libro mayor atrasado -> pending=true (el middleware responde 503)", async () => {
    const path = tempDb();
    await applySchema(path, { quiet: true });
    const db = await openSqlite(path);
    db.prepare("DELETE FROM schema_migrations WHERE version >= 2").run(); // libro en v1
    db.close();
    const status = await migrationStatus({ PORTALESS_SQLITE_PATH: path });
    expect(status?.pending).toBe(true);
  });

  it("base mas nueva que el codigo -> newer=true (fail-closed)", async () => {
    const path = tempDb();
    await applySchema(path, { quiet: true });
    const db = await openSqlite(path);
    db.prepare("INSERT INTO schema_migrations VALUES (?,?,?)").run(schemaVersion() + 9, "future", "t");
    db.close();
    const status = await migrationStatus({ PORTALESS_SQLITE_PATH: path });
    expect(status?.newer).toBe(true);
  });

  // R1: el path de Cloudflare (D1) no puede tumbar un sitio sano.
  describe("D1 (Cloudflare)", () => {
    function d1Mock(tables: string[], ledgerRows: Array<[number, string, string]> | null, omitColumn?: string) {
      const availableTables = new Set([...tables, ...(ledgerRows === null ? [] : ["schema_migrations"])]);
      return {
        prepare(sql: string) {
          if (sql.includes("pragma_table_info")) {
            return {
              bind: (table: string) => ({
                all: async () => ({ results: availableTables.has(table) ? (REQUIRED_SCHEMA_COLUMNS[table] ?? []).filter((name) => `${table}.${name}` !== omitColumn).map((name) => ({ name })) : [] }),
              }),
            };
          }
          if (sql.includes("sqlite_master")) {
            return { all: async () => ({ results: [...availableTables].map((name) => ({ name })) }) };
          }
          return {
            all: async () => ({ results: (ledgerRows ?? []).map(([version, name]) => ({ version, name })) }),
          };
        },
      };
    }

    it("D1 inicializada SIN libro -> no bloquea (pre-versionada)", async () => {
      const status = await migrationStatus({ DB: d1Mock(Object.keys(REQUIRED_SCHEMA_COLUMNS), null) });
      expect(status).toMatchObject({ pending: false, newer: false });
    });

    it("D1 vacia SIN libro -> null", async () => {
      expect(await migrationStatus({ DB: d1Mock([], null) })).toBeNull();
    });

    it("D1 con libro atrasado -> pending=true", async () => {
      const status = await migrationStatus({ DB: d1Mock(["users"], [[1, "baseline", "t"]]) });
      expect(status?.pending).toBe(true);
    });

    it("D1 con libro al dia -> pending=false", async () => {
      const ledger = MIGRATIONS.map(({ version, name }) => [version, name, "t"] as [number, string, string]);
      const status = await migrationStatus({ DB: d1Mock(Object.keys(REQUIRED_SCHEMA_COLUMNS), ledger) });
      expect(status).toMatchObject({ pending: false, newer: false });
    });

    it("D1 no adopta como actual un schema sin columna obligatoria", async () => {
      const status = await migrationStatus({ DB: d1Mock(Object.keys(REQUIRED_SCHEMA_COLUMNS), null, "users.email") });
      expect(status).toMatchObject({ legacy: true, pending: true, invalid: true });
      expect(status?.schemaErrors).toContain("users.email");
    });

    it("D1 detecta huecos en el ledger", async () => {
      const status = await migrationStatus({
        DB: d1Mock(Object.keys(REQUIRED_SCHEMA_COLUMNS), [[1, "baseline", "t"], [4, "email_capabilities", "t"]]),
      });
      expect(status).toMatchObject({ pending: true, invalid: true });
      expect(status?.ledgerErrors).toContain("falta version 2 antes de 4");
    });
  });
});

// v4: el sprint de email:send agrega su tabla por el estandar de migraciones
// (no por ALTER manual ni solo por schema.sql), asi queda en el libro mayor.
describe("migracion v4: capacidad email:send", () => {
  it("declara plugin_email_quota (el rate limit vive en la base)", () => {
    const v4 = MIGRATIONS.find((m) => m.version === 4);
    expect(v4).toMatchObject({ version: 4, name: "email_capabilities" });
    expect(v4!.statements.join("\n")).toContain("plugin_email_quota");
  });

  it("migrateSqlite en una base v3 crea plugin_email_quota (idempotente)", async () => {
    const path = tempDb();
    await applySchema(path, { quiet: true });
    const db = await openSqlite(path);
    db.exec("DROP TABLE IF EXISTS plugin_email_quota");
    db.prepare("DELETE FROM schema_migrations WHERE version >= 4").run();
    db.close();
    const result = await migrateSqlite(path);
    expect(result.applied).toContain("email_capabilities");
    const check = await openSqlite(path);
    expect(
      check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'plugin_email_quota'").get(),
    ).toBeTruthy();
    check.close();
  });
});

// R6: la DDL de plugin_email_quota vive en UNA sola fuente
// (packages/persistence-migrations/src/ddl.ts) que comparten el store y la
// migracion; el schema-additions que alimenta schema.sql no puede divergir.
describe("R6: DDL de plugin_email_quota en una sola fuente", () => {
  const normalize = (sql: string) =>
    sql
      .replace(/--[^\n]*/g, " ")
      .replace(/\s+/g, " ")
      .replace(/\s*([(),])\s*/g, "$1")
      .trim()
      .replace(/;+$/, "");

  it("la constante y schema-additions/plugin-email-quota.sql coinciden", () => {
    const root = join(__dirname, "../..");
    const file = readFileSync(join(root, "schema-additions/plugin-email-quota.sql"), "utf8");
    const create = file.match(/CREATE TABLE[\s\S]*?\)\s*;/);
    expect(create, "CREATE TABLE en el addendum").toBeTruthy();
    expect(normalize(create![0])).toBe(normalize(PLUGIN_EMAIL_QUOTA_DDL));
  });

  it("la migracion v4 usa la MISMA constante (no una copia inline)", () => {
    const v4 = MIGRATIONS.find((m) => m.version === 4);
    expect(v4!.statements).toContain(PLUGIN_EMAIL_QUOTA_DDL);
  });
});

describe("MCP audit DDL: una sola fuente entre store, migration y schema", () => {
  const normalize = (sql: string) => sql.replace(/--[^\n]*/g, " ").replace(/\s+/g, " ").replace(/\s*([(),])\s*/g, "$1").trim().replace(/;+$/, "");
  it("schema-additions coincide con el DDL de store/migration", () => {
    const root = join(__dirname, "../..");
    const file = readFileSync(join(root, "schema-additions/mcp-audit-events.sql"), "utf8");
    const statements = [
      file.match(/CREATE TABLE[\s\S]*?\)\s*;/)?.[0],
      file.match(/CREATE INDEX[\s\S]*?;/)?.[0],
      ...(file.match(/CREATE TRIGGER[\s\S]*?END;/g) ?? []),
    ];
    expect(statements).toHaveLength(4);
    expect(statements.map((sql) => normalize(sql!))).toEqual([MCP_AUDIT_TABLE_DDL, MCP_AUDIT_INDEX_DDL, MCP_AUDIT_APPEND_ONLY_DDL, MCP_AUDIT_NO_DELETE_DDL].map(normalize));
  });
  it("migration v8 usa las mismas constantes compartidas", () => {
    expect(MIGRATIONS.find((migration) => migration.version === 8)?.statements).toEqual([MCP_AUDIT_TABLE_DDL, MCP_AUDIT_INDEX_DDL, MCP_AUDIT_APPEND_ONLY_DDL, MCP_AUDIT_NO_DELETE_DDL]);
  });
});

describe("PR2 resolution budget config migration", () => {
  const normalize = (sql: string) => sql.replace(/--[^\n]*/g, " ").replace(/\s+/g, " ").replace(/\s*([(),])\s*/g, "$1").trim().replace(/;+$/, "");
  it("migration v10 creates the configuration table without seeding a row and is idempotent", async () => {
    const path = tempDb();
    await makeHistoricalDb(path, 9);
    const migrated = await migrateSqlite(path);
    expect(migrated.applied).toContain("resolution_budget_config");
    const db = new Database(path);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='resolution_budget_config'").get()).toBeTruthy();
    expect(db.prepare("SELECT id FROM resolution_budget_config").all()).toEqual([]);
    db.close();
    expect((await migrateSqlite(path)).applied).toEqual([]);
  });
  it("migration and schema-additions share one DDL definition", () => {
    const root = join(__dirname, "../..");
    const file = readFileSync(join(root, "schema-additions/resolution-budget-config.sql"), "utf8");
    const create = file.match(/CREATE TABLE[\s\S]*?\)\s*;/)?.[0];
    expect(create).toBeTruthy();
    expect(normalize(create!)).toBe(normalize(RESOLUTION_BUDGET_CONFIG_DDL));
    expect(MIGRATIONS.find((migration) => migration.version === 10)?.statements).toEqual([RESOLUTION_BUDGET_CONFIG_DDL]);
  });
});

// v0.13.0 — `createsTables` es contrato de la migracion que CREA la tabla o la
// columna. Una tabla declarada en la version equivocada (o una columna que en
// realidad agrega un ALTER posterior) hace que el updater de D1 proyecte un
// esquema que no existe y que una base v15 "parezca" tener columnas PQC.
describe("v0.13.0: createsTables atribuye cada tabla y columna a su migracion", () => {
  it("v15 no declara las columnas PQC de content_votes (las agrega v24 por ALTER TABLE)", () => {
    const v15 = MIGRATIONS.find((migration) => migration.version === 15)!;
    expect(v15.createsTables?.content_votes).toEqual([
      "target_key",
      "voter_did",
      "vote",
      "jti",
      "issued_at",
      "signature",
      "updated_at",
    ]);
    const v24 = MIGRATIONS.find((migration) => migration.version === 24)!;
    expect(v24.addColumns).toEqual(
      expect.arrayContaining([
        { table: "content_votes", column: "hybrid_alg", type: "TEXT" },
        { table: "content_votes", column: "ml_dsa65_signature", type: "TEXT" },
      ])
    );
  });

  it("slh_dsa_timestamp_seals se declara solo en v24 (no en v23/public_rate_limits)", () => {
    const owners = MIGRATIONS.filter(
      (migration) => migration.createsTables?.slh_dsa_timestamp_seals
    ).map((migration) => migration.version);
    expect(owners).toEqual([24]);
    const v23 = MIGRATIONS.find((migration) => migration.version === 23)!;
    expect(Object.keys(v23.createsTables ?? {})).toEqual(["public_rate_limits"]);
  });

  it("ninguna tabla se declara en dos migraciones distintas", () => {
    const seen = new Map<string, number>();
    for (const migration of MIGRATIONS) {
      for (const table of Object.keys(migration.createsTables ?? {})) {
        expect(seen.has(table), `${table} declarada en v${seen.get(table)} y v${migration.version}`).toBe(false);
        seen.set(table, migration.version);
      }
    }
  });
});

// v0.9.0 — migracion v24 (pqc_hybrid): columnas PQC retrocompatibles + sellos
// SLH-DSA (FIPS 205) sobre GUS gt-*, con DDL unico compartido.
describe("migracion v24: pqc_hybrid (FIPS 204/205)", () => {
  const normalize = (sql: string) => sql.replace(/--[^\n]*/g, " ").replace(/\s+/g, " ").replace(/\s*([(),])\s*/g, "$1").trim().replace(/;+$/, "");

  it("migra una base v23 a v24 agregando las columnas PQC y la tabla de sellos, preservando los datos", async () => {
    const path = tempDb();
    await makeHistoricalDb(path, 23);
    const migrated = await migrateSqlite(path);
    // v24 corre sola: se comprueba su delta dentro de la cadena completa.
    expect(migrated.applied).toContain("pqc_hybrid");
    expect(migrated.applied.slice(0, 1)).toEqual(["pqc_hybrid"]);
    const db = new Database(path);
    try {
      const columns = (table: string) =>
        db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((row: any) => row.name);
      for (const [table, column] of [
        ["site_identity_keys", "ml_dsa65_public_key"],
        ["site_identity_keys", "pqc_alg"],
        ["content_votes", "hybrid_alg"],
        ["content_votes", "ml_dsa65_signature"],
        ["provenance_events", "hybrid_alg"],
        ["provenance_events", "hybrid_signature"],
        ["provenance_events", "slh_seal"],
        ["federated_peers", "pqc_alg"],
        ["federated_peers", "ml_dsa65_public_key"],
      ] as const) {
        expect(columns(table), `${table}.${column}`).toContain(column);
      }
      expect(
        db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='slh_dsa_timestamp_seals'").get()
      ).toBeTruthy();
      expect(db.prepare("SELECT seal_id FROM slh_dsa_timestamp_seals").all()).toEqual([]);
      // los datos preexistentes sobreviven
      expect(db.prepare("SELECT username FROM users WHERE username='historical-admin'").get()).toBeTruthy();
    } finally {
      db.close();
    }
    // idempotente
    expect((await migrateSqlite(path)).applied).toEqual([]);
  });

  it("migration v24 and schema-additions share one DDL definition", () => {
    const root = join(__dirname, "../..");
    const file = readFileSync(join(root, "schema-additions/pqc-hybrid.sql"), "utf8");
    const create = file.match(/CREATE TABLE[\s\S]*?\)\s*;/)?.[0];
    expect(create).toBeTruthy();
    expect(normalize(create!)).toBe(normalize(SLH_DSA_TIMESTAMP_SEALS_TABLE_DDL));
    expect(MIGRATIONS.find((migration) => migration.version === 24)?.statements).toEqual([
      SLH_DSA_TIMESTAMP_SEALS_TABLE_DDL,
      SLH_DSA_TIMESTAMP_SEALS_SUBJECT_INDEX_DDL,
    ]);
  });
});

// v0.11.0 — migracion v25 (webhooks_openapi_sessions_2fa): webhooks salientes
// firmados, API keys de scopes minimos, codigos de respaldo 2FA y las columnas
// de sesiones que necesita el listado/revocacion.
describe("migracion v25: webhooks_openapi_sessions_2fa", () => {
  const normalize = (sql: string) =>
    sql.replace(/--[^\n]*/g, " ").replace(/\s+/g, " ").replace(/\s*([(),])\s*/g, "$1").trim().replace(/;+$/, "");

  it("crea las tablas nuevas y las columnas de sesiones sobre una base v24, preservando los datos", async () => {
    const path = tempDb();
    await makeHistoricalDb(path, 24);
    const migrated = await migrateSqlite(path);
    expect(migrated.applied).toEqual(["webhooks_openapi_sessions_2fa", "activitypub_inbox", "did_key_events", "v28_gst_v2_replay_store", "v29_neutral_commerce_rails"]);
    expect(migrated.to).toBe(29);

    const db = new Database(path);
    try {
      const columns = (table: string) =>
        db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((row: any) => row.name);

      for (const [table, expected] of [
        ["webhooks", ["id", "url", "secret_enc", "secret_iv", "events_json", "enabled", "created_by", "created_at", "updated_at"]],
        ["webhook_deliveries", ["id", "webhook_id", "event", "status_code", "attempts", "delivered_at", "error_code", "created_at"]],
        ["api_keys", ["id", "name", "key_prefix", "key_hash", "scopes_json", "created_by", "created_at", "last_used_at", "expires_at", "revoked_at"]],
        ["totp_backup_codes", ["id", "user_id", "code_hash", "used_at", "created_at"]],
        ["sessions", ["id", "last_seen_at", "user_agent", "revoked_at"]],
      ] as const) {
        const actual = columns(table);
        for (const column of expected) expect(actual, `${table}.${column}`).toContain(column);
      }

      expect(db.prepare("SELECT id FROM webhooks").all()).toEqual([]);
      expect(db.prepare("SELECT id FROM api_keys").all()).toEqual([]);
      expect(db.prepare("SELECT id FROM totp_backup_codes").all()).toEqual([]);
      // los datos preexistentes sobreviven
      expect(db.prepare("SELECT username FROM users WHERE username='historical-admin'").get()).toBeTruthy();
      expect(db.prepare("SELECT slug FROM pages WHERE slug='historical-page'").get()).toBeTruthy();
    } finally {
      db.close();
    }

    // idempotente: reejecutar no aplica nada y no falla
    expect((await migrateSqlite(path)).applied).toEqual([]);
  });

  it("la cadena completa llega a v29 y schemaVersion la refleja", () => {
    expect(schemaVersion()).toBe(29);
    expect(MIGRATIONS.map((migration) => migration.version)).toEqual(
      Array.from({ length: 29 }, (_, index) => index + 1)
    );
    expect(pendingFrom(24)).toMatchObject([
      { version: 25, name: "webhooks_openapi_sessions_2fa" },
      { version: 26, name: "activitypub_inbox" },
      { version: 27, name: "did_key_events" },
      { version: 28, name: "v28_gst_v2_replay_store" },
      { version: 29, name: "v29_neutral_commerce_rails" },
    ] as any);
  });

  it("migration v25 y schema-additions comparten una unica definicion de DDL", () => {
    const root = join(__dirname, "../..");
    const file = readFileSync(join(root, "schema-additions/webhooks-openapi-sessions-2fa.sql"), "utf8");
    const creates = [...file.matchAll(/CREATE TABLE[\s\S]*?\)\s*;/g)].map((match) => normalize(match[0]));
    expect(creates).toEqual([
      normalize(WEBHOOKS_TABLE_DDL),
      normalize(WEBHOOK_DELIVERIES_TABLE_DDL),
      normalize(API_KEYS_TABLE_DDL),
      normalize(TOTP_BACKUP_CODES_TABLE_DDL),
    ]);
    expect(MIGRATIONS.find((migration) => migration.version === 25)?.statements).toEqual([
      WEBHOOKS_TABLE_DDL,
      WEBHOOKS_ENABLED_INDEX_DDL,
      WEBHOOK_DELIVERIES_TABLE_DDL,
      WEBHOOK_DELIVERIES_WEBHOOK_INDEX_DDL,
      API_KEYS_TABLE_DDL,
      API_KEYS_PREFIX_INDEX_DDL,
      TOTP_BACKUP_CODES_TABLE_DDL,
      TOTP_BACKUP_CODES_USER_INDEX_DDL,
    ]);
  });

  it("schema.sql regenerado declara las tablas nuevas y el contrato las exige", () => {
    const root = join(__dirname, "../..");
    const schema = readFileSync(join(root, "schema.sql"), "utf8");
    for (const table of ["webhooks", "webhook_deliveries", "api_keys", "totp_backup_codes"]) {
      expect(schema, `schema.sql debe declarar ${table}`).toContain(`CREATE TABLE IF NOT EXISTS ${table} (`);
      expect(Object.keys(REQUIRED_SCHEMA_COLUMNS)).toContain(table);
    }
    expect(REQUIRED_SCHEMA_COLUMNS.sessions).toContain("revoked_at");
  });
});

// v0.12.0 — migracion v26 (activitypub_inbox): seguidores ActivityPub del nodo
// y actividades entrantes ya procesadas (idempotencia por activity_id +
// tombstone de Delete). Ninguna columna guarda material de firma.
describe("migracion v26: activitypub_inbox", () => {
  const normalize = (sql: string) =>
    sql.replace(/--[^\n]*/g, " ").replace(/\s+/g, " ").replace(/\s*([(),])\s*/g, "$1").trim().replace(/;+$/, "");

  it("crea ap_followers y ap_inbox_activities sobre una base v25, preservando los datos", async () => {
    const path = tempDb();
    await makeHistoricalDb(path, 25);
    const migrated = await migrateSqlite(path);
    expect(migrated.applied).toEqual(["activitypub_inbox", "did_key_events", "v28_gst_v2_replay_store", "v29_neutral_commerce_rails"]);
    expect(migrated.from).toBe(25);
    expect(migrated.to).toBe(29);

    const db = new Database(path);
    try {
      const columns = (table: string) =>
        db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((row: any) => row.name);

      for (const [table, expected] of [
        ["ap_followers", ["actor_uri", "inbox_uri", "shared_inbox_uri", "follow_activity_id", "status", "created_at", "updated_at"]],
        ["ap_inbox_activities", ["activity_id", "actor_uri", "activity_type", "object_id", "payload_json", "received_at", "deleted_at"]],
      ] as const) {
        const actual = columns(table);
        for (const column of expected) expect(actual, `${table}.${column}`).toContain(column);
      }

      // Claves primarias reales: un replay no puede duplicar la fila.
      expect(db.prepare("SELECT actor_uri FROM ap_followers").all()).toEqual([]);
      expect(db.prepare("SELECT activity_id FROM ap_inbox_activities").all()).toEqual([]);

      db.prepare(
        "INSERT INTO ap_followers (actor_uri, inbox_uri, status, created_at, updated_at) VALUES (?,?,?,?,?)"
      ).run("https://remote.example/ap/actor", "https://remote.example/ap/inbox", "pending", "2026-11-25T12:00:00.000Z", "2026-11-25T12:00:00.000Z");
      expect(() =>
        db.prepare(
          "INSERT INTO ap_followers (actor_uri, inbox_uri, status, created_at, updated_at) VALUES (?,?,?,?,?)"
        ).run("https://remote.example/ap/actor", "https://other.example/ap/inbox", "accepted", "2026-11-25T12:00:01.000Z", "2026-11-25T12:00:01.000Z")
      ).toThrow();

      db.prepare(
        "INSERT INTO ap_inbox_activities (activity_id, actor_uri, activity_type, payload_json, received_at) VALUES (?,?,?,?,?)"
      ).run("https://remote.example/ap/create/1", "https://remote.example/ap/actor", "Create", "{}", "2026-11-25T12:00:00.000Z");
      expect(() =>
        db.prepare(
          "INSERT INTO ap_inbox_activities (activity_id, actor_uri, activity_type, payload_json, received_at) VALUES (?,?,?,?,?)"
        ).run("https://remote.example/ap/create/1", "https://remote.example/ap/actor", "Create", "{}", "2026-11-25T12:00:02.000Z")
      ).toThrow();

      // `deleted_at` es un tombstone: la fila sigue y el id queda reservado.
      db.prepare("UPDATE ap_inbox_activities SET deleted_at = ? WHERE activity_id = ?").run(
        "2026-11-25T12:05:00.000Z",
        "https://remote.example/ap/create/1"
      );
      expect(
        db.prepare("SELECT deleted_at FROM ap_inbox_activities WHERE activity_id = ?").get("https://remote.example/ap/create/1")
      ).toMatchObject({ deleted_at: "2026-11-25T12:05:00.000Z" });

      // los datos preexistentes sobreviven
      expect(db.prepare("SELECT username FROM users WHERE username='historical-admin'").get()).toBeTruthy();
      expect(db.prepare("SELECT slug FROM pages WHERE slug='historical-page'").get()).toBeTruthy();
    } finally {
      db.close();
    }

    // idempotente: reejecutar no aplica nada y no falla
    expect((await migrateSqlite(path)).applied).toEqual([]);
  });

  it("la cadena completa llega a v29, con v29 como ultima migracion pendiente desde v27", () => {
    expect(schemaVersion()).toBe(29);
    expect(MIGRATIONS).toHaveLength(29);
    expect(pendingFrom(25)).toMatchObject([
      { version: 26, name: "activitypub_inbox" },
      { version: 27, name: "did_key_events" },
      { version: 28, name: "v28_gst_v2_replay_store" },
      { version: 29, name: "v29_neutral_commerce_rails" },
    ] as any);
    expect(pendingFrom(26)).toMatchObject([
      { version: 27, name: "did_key_events" },
      { version: 28, name: "v28_gst_v2_replay_store" },
      { version: 29, name: "v29_neutral_commerce_rails" },
    ] as any);
    expect(pendingFrom(27)).toMatchObject([
      { version: 28, name: "v28_gst_v2_replay_store" },
      { version: 29, name: "v29_neutral_commerce_rails" },
    ] as any);
    expect(pendingFrom(28)).toMatchObject([{ version: 29, name: "v29_neutral_commerce_rails" }] as any);
    expect(pendingFrom(29)).toEqual([]);
  });

  it("migration v26 y schema-additions comparten una unica definicion de DDL", () => {
    const root = join(__dirname, "../..");
    const file = readFileSync(join(root, "schema-additions/activitypub-inbox.sql"), "utf8");
    const creates = [...file.matchAll(/CREATE TABLE[\s\S]*?\)\s*;/g)].map((match) => normalize(match[0]));
    expect(creates).toEqual([
      normalize(AP_FOLLOWERS_TABLE_DDL),
      normalize(AP_INBOX_ACTIVITIES_TABLE_DDL),
    ]);
    expect(MIGRATIONS.find((migration) => migration.version === 26)?.statements).toEqual([
      AP_FOLLOWERS_TABLE_DDL,
      AP_FOLLOWERS_STATUS_INDEX_DDL,
      AP_INBOX_ACTIVITIES_TABLE_DDL,
      AP_INBOX_ACTIVITIES_ACTOR_INDEX_DDL,
    ]);
    expect(MIGRATIONS.find((migration) => migration.version === 26)?.createsTables).toMatchObject({
      ap_followers: expect.arrayContaining(["actor_uri", "inbox_uri", "status"]),
      ap_inbox_activities: expect.arrayContaining(["activity_id", "actor_uri", "payload_json", "deleted_at"]),
    });
  });

  it("schema.sql regenerado declara las tablas de ActivityPub y el contrato las exige", () => {
    const root = join(__dirname, "../..");
    const schema = readFileSync(join(root, "schema.sql"), "utf8");
    for (const table of ["ap_followers", "ap_inbox_activities"]) {
      expect(schema, `schema.sql debe declarar ${table}`).toContain(`CREATE TABLE IF NOT EXISTS ${table} (`);
      expect(Object.keys(REQUIRED_SCHEMA_COLUMNS)).toContain(table);
    }
    expect(REQUIRED_SCHEMA_COLUMNS.ap_followers).toEqual(
      expect.arrayContaining(["actor_uri", "inbox_uri", "shared_inbox_uri", "follow_activity_id", "status"])
    );
    expect(REQUIRED_SCHEMA_COLUMNS.ap_inbox_activities).toEqual(
      expect.arrayContaining(["activity_id", "actor_uri", "activity_type", "object_id", "payload_json", "received_at", "deleted_at"])
    );
    // Ninguna columna persistida guarda firma o clave.
    expect(REQUIRED_SCHEMA_COLUMNS.ap_inbox_activities).not.toContain("signature");
    expect(REQUIRED_SCHEMA_COLUMNS.ap_followers).not.toContain("public_key");
  });
});

describe("v28: gst_replay_nonces (anti-replay GST v2) + SQLiteReplayStore", () => {
  it("schema.sql declara la tabla y el índice; el contrato exige sus 5 columnas", () => {
    const root = join(__dirname, "../..");
    const schema = readFileSync(join(root, "schema.sql"), "utf8");
    expect(schema).toContain("CREATE TABLE IF NOT EXISTS gst_replay_nonces (");
    expect(schema.replace(/\s+/g, " ")).toContain("CREATE INDEX IF NOT EXISTS idx_gst_replay_nonces_expires ON gst_replay_nonces(expires_at)");
    expect(REQUIRED_SCHEMA_COLUMNS.gst_replay_nonces).toEqual([
      "nonce_hash",
      "scope",
      "issuer_id",
      "seen_at",
      "expires_at",
    ]);
    expect(GST_REPLAY_NONCES_TABLE_DDL).toContain("gst_replay_nonces");
    expect(GST_REPLAY_NONCES_EXPIRES_INDEX_DDL).toContain("idx_gst_replay_nonces_expires");
  });

  it("la cadena v1 -> v29 es idempotente en SQLite real y crea la tabla con índice", async () => {
    const path = tempDb();
    await makeHistoricalDb(path, 1);
    const result = await migrateSqlite(path);
    expect(result.to).toBe(29);
    expect(result.applied).toContain("v28_gst_v2_replay_store");
    expect(result.applied.at(-1)).toBe("v29_neutral_commerce_rails");
    // Re-ejecutar no hace nada (idempotente, sin duplicados).
    expect((await migrateSqlite(path)).applied).toEqual([]);

    const db = new Database(path);
    const cols = (db.prepare("PRAGMA table_info(gst_replay_nonces)").all() as any[]).map((c) => c.name);
    expect(cols.sort()).toEqual(["expires_at", "issuer_id", "nonce_hash", "scope", "seen_at"]);
    const idx = db.prepare("PRAGMA index_list(gst_replay_nonces)").all() as any[];
    expect(idx.some((i) => i.name === "idx_gst_replay_nonces_expires")).toBe(true);
    db.close();
  });

  it("SQLiteReplayStore: primer consumo ok, replay REPLAY_DETECTED, purga de vencidos e input inválido", async () => {
    const path = tempDb();
    await applySchema(path, { quiet: true });
    const db = new Database(path);
    db.exec(GST_REPLAY_NONCES_TABLE_DDL);
    db.exec(GST_REPLAY_NONCES_EXPIRES_INDEX_DDL);
    const store = new SQLiteReplayStore(db);

    const now = 1_800_000_000;
    const first = store.consumeNonce({ scope: "gst-v2", issuerId: "did:apw:nodo.example", nonce: "abc123", nowSec: now, ttlSec: 300 });
    expect(first).toEqual({ ok: true, firstSeen: true });
    // El nonce crudo NUNCA se persiste: solo su hash.
    const rows = db.prepare("SELECT nonce_hash, scope, issuer_id FROM gst_replay_nonces").all() as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0].nonce_hash).toBe(hashNonce("gst-v2", "did:apw:nodo.example", "abc123"));
    expect(rows[0].nonce_hash).not.toContain("abc123");
    expect(rows[0].scope).toBe("gst-v2");

    // Replay dentro del TTL -> REPLAY_DETECTED (fail-closed, changes === 0).
    const replay = store.consumeNonce({ scope: "gst-v2", issuerId: "did:apw:nodo.example", nonce: "abc123", nowSec: now + 10, ttlSec: 300 });
    expect(replay).toEqual({ ok: false, code: "REPLAY_DETECTED" });

    // H-1: mismo nonce en otro scope o en otro issuerId NO colisiona.
    expect(store.consumeNonce({ scope: "other-scope", issuerId: "did:apw:nodo.example", nonce: "abc123", nowSec: now + 10, ttlSec: 300 })).toEqual({ ok: true, firstSeen: true });
    expect(store.consumeNonce({ scope: "gst-v2", issuerId: "did:apw:other.example", nonce: "abc123", nowSec: now + 10, ttlSec: 300 })).toEqual({ ok: true, firstSeen: true });
    // Repetir el mismo (scope, issuerId, nonce) en el nuevo dominio sí devuelve REPLAY_DETECTED.
    expect(store.consumeNonce({ scope: "other-scope", issuerId: "did:apw:nodo.example", nonce: "abc123", nowSec: now + 15, ttlSec: 300 })).toEqual({ ok: false, code: "REPLAY_DETECTED" });
    // Sin ambigüedad de fronteras de concatenación ("a"+"bc" vs "ab"+"c").
    expect(hashNonce("a", "bc", "d")).not.toBe(hashNonce("ab", "c", "d"));

    // Otro nonce sí entra.
    expect(store.consumeNonce({ scope: "gst-v2", issuerId: "did:apw:nodo.example", nonce: "xyz789", nowSec: now + 10, ttlSec: 300 }).ok).toBe(true);

    // Entrada inválida -> INVALID_INPUT sin tocar la tabla.
    for (const bad of [
      { scope: "", issuerId: "i", nonce: "n", nowSec: now, ttlSec: 300 },
      { scope: "gst-v2", issuerId: "", nonce: "n", nowSec: now, ttlSec: 300 },
      { scope: "gst-v2", issuerId: "i", nonce: "", nowSec: now, ttlSec: 300 },
      { scope: "gst-v2", issuerId: "i", nonce: "n", nowSec: now, ttlSec: 0 },
      { scope: "gst-v2", issuerId: "i", nonce: "n", nowSec: now, ttlSec: NaN },
    ]) {
      expect(store.consumeNonce(bad as any)).toEqual({ ok: false, code: "INVALID_INPUT" });
    }

    // Purga acotada: un nonce vencido se elimina en la siguiente escritura.
    store.consumeNonce({ scope: "gst-v2", issuerId: "i", nonce: "old", nowSec: now - 1000, ttlSec: 10 }); // ya vencido al crearse? no: seen now-1000, expira now-990
    const before = (db.prepare("SELECT COUNT(*) AS c FROM gst_replay_nonces").get() as any).c;
    store.consumeNonce({ scope: "gst-v2", issuerId: "i", nonce: "fresh", nowSec: now + 5000, ttlSec: 300 });
    const afterRows = db.prepare("SELECT nonce_hash FROM gst_replay_nonces").all() as any[];
    expect(afterRows.some((r) => r.nonce_hash === hashNonce("gst-v2", "i", "old"))).toBe(false);
    expect(afterRows.length).toBeLessThanOrEqual(before);

    // Tras expirar el TTL, el mismo nonce puede usarse de nuevo (ventana cerrada).
    const reused = store.consumeNonce({ scope: "gst-v2", issuerId: "did:apw:nodo.example", nonce: "abc123", nowSec: now + 400, ttlSec: 300 });
    expect(reused).toEqual({ ok: true, firstSeen: true });
    db.close();
  });
});

// ---------------------------------------------------------------------------
// M-20A — migracion v29: rieles transaccionales NEUTRALES (commerce_*).
// Cero pasarelas, cero columnas de tarjetas: ofertas declarativas, miembros,
// entitlements idempotentes y sesiones de lector (solo SHA-256 del token).
// ---------------------------------------------------------------------------
describe("v29: neutral commerce rails (commerce_offers/members/entitlements/member_sessions)", () => {
  const normalize = (sql: string) =>
    sql.replace(/--[^\n]*/g, " ").replace(/\s+/g, " ").replace(/\s*([(),])\s*/g, "$1").trim().replace(/;+$/, "");

  it("schema.sql declara las 4 tablas y el indice; el contrato exige todas sus columnas", () => {
    const root = join(__dirname, "../..");
    const schema = readFileSync(join(root, "schema.sql"), "utf8");
    for (const table of ["commerce_offers", "commerce_members", "commerce_entitlements", "commerce_member_sessions"]) {
      expect(schema, `schema.sql debe declarar ${table}`).toContain(`CREATE TABLE IF NOT EXISTS ${table} (`);
      expect(Object.keys(REQUIRED_SCHEMA_COLUMNS)).toContain(table);
    }
    expect(schema.replace(/\s+/g, " ")).toContain(
      "CREATE INDEX IF NOT EXISTS idx_commerce_entitlements_lookup ON commerce_entitlements(member_id, offer_id, status, current_period_end)"
    );
    expect(REQUIRED_SCHEMA_COLUMNS.commerce_offers).toEqual([
      "id", "slug", "name", "summary", "kind", "display_price", "currency",
      "billing_interval", "checkout_url", "terms_url", "fulfillment_summary",
      "trust_mode", "metadata_json", "active", "created_at", "updated_at",
    ]);
    expect(REQUIRED_SCHEMA_COLUMNS.commerce_members).toEqual([
      "id", "email", "email_verified_at", "display_name", "reader_did",
      "status", "created_at", "updated_at",
    ]);
    expect(REQUIRED_SCHEMA_COLUMNS.commerce_entitlements).toEqual([
      "id", "member_id", "offer_id", "grant_source", "external_ref",
      "idempotency_key", "status", "current_period_end", "trust_receipt_json",
      "created_at", "updated_at",
    ]);
    expect(REQUIRED_SCHEMA_COLUMNS.commerce_member_sessions).toEqual([
      "id", "member_id", "token_hash", "purpose", "expires_at",
      "consumed_at", "revoked_at", "created_at",
    ]);
    // Neutrales por construccion: ninguna columna de tarjeta/pago/pasarela.
    for (const table of ["commerce_offers", "commerce_members", "commerce_entitlements", "commerce_member_sessions"]) {
      for (const column of REQUIRED_SCHEMA_COLUMNS[table]) {
        expect(column.toLowerCase()).not.toMatch(/card|stripe|mercadopago|paddle|lemonsqueezy|paypal|pan|cvv/);
      }
    }
  });

  it("la cadena v1 -> v29 es idempotente en SQLite real y crea las 4 tablas con sus columnas", async () => {
    const path = tempDb();
    await makeHistoricalDb(path, 1);
    const result = await migrateSqlite(path);
    expect(result.to).toBe(29);
    expect(result.applied.at(-1)).toBe("v29_neutral_commerce_rails");
    // Re-ejecutar no hace nada (idempotente).
    expect((await migrateSqlite(path)).applied).toEqual([]);

    const db = new Database(path);
    try {
      const cols = (table: string) =>
        (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c) => c.name);
      expect(cols("commerce_offers").sort()).toEqual([...REQUIRED_SCHEMA_COLUMNS.commerce_offers].sort());
      expect(cols("commerce_members").sort()).toEqual([...REQUIRED_SCHEMA_COLUMNS.commerce_members].sort());
      expect(cols("commerce_entitlements").sort()).toEqual([...REQUIRED_SCHEMA_COLUMNS.commerce_entitlements].sort());
      expect(cols("commerce_member_sessions").sort()).toEqual([...REQUIRED_SCHEMA_COLUMNS.commerce_member_sessions].sort());
      const idx = db.prepare("PRAGMA index_list(commerce_entitlements)").all() as any[];
      expect(idx.some((i) => i.name === "idx_commerce_entitlements_lookup")).toBe(true);
      // idempotency_key es UNIQUE (anti-replay atomico) y token_hash tambien.
      const entIdx = db.prepare("PRAGMA index_list(commerce_entitlements)").all() as any[];
      expect(entIdx.some((i) => i.unique === 1)).toBe(true);
      const sesIdx = db.prepare("PRAGMA index_list(commerce_member_sessions)").all() as any[];
      expect(sesIdx.some((i) => i.unique === 1)).toBe(true);
      // Los datos historicos sobreviven la migracion.
      expect(db.prepare("SELECT username FROM users WHERE username='historical-admin'").get()).toBeTruthy();
    } finally {
      db.close();
    }
  });

  it("una base v28 sin las tablas commerce las recibe al migrar, preservando datos", async () => {
    const path = tempDb();
    await makeHistoricalDb(path, 28);
    const before = new Database(path);
    before.prepare("INSERT OR REPLACE INTO users (username,password_hash,role,created_at) VALUES (?,?,?,?)")
      .run("pre-v29-admin", "hash-preserved", "admin", "2020-01-01T00:00:00.000Z");
    before.close();

    const migrated = await migrateSqlite(path);
    expect(migrated.from).toBe(28);
    expect(migrated.to).toBe(29);
    expect(migrated.applied).toEqual(["v29_neutral_commerce_rails"]);

    const db = new Database(path);
    try {
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='commerce_offers'").get()).toBeTruthy();
      expect(db.prepare("SELECT username FROM users WHERE username='pre-v29-admin'").get()).toBeTruthy();
      // M-20A: las columnas de acceso del paywall tambien llegan a publications.
      const pubCols = (db.prepare("PRAGMA table_info(publications)").all() as any[]).map((c) => c.name);
      expect(pubCols).toContain("access");
      expect(pubCols).toContain("teaser");
      expect(pubCols).toContain("offer_slug");
      const accessDefault = (db.prepare("PRAGMA table_info(publications)").all() as any[]).find((c) => c.name === "access");
      expect(String(accessDefault.dflt_value)).toContain("public");
    } finally {
      db.close();
    }
    expect((await migrateSqlite(path)).applied).toEqual([]);
  });

  it("migration v29 y schema-additions/commerce.sql comparten una unica definicion de DDL", () => {
    const root = join(__dirname, "../..");
    const file = readFileSync(join(root, "schema-additions/commerce.sql"), "utf8");
    const creates = [...file.matchAll(/CREATE TABLE[\s\S]*?\)\s*;/g)].map((match) => normalize(match[0]));
    expect(creates).toEqual([
      normalize(COMMERCE_OFFERS_TABLE_DDL),
      normalize(COMMERCE_MEMBERS_TABLE_DDL),
      normalize(COMMERCE_ENTITLEMENTS_TABLE_DDL),
      normalize(COMMERCE_MEMBER_SESSIONS_TABLE_DDL),
    ]);
    const indexes = [...file.matchAll(/CREATE INDEX[\s\S]*?;\s*$/gm)].map((match) => normalize(match[0]));
    expect(indexes).toContain(normalize(COMMERCE_ENTITLEMENTS_LOOKUP_INDEX_DDL));
    expect(MIGRATIONS.find((migration) => migration.version === 29)?.statements).toEqual([
      COMMERCE_OFFERS_TABLE_DDL,
      COMMERCE_MEMBERS_TABLE_DDL,
      COMMERCE_ENTITLEMENTS_TABLE_DDL,
      COMMERCE_ENTITLEMENTS_LOOKUP_INDEX_DDL,
      COMMERCE_MEMBER_SESSIONS_TABLE_DDL,
    ]);
    expect(MIGRATIONS.find((migration) => migration.version === 29)?.createsTables).toMatchObject({
      commerce_offers: expect.arrayContaining(["id", "slug", "kind", "checkout_url", "trust_mode"]),
      commerce_members: expect.arrayContaining(["id", "email", "status"]),
      commerce_entitlements: expect.arrayContaining(["id", "member_id", "offer_id", "idempotency_key", "status"]),
      commerce_member_sessions: expect.arrayContaining(["id", "member_id", "token_hash", "purpose", "expires_at"]),
    });
  });
});
