// D1 & SQLite admin user management store with session revocation and last-admin protection.
import { openSqlite } from "@portaless/sqlite-driver";
import { hashPassword } from "@portaless/auth/password";

export const USER_ALREADY_EXISTS = "USER_ALREADY_EXISTS";

const USERS_TABLE_DDL = `
  CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL,
    created_at TEXT NOT NULL,
    email TEXT,
    provider TEXT,
    totp_secret TEXT,
    totp_enabled_at TEXT,
    oauth_provider TEXT,
    oauth_subject TEXT
  )
`;

const SESSIONS_TABLE_DDL = `
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    role TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    mfa_verified INTEGER NOT NULL DEFAULT 0
  )
`;

function isUniqueViolation(err) {
  const code = err?.code;
  if (
    code === "SQLITE_CONSTRAINT_PRIMARYKEY" ||
    code === "SQLITE_CONSTRAINT_UNIQUE" ||
    code === "SQLITE_CONSTRAINT"
  ) {
    return true;
  }
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT|D1_ERROR.*UNIQUE/i.test(
    String(err?.message ?? "")
  );
}

function toSafeUser(row) {
  if (!row) return null;
  return {
    id: row.username,
    username: row.username,
    email: row.email ?? null,
    role: row.role,
    createdAt: row.created_at,
    provider: row.provider ?? "password",
  };
}

class D1AdminUsersStore {
  constructor(db) {
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.db.prepare(USERS_TABLE_DDL).bind().run();
        await this.db.prepare(SESSIONS_TABLE_DDL).bind().run();
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async listUsers() {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare(
        "SELECT username, role, created_at, email, provider FROM users ORDER BY created_at ASC, username ASC"
      )
      .bind()
      .all();
    return (results ?? []).map(toSafeUser);
  }

  async getUser(username) {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare(
        "SELECT username, role, created_at, email, provider FROM users WHERE username = ? LIMIT 1"
      )
      .bind(username)
      .all();
    return toSafeUser(results?.[0] ?? null);
  }

  async countAdmins() {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'")
      .bind()
      .all();
    return Number(results?.[0]?.cnt ?? 0);
  }

  async createUser({ username, password, role, email = null }) {
    await this.ensureSchema();
    const existing = await this.getUser(username);
    if (existing) throw new Error(USER_ALREADY_EXISTS);

    const passwordHash = await hashPassword(password);
    const createdAt = new Date().toISOString();
    try {
      await this.db
        .prepare(
          "INSERT INTO users (username, password_hash, role, created_at, email, provider) VALUES (?, ?, ?, ?, ?, 'password')"
        )
        .bind(username, passwordHash, role, createdAt, email)
        .run();
    } catch (err) {
      if (isUniqueViolation(err)) throw new Error(USER_ALREADY_EXISTS);
      throw err;
    }
    return this.getUser(username);
  }

  async revokeSessions(username) {
    await this.ensureSchema();
    try {
      await this.db.prepare("DELETE FROM sessions WHERE username = ?").bind(username).run();
    } catch {
      // ignore if sessions table absent in minimal test mock
    }
  }

  async updateUser(username, { role, password }) {
    await this.ensureSchema();
    const existing = await this.getUser(username);
    if (!existing) {
      return { ok: false, status: 404, error: "not_found", message: "Usuario no encontrado." };
    }
    if (role !== undefined && existing.role === "admin" && role !== "admin") {
      const admins = await this.countAdmins();
      if (admins <= 1) {
        return {
          ok: false,
          status: 409,
          error: "last_admin_protected",
          message: "No se puede degradar al último administrador del sistema.",
        };
      }
    }

    if (role !== undefined && password !== undefined) {
      const passwordHash = await hashPassword(password);
      await this.db
        .prepare("UPDATE users SET role = ?, password_hash = ? WHERE username = ?")
        .bind(role, passwordHash, username)
        .run();
    } else if (role !== undefined) {
      await this.db
        .prepare("UPDATE users SET role = ? WHERE username = ?")
        .bind(role, username)
        .run();
    } else if (password !== undefined) {
      const passwordHash = await hashPassword(password);
      await this.db
        .prepare("UPDATE users SET password_hash = ? WHERE username = ?")
        .bind(passwordHash, username)
        .run();
    }

    await this.revokeSessions(username);
    return { ok: true, user: await this.getUser(username) };
  }

  async deleteUser(username, actorId) {
    await this.ensureSchema();
    if (actorId && username === actorId) {
      return {
        ok: false,
        status: 409,
        error: "cannot_delete_self",
        message: "No puedes eliminar tu propia cuenta.",
      };
    }
    const existing = await this.getUser(username);
    if (!existing) {
      return { ok: false, status: 404, error: "not_found", message: "Usuario no encontrado." };
    }
    if (existing.role === "admin") {
      const admins = await this.countAdmins();
      if (admins <= 1) {
        return {
          ok: false,
          status: 409,
          error: "last_admin_protected",
          message: "No se puede eliminar al último administrador del sistema.",
        };
      }
    }
    await this.revokeSessions(username);
    await this.db.prepare("DELETE FROM users WHERE username = ?").bind(username).run();
    return { ok: true, removed: true };
  }
}

class SqliteAdminUsersStore {
  constructor(db) {
    this.db = db;
    this.db.exec(USERS_TABLE_DDL);
    this.db.exec(SESSIONS_TABLE_DDL);
  }

