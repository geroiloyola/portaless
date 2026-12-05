// Codigos de respaldo 2FA de un solo uso (v0.11.0, Fase 1B).
//
// Para que sirven: cuando el usuario no tiene la app TOTP a mano, un codigo de
// respaldo vale como segundo factor. Son 10 codigos con formato XXXX-XXXX
// sobre un alfabeto sin caracteres ambiguos (sin 0/O, 1/I/L), ~39.6 bits cada
// uno. Se devuelven UNA sola vez al generarlos y en la base solo queda
// SHA-256(codigo normalizado) en `totp_backup_codes`.
//
// Reglas:
//   - Consumo atomico de un solo uso: un UPDATE ... WHERE used_at IS NULL.
//     Un segundo intento con el mismo codigo devuelve false (fail-closed).
//   - Regenerar invalida todos los codigos previos no usados.
//   - `user_id` guarda el identificador resuelto del usuario (en el modelo
//     actual de autenticacion, el username; ver resolveUserId en src/lib/rbac.ts).

import { createHash, randomBytes } from "node:crypto";
import { openSqlite } from "@portaless/sqlite-driver";
import {
  TOTP_BACKUP_CODES_TABLE_DDL,
  TOTP_BACKUP_CODES_USER_INDEX_DDL,
} from "@portaless/persistence-migrations/ddl";

export const BACKUP_CODE_COUNT = 10;

/** Sin 0/O/1/I/L: nada de confusiones al copiarlos a mano. */
export const BACKUP_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const BACKUP_CODE_GROUP = 4;
const BACKUP_CODE_GROUPS = 2;

/** Quita guiones, espacios y separadores; pasa a mayusculas. */
export function normalizeBackupCode(code) {
  if (typeof code !== "string") return "";
  return code
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, BACKUP_CODE_GROUP * BACKUP_CODE_GROUPS);
}

export function hashBackupCode(code) {
  return createHash("sha256").update(normalizeBackupCode(code)).digest("hex");
}

function randomChars(length) {
  const alphabetSize = BACKUP_CODE_ALPHABET.length;
  // Rechazo de modulo: se descartan los bytes que sesgan el alfabeto.
  const limit = 256 - (256 % alphabetSize);
  let out = "";
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte >= limit) continue;
      out += BACKUP_CODE_ALPHABET[byte % alphabetSize];
      if (out.length === length) break;
    }
  }
  return out;
}

/** Genera un codigo legible XXXX-XXXX. */
export function generateBackupCode() {
  const raw = randomChars(BACKUP_CODE_GROUP * BACKUP_CODE_GROUPS);
  return `${raw.slice(0, BACKUP_CODE_GROUP)}-${raw.slice(BACKUP_CODE_GROUP)}`;
}

/** Genera el juego completo de codigos de respaldo (sin hashear). */
export function generateBackupCodes(count = BACKUP_CODE_COUNT) {
  const total = Math.max(1, Math.min(50, Number(count) || BACKUP_CODE_COUNT));
  const seen = new Set();
  const codes = [];
  while (codes.length < total) {
    const code = generateBackupCode();
    const normalized = normalizeBackupCode(code);
    if (normalized.length !== BACKUP_CODE_GROUP * BACKUP_CODE_GROUPS) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    codes.push(code);
  }
  return codes;
}

class D1BackupCodesStore {
  constructor(db) {
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.db.prepare(TOTP_BACKUP_CODES_TABLE_DDL).bind().run();
        await this.db.prepare(TOTP_BACKUP_CODES_USER_INDEX_DDL).bind().run();
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async replaceForUser(userId, codes, now = new Date().toISOString()) {
    await this.ensureSchema();
    await this.db.prepare("DELETE FROM totp_backup_codes WHERE user_id = ? AND used_at IS NULL").bind(userId).run();
    for (const code of codes) {
      await this.db
        .prepare("INSERT INTO totp_backup_codes (id, user_id, code_hash, used_at, created_at) VALUES (?, ?, ?, NULL, ?)")
        .bind(crypto.randomUUID(), userId, hashBackupCode(code), now)
        .run();
    }
    return codes.length;
  }

  async consume(userId, code, now = new Date().toISOString()) {
    const normalized = normalizeBackupCode(code);
    if (normalized.length !== BACKUP_CODE_GROUP * BACKUP_CODE_GROUPS) return false;
    await this.ensureSchema();
    const result = await this.db
      .prepare("UPDATE totp_backup_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL")
      .bind(now, userId, hashBackupCode(normalized))
      .run();
    return Number(result?.meta?.changes ?? 0) > 0;
  }

  async remaining(userId) {
    await this.ensureSchema();
    const row = await this.db
      .prepare("SELECT COUNT(*) AS n FROM totp_backup_codes WHERE user_id = ? AND used_at IS NULL")
      .bind(userId)
      .first();
    return Number(row?.n ?? 0);
  }
}

class SqliteBackupCodesStore {
  constructor(db) {
    this.db = db;
    this.db.exec(TOTP_BACKUP_CODES_TABLE_DDL);
    this.db.exec(TOTP_BACKUP_CODES_USER_INDEX_DDL);
  }

  async replaceForUser(userId, codes, now = new Date().toISOString()) {
    this.db.prepare("DELETE FROM totp_backup_codes WHERE user_id = ? AND used_at IS NULL").run(userId);
    const insert = this.db.prepare(
      "INSERT INTO totp_backup_codes (id, user_id, code_hash, used_at, created_at) VALUES (?, ?, ?, NULL, ?)"
    );
    for (const code of codes) insert.run(crypto.randomUUID(), userId, hashBackupCode(code), now);
    return codes.length;
  }

  async consume(userId, code, now = new Date().toISOString()) {
    const normalized = normalizeBackupCode(code);
    if (normalized.length !== BACKUP_CODE_GROUP * BACKUP_CODE_GROUPS) return false;
    const info = this.db
      .prepare("UPDATE totp_backup_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL")
      .run(now, userId, hashBackupCode(normalized));
    return Number(info?.changes ?? 0) > 0;
  }

  async remaining(userId) {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM totp_backup_codes WHERE user_id = ? AND used_at IS NULL")
      .get(userId);
    return Number(row?.n ?? 0);
  }
}

export async function createTotpBackupCodesStore(env = {}) {
  if (env?.DB) return new D1BackupCodesStore(env.DB);
  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return new SqliteBackupCodesStore(db);
  }
  return null;
}

/**
 * Verificador que consume AuthService.completeMfaLogin(): recibe el username
 * del challenge y el codigo tecleado. Sin store configurado devuelve false
 * (fail-closed: el nodo sin persistencia no acepta codigos de respaldo).
 */
export function createBackupCodeVerifier(env = {}) {
  return {
    async consume(username, code) {
      const store = await createTotpBackupCodesStore(env);
      if (!store) return false;
      return store.consume(username, code);
    },
  };
}
