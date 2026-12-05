// Persistencia real de sesiones para despliegues self-hosted.
// v0.0.9.27: migrado de node:sqlite (require en ESM, Node 22.5+) a
// better-sqlite3 via openSqlite(), mismo cambio que sqlite-users-store.ts.
// Uso: const store = await SqliteSessionStore.open(path);
//
// v0.0.9.30: destroyAllForUser() -- cierra todas las sesiones de un
// usuario (cambio o reset de contrasena).
//
// v0.11.0: listado y revocacion de sesiones activas (id publico, last_seen_at,
// user_agent, revoked_at). get() descarta las revocadas en el mismo request.

import { randomBytes, randomUUID } from "node:crypto";
import type { SessionRecord, SessionSummary, Role } from "../types";
import { hashOpaqueToken } from "../token-hash";
import type { SessionCreateOptions, SessionStore } from "../session-store";
import { openSqlite } from "@portaless/sqlite-driver";

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/** No escribimos last_seen_at en cada request: como mucho una vez por minuto. */
const TOUCH_INTERVAL_MS = 60_000;

const SESSION_COLUMNS =
  "token, username, role, created_at, expires_at, mfa_verified, id, last_seen_at, user_agent, revoked_at";

interface SessionRow {
  token: string;
  username: string;
  role: Role;
  created_at: string;
  expires_at: string;
  mfa_verified: number;
  id: string | null;
  last_seen_at: string | null;
  user_agent: string | null;
  revoked_at: string | null;
}

function rowToRecord(row: SessionRow): SessionRecord {
  return {
    token: row.token,
    username: row.username,
    role: row.role,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    mfaVerified: Boolean(row.mfa_verified),
    id: row.id ?? undefined,
    lastSeenAt: row.last_seen_at,
    userAgent: row.user_agent,
    revokedAt: row.revoked_at,
  };
}

export class SqliteSessionStore implements SessionStore {
  private db: any;

  static async open(dbPath: string): Promise<SqliteSessionStore> {
    return new SqliteSessionStore(await openSqlite(dbPath));
  }

  constructor(db: any) {
    if (typeof db === "string") {
      throw new Error(
        "SqliteSessionStore ya no acepta una ruta en el constructor (v0.0.9.27). " +
          "Usa: await SqliteSessionStore.open(path)"
      );
    }
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        role TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        mfa_verified INTEGER NOT NULL DEFAULT 0,
        id TEXT,
        last_seen_at TEXT,
        user_agent TEXT,
        revoked_at TEXT
      );
    `);
    // Base anterior a v0.11.0: agrega las columnas nuevas sin romper el login.
    for (const column of ["id", "last_seen_at", "user_agent", "revoked_at"]) {
      try {
        this.db.exec(`ALTER TABLE sessions ADD COLUMN ${column} TEXT`);
      } catch {
        // La columna ya existe.
      }
    }
    // Id publico aleatorio (128 bits) para las sesiones previas a v0.11.0.
    try {
      this.db.exec("UPDATE sessions SET id = lower(hex(randomblob(16))) WHERE id IS NULL");
    } catch {
      // Base sin randomblob(): las filas sin id quedan fuera del listado.
    }
  }

  async create(username: string, role: Role, options: SessionCreateOptions = {}): Promise<SessionRecord> {
    const token = randomBytes(32).toString("hex");
    const tokenHash = hashOpaqueToken(token);
    const now = new Date();
    const record: SessionRecord = {
      token,
      username,
      role,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
      mfaVerified: Boolean(options.mfaVerified),
      id: randomUUID(),
      lastSeenAt: now.toISOString(),
      userAgent: options.userAgent ?? null,
      revokedAt: null,
    };

    this.db
      .prepare(
        "INSERT INTO sessions (token, username, role, created_at, expires_at, mfa_verified, id, last_seen_at, user_agent) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .run(
        tokenHash,
        record.username,
        record.role,
        record.createdAt,
        record.expiresAt,
        record.mfaVerified ? 1 : 0,
        record.id,
        record.lastSeenAt,
        record.userAgent
      );

    return record;
  }

  async get(token: string): Promise<SessionRecord | null> {
    const tokenHash = hashOpaqueToken(token);
    const row = this.db
      .prepare(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE token = ?`)
      .get(tokenHash) as SessionRow | undefined;

    if (!row) return null;
    // Revocada o vencida: se descarta en el mismo request (fail-closed).
    if (row.revoked_at) return null;

    if (new Date(row.expires_at).getTime() < Date.now()) {
      await this.destroy(token);
      return null;
    }

    return rowToRecord(row);
  }

  async destroy(token: string): Promise<void> {
    this.db.prepare("DELETE FROM sessions WHERE token = ?").run(hashOpaqueToken(token));
  }

  async destroyAllForUser(username: string): Promise<number> {
    const info = this.db.prepare("DELETE FROM sessions WHERE username = ?").run(username);
    return Number(info?.changes ?? 0);
  }

  async touch(token: string, patch: { userAgent?: string | null; at?: string } = {}): Promise<void> {
    const tokenHash = hashOpaqueToken(token);
    const at = patch.at ?? new Date().toISOString();
    const threshold = new Date(Date.parse(at) - TOUCH_INTERVAL_MS).toISOString();
    if (patch.userAgent !== undefined) {
      this.db
        .prepare(
          "UPDATE sessions SET last_seen_at = ?, user_agent = ? " +
            "WHERE token = ? AND revoked_at IS NULL AND (last_seen_at IS NULL OR last_seen_at < ?)"
        )
        .run(at, patch.userAgent, tokenHash, threshold);
      return;
    }
    this.db
      .prepare(
        "UPDATE sessions SET last_seen_at = ? " +
          "WHERE token = ? AND revoked_at IS NULL AND (last_seen_at IS NULL OR last_seen_at < ?)"
      )
      .run(at, tokenHash, threshold);
  }

  async listForUser(username: string, currentToken: string | null = null): Promise<SessionSummary[]> {
    const currentHash = currentToken ? hashOpaqueToken(currentToken) : null;
    const rows = this.db
      .prepare(
        `SELECT ${SESSION_COLUMNS} FROM sessions ` +
          "WHERE username = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 100"
      )
      .all(username, new Date().toISOString()) as SessionRow[];
    return (rows ?? []).map((row) => ({
      id: row.id ?? "",
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      expiresAt: row.expires_at,
      userAgent: row.user_agent,
      // row.token es el hash almacenado: solo se usa para marcar la sesion
      // actual y nunca se serializa.
      current: currentHash !== null && row.token === currentHash,
    }));
  }

  async revokeById(id: string, username: string): Promise<boolean> {
    const info = this.db
      .prepare("UPDATE sessions SET revoked_at = ? WHERE id = ? AND username = ? AND revoked_at IS NULL")
      .run(new Date().toISOString(), id, username);
    return Number(info?.changes ?? 0) > 0;
  }

  async revokeOthers(username: string, keepId: string | null): Promise<number> {
    const now = new Date().toISOString();
    const info = keepId
      ? this.db
          .prepare(
            "UPDATE sessions SET revoked_at = ? WHERE username = ? AND revoked_at IS NULL AND (id IS NULL OR id <> ?)"
          )
          .run(now, username, keepId)
      : this.db.prepare("UPDATE sessions SET revoked_at = ? WHERE username = ? AND revoked_at IS NULL").run(now, username);
    return Number(info?.changes ?? 0);
  }

  close(): void {
    this.db.close();
  }
}
