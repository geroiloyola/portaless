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
//
// v0.13.0 — hash ligado al usuario: el codigo tiene ~39.6 bits, asi que un
// SHA-256 sin contexto permitia (a) atacar la tabla con un diccionario de
// codigos y (b) que el MISMO codigo emitido a dos usuarios produjese el MISMO
// hash. Ahora el mensaje lleva separacion de dominio y el `userId`:
//   HMAC-SHA256(PORTALESS_BACKUP_CODE_SECRET, "portaless:2fa-backup:v2:<user>:<code>")
// y, si el nodo no tiene secreto de servidor configurado, el fallback
// determinista SHA-256 de ese mismo mensaje (recomendacion: configurar
// PORTALESS_BACKUP_CODE_SECRET para que el hash no sea offline-verificable).
// Los codigos v1 (sin user/dominio) quedan invalidados: el endpoint emite 10
// nuevos al regenerar.

import { createHash, createHmac, randomBytes } from "node:crypto";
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

/** Etiqueta de dominio del hash de codigos de respaldo (v2). */
export const BACKUP_CODE_HASH_DOMAIN = "portaless:2fa-backup:v2";

function backupCodeSecret(env = {}) {
  const raw = env?.PORTALESS_BACKUP_CODE_SECRET;
  return typeof raw === "string" ? raw.trim() : "";
}

/**
 * Hash del codigo de respaldo ligado al usuario. Con secreto de servidor usa
 * HMAC-SHA256; sin el, SHA-256 del mismo mensaje con dominio (determinista).
 */
export function hashBackupCode(code, userId = "", env = {}) {
  const message = `${BACKUP_CODE_HASH_DOMAIN}:${userId ?? ""}:${normalizeBackupCode(code)}`;
  const secret = backupCodeSecret(env);
  if (secret) return createHmac("sha256", secret).update(message).digest("hex");
  return createHash("sha256").update(message).digest("hex");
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
  constructor(db, { secret = "" } = {}) {
    this.db = db;
    this.env = { PORTALESS_BACKUP_CODE_SECRET: secret };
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
        .bind(crypto.randomUUID(), userId, hashBackupCode(code, userId, this.env), now)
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
      .bind(now, userId, hashBackupCode(normalized, userId, this.env))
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
  constructor(db, { secret = "" } = {}) {
    this.db = db;
    this.env = { PORTALESS_BACKUP_CODE_SECRET: secret };
    this.db.exec(TOTP_BACKUP_CODES_TABLE_DDL);
    this.db.exec(TOTP_BACKUP_CODES_USER_INDEX_DDL);
  }

  async replaceForUser(userId, codes, now = new Date().toISOString()) {
    this.db.prepare("DELETE FROM totp_backup_codes WHERE user_id = ? AND used_at IS NULL").run(userId);
    const insert = this.db.prepare(
      "INSERT INTO totp_backup_codes (id, user_id, code_hash, used_at, created_at) VALUES (?, ?, ?, NULL, ?)"
    );
    for (const code of codes) {
      insert.run(crypto.randomUUID(), userId, hashBackupCode(code, userId, this.env), now);
    }
    return codes.length;
  }

  async consume(userId, code, now = new Date().toISOString()) {
    const normalized = normalizeBackupCode(code);
    if (normalized.length !== BACKUP_CODE_GROUP * BACKUP_CODE_GROUPS) return false;
    const info = this.db
      .prepare("UPDATE totp_backup_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL")
      .run(now, userId, hashBackupCode(normalized, userId, this.env));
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
  const options = { secret: backupCodeSecret(env) };
  if (env?.DB) return new D1BackupCodesStore(env.DB, options);
  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return new SqliteBackupCodesStore(db, options);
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
