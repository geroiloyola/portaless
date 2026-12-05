// Persistencia real de sesiones sobre Cloudflare D1. Mismo binding "DB"
// que d1-users-store.ts.
//
// v0.0.9.30: destroyAllForUser() -- cierra todas las sesiones de un
// usuario (cambio o reset de contrasena).
//
// v0.11.0: listado y revocacion de sesiones activas. La sesion gana un `id`
// publico (nunca el token ni su hash), `last_seen_at`, `user_agent` y
// `revoked_at` para que el panel pueda listarlas y revocarlas de inmediato:
// get() descarta cualquier fila revocada, en el mismo request.

import { randomBytes, randomUUID } from "node:crypto";
import type { SessionRecord, SessionSummary, Role } from "../types";
import { hashOpaqueToken } from "../token-hash";
import type { SessionCreateOptions, SessionStore } from "../session-store";
import type { D1DatabaseLike } from "./d1-users-store";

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

export class D1SessionStore implements SessionStore {
  private ready: Promise<void> | null = null;

  constructor(private db: D1DatabaseLike) {}

  /**
   * Best-effort: una base existente que todavia no corrio la migracion v25
   * recibe las columnas nuevas sin romper el login. Idempotente.
   */
  private ensureSchema(): Promise<void> {
    if (!this.ready) {
      this.ready = (async () => {
        await this.db
          .prepare(
            "CREATE TABLE IF NOT EXISTS sessions (" +
              "token TEXT PRIMARY KEY, username TEXT NOT NULL, role TEXT NOT NULL, " +
              "created_at TEXT NOT NULL, expires_at TEXT NOT NULL, " +
              "mfa_verified INTEGER NOT NULL DEFAULT 0, id TEXT, " +
              "last_seen_at TEXT, user_agent TEXT, revoked_at TEXT)"
          )
          .bind()
          .run();
        for (const column of ["id", "last_seen_at", "user_agent", "revoked_at"]) {
          try {
            await this.db.prepare(`ALTER TABLE sessions ADD COLUMN ${column} TEXT`).bind().run();
          } catch {
            // La columna ya existe.
          }
        }
        // Rellena el id publico de las sesiones anteriores a v0.11.0 con un
        // valor aleatorio de 128 bits (no derivado del token ni de su hash).
        try {
          await this.db
            .prepare("UPDATE sessions SET id = lower(hex(randomblob(16))) WHERE id IS NULL")
            .bind()
            .run();
        } catch {
          // Base sin randomblob(): las filas sin id quedan fuera del listado.
        }
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async create(username: string, role: Role, options: SessionCreateOptions = {}): Promise<SessionRecord> {
    await this.ensureSchema();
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

    await this.db
      .prepare(
        "INSERT INTO sessions (token, username, role, created_at, expires_at, mfa_verified, id, last_seen_at, user_agent) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(
        tokenHash,
        record.username,
        record.role,
        record.createdAt,
        record.expiresAt,
        record.mfaVerified ? 1 : 0,
        record.id,
        record.lastSeenAt,
        record.userAgent
      )
      .run();

    return record;
  }

  async get(token: string): Promise<SessionRecord | null> {
    await this.ensureSchema();
    const tokenHash = hashOpaqueToken(token);
    const row = await this.db
      .prepare(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE token = ?`)
      .bind(tokenHash)
      .first<SessionRow>();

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
    await this.db.prepare("DELETE FROM sessions WHERE token = ?").bind(hashOpaqueToken(token)).run();
  }

  async destroyAllForUser(username: string): Promise<number> {
    const result = (await this.db.prepare("DELETE FROM sessions WHERE username = ?").bind(username).run()) as
      | { meta?: { changes?: number } }
      | undefined;
    return Number(result?.meta?.changes ?? 0);
  }

  async touch(token: string, patch: { userAgent?: string | null; at?: string } = {}): Promise<void> {
    await this.ensureSchema();
    const tokenHash = hashOpaqueToken(token);
    const at = patch.at ?? new Date().toISOString();
    const threshold = new Date(Date.parse(at) - TOUCH_INTERVAL_MS).toISOString();
    if (patch.userAgent !== undefined) {
      await this.db
        .prepare(
          "UPDATE sessions SET last_seen_at = ?, user_agent = ? " +
            "WHERE token = ? AND revoked_at IS NULL AND (last_seen_at IS NULL OR last_seen_at < ?)"
        )
        .bind(at, patch.userAgent, tokenHash, threshold)
        .run();
      return;
    }
    await this.db
      .prepare(
        "UPDATE sessions SET last_seen_at = ? " +
          "WHERE token = ? AND revoked_at IS NULL AND (last_seen_at IS NULL OR last_seen_at < ?)"
      )
      .bind(at, tokenHash, threshold)
      .run();
  }

  async listForUser(username: string, currentToken: string | null = null): Promise<SessionSummary[]> {
    await this.ensureSchema();
    const currentHash = currentToken ? hashOpaqueToken(currentToken) : null;
    const { results } = await this.db
      .prepare(
        `SELECT ${SESSION_COLUMNS} FROM sessions ` +
          "WHERE username = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 100"
      )
      .bind(username, new Date().toISOString())
      .all<SessionRow>();
    return (results ?? []).map((row) => ({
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
    await this.ensureSchema();
    const result = (await this.db
      .prepare("UPDATE sessions SET revoked_at = ? WHERE id = ? AND username = ? AND revoked_at IS NULL")
      .bind(new Date().toISOString(), id, username)
      .run()) as { meta?: { changes?: number } } | undefined;
    return Number(result?.meta?.changes ?? 0) > 0;
  }

  async revokeOthers(username: string, keepId: string | null): Promise<number> {
    await this.ensureSchema();
    const now = new Date().toISOString();
    const result = (await (keepId
      ? this.db
          .prepare(
            "UPDATE sessions SET revoked_at = ? WHERE username = ? AND revoked_at IS NULL AND (id IS NULL OR id <> ?)"
          )
          .bind(now, username, keepId)
          .run()
      : this.db
          .prepare("UPDATE sessions SET revoked_at = ? WHERE username = ? AND revoked_at IS NULL")
          .bind(now, username)
          .run())) as { meta?: { changes?: number } } | undefined;
    return Number(result?.meta?.changes ?? 0);
  }
}
