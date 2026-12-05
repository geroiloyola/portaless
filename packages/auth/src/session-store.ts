// Gestion de sesiones. Igual que el resto de los modulos nuevos de
// Portaless, el MVP usa un store en memoria -- se pierde al reiniciar el
// proceso. Ver docs/architecture/authentication.md para el plan de
// migracion a persistencia real (SQLite, coherente con el resto del
// roadmap de persistencia del proyecto).
//
// v0.0.9.30: destroyAllForUser() cierra todas las sesiones de un usuario
// (se usa al cambiar o resetear la contrasena). Es OPCIONAL en la interfaz
// para no romper D1SessionStore / SqliteSessionStore mientras no lo
// implementen: AuthService lo llama solo si existe y avisa si falta.

import { randomBytes, randomUUID } from "node:crypto";
import type { SessionRecord, SessionSummary, Role } from "./types";
import { hashOpaqueToken } from "./token-hash";

const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 horas.

export interface SessionCreateOptions {
  mfaVerified?: boolean;
  userAgent?: string | null;
}

export interface SessionStore {
  create(username: string, role: Role, options?: SessionCreateOptions): Promise<SessionRecord>;
  get(token: string): Promise<SessionRecord | null>;
  destroy(token: string): Promise<void>;
  /** Cierra todas las sesiones del usuario. Devuelve cuantas cerro. */
  destroyAllForUser?(username: string): Promise<number>;
  /**
   * v0.11.0: registra la ultima vez visto y el user agent de una sesion valida.
   * Opcional: los stores en memoria de tests no lo necesitan.
   */
  touch?(token: string, patch?: { userAgent?: string | null; at?: string }): Promise<void>;
  /** v0.11.0: sesiones activas del usuario, sin token ni hash. */
  listForUser?(username: string, currentToken?: string | null): Promise<SessionSummary[]>;
  /** v0.11.0: revoca una sesion concreta del usuario. Devuelve si la encontro. */
  revokeById?(id: string, username: string): Promise<boolean>;
  /** v0.11.0: revoca todas las sesiones del usuario salvo la indicada. */
  revokeOthers?(username: string, keepId: string | null): Promise<number>;
}

export class InMemorySessionStore implements SessionStore {
  private sessions = new Map<string, SessionRecord>();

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
    // At rest only the hash; the plaintext token is returned once to the caller.
    this.sessions.set(tokenHash, { ...record, token: tokenHash });
    return record;
  }

  async get(token: string): Promise<SessionRecord | null> {
    const tokenHash = hashOpaqueToken(token);
    const record = this.sessions.get(tokenHash);
    if (!record) return null;
    if (record.revokedAt) return null;
    if (new Date(record.expiresAt).getTime() < Date.now()) {
      this.sessions.delete(tokenHash);
      return null;
    }
    return record;
  }

  async destroy(token: string): Promise<void> {
    this.sessions.delete(hashOpaqueToken(token));
  }

  async destroyAllForUser(username: string): Promise<number> {
    let count = 0;
    for (const [token, record] of this.sessions) {
      if (record.username === username) {
        this.sessions.delete(token);
        count++;
      }
    }
    return count;
  }

  async touch(token: string, patch: { userAgent?: string | null; at?: string } = {}): Promise<void> {
    const record = this.sessions.get(hashOpaqueToken(token));
    if (!record || record.revokedAt) return;
    record.lastSeenAt = patch.at ?? new Date().toISOString();
    if (patch.userAgent !== undefined) record.userAgent = patch.userAgent;
  }

  async listForUser(username: string, currentToken: string | null = null): Promise<SessionSummary[]> {
    const currentHash = currentToken ? hashOpaqueToken(currentToken) : null;
    const now = Date.now();
    const out: SessionSummary[] = [];
    for (const [hash, record] of this.sessions) {
      if (record.username !== username) continue;
      if (record.revokedAt) continue;
      if (new Date(record.expiresAt).getTime() < now) continue;
      out.push({
        id: record.id ?? hash,
        createdAt: record.createdAt,
        lastSeenAt: record.lastSeenAt ?? null,
        expiresAt: record.expiresAt,
        userAgent: record.userAgent ?? null,
        current: currentHash !== null && hash === currentHash,
      });
    }
    return out;
  }

  async revokeById(id: string, username: string): Promise<boolean> {
    const now = new Date().toISOString();
    for (const record of this.sessions.values()) {
      if (record.username !== username || record.id !== id || record.revokedAt) continue;
      record.revokedAt = now;
      return true;
    }
    return false;
  }

  async revokeOthers(username: string, keepId: string | null): Promise<number> {
    const now = new Date().toISOString();
    let count = 0;
    for (const record of this.sessions.values()) {
      if (record.username !== username || record.revokedAt) continue;
      if (keepId && record.id === keepId) continue;
      record.revokedAt = now;
      count++;
    }
    return count;
  }
}