  async listUsers() {
    const rows = this.db
      .prepare(
        "SELECT username, role, created_at, email, provider FROM users ORDER BY created_at ASC, username ASC"
      )
      .all();
    return rows.map(toSafeUser);
  }

  async getUser(username) {
    const row = this.db
      .prepare(
        "SELECT username, role, created_at, email, provider FROM users WHERE username = ? LIMIT 1"
      )
      .get(username);
    return toSafeUser(row ?? null);
  }

  async countAdmins() {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'")
      .get();
    return Number(row?.cnt ?? 0);
  }

  async createUser({ username, password, role, email = null }) {
    const existing = await this.getUser(username);
    if (existing) throw new Error(USER_ALREADY_EXISTS);

    const passwordHash = await hashPassword(password);
    const createdAt = new Date().toISOString();
    try {
      this.db
        .prepare(
          "INSERT INTO users (username, password_hash, role, created_at, email, provider) VALUES (?, ?, ?, ?, ?, 'password')"
        )
        .run(username, passwordHash, role, createdAt, email);
    } catch (err) {
      if (isUniqueViolation(err)) throw new Error(USER_ALREADY_EXISTS);
      throw err;
    }
    return this.getUser(username);
  }

  async revokeSessions(username) {
    try {
      this.db.prepare("DELETE FROM sessions WHERE username = ?").run(username);
    } catch {
      // ignore if sessions table absent
    }
  }

  async updateUser(username, { role, password }) {
    const existing = await this.getUser(username);
    if (!existing) {
      return { ok: false, status: 404, error: "not_found", message: "Usuario no encontrado." };
    }
    if (role !== undefined && existing.role === "admin" && role !== "admin") {
      const admins = await this.countAdmins();
      if (admins <= 1) {
        return {
          ok: false,
          status: 409,
          error: "last_admin_protected",
          message: "No se puede degradar al último administrador del sistema.",
        };
      }
    }

    if (role !== undefined && password !== undefined) {
      const passwordHash = await hashPassword(password);
      this.db
        .prepare("UPDATE users SET role = ?, password_hash = ? WHERE username = ?")
        .run(role, passwordHash, username);
    } else if (role !== undefined) {
      this.db
        .prepare("UPDATE users SET role = ? WHERE username = ?")
        .run(role, username);
    } else if (password !== undefined) {
      const passwordHash = await hashPassword(password);
      this.db
        .prepare("UPDATE users SET password_hash = ? WHERE username = ?")
        .run(passwordHash, username);
    }

    await this.revokeSessions(username);
    return { ok: true, user: await this.getUser(username) };
  }

  async deleteUser(username, actorId) {
    if (actorId && username === actorId) {
      return {
        ok: false,
        status: 409,
        error: "cannot_delete_self",
        message: "No puedes eliminar tu propia cuenta.",
      };
    }
    const existing = await this.getUser(username);
    if (!existing) {
      return { ok: false, status: 404, error: "not_found", message: "Usuario no encontrado." };
    }
    if (existing.role === "admin") {
      const admins = await this.countAdmins();
      if (admins <= 1) {
        return {
          ok: false,
          status: 409,
          error: "last_admin_protected",
          message: "No se puede eliminar al último administrador del sistema.",
        };
      }
    }
    await this.revokeSessions(username);
    this.db.prepare("DELETE FROM users WHERE username = ?").run(username);
    return { ok: true, removed: true };
  }
}

export async function createAdminUsersStore(env = {}) {
  if (env?.DB) return new D1AdminUsersStore(env.DB);
  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return new SqliteAdminUsersStore(db);
  }
  return null;
}
