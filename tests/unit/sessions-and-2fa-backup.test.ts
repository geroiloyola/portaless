// v0.11.0 — sesiones activas (listado/revocacion) y codigos de respaldo 2FA.
//
// Cubre: listado sin fuga de tokens, revocacion individual y de "todas las
// demas", generacion de 10 codigos, consumo atomico de un solo uso (el segundo
// intento falla) e invalidacion de los no usados al regenerar.

import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlite } from "../../packages/sqlite-driver/src/open";
import { AuthService } from "@portaless/auth/service";
import { SqliteSessionStore } from "../../packages/auth/src/stores/sqlite-session-store";
import { SqliteUsersStore } from "../../packages/auth/src/stores/sqlite-users-store";
import {
  BACKUP_CODE_ALPHABET,
  BACKUP_CODE_COUNT,
  BACKUP_CODE_HASH_DOMAIN,
  createBackupCodeVerifier,
  createTotpBackupCodesStore,
  generateBackupCode,
  generateBackupCodes,
  hashBackupCode,
  normalizeBackupCode,
} from "../../functions/_shared/totp-backup-codes.js";
import { sanitizeUserAgent } from "../../functions/admin/api/sessions.js";

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

function tempDbPath() {
  const dir = mkdtempSync(join(tmpdir(), "portaless-sessions-"));
  cleanup.push(dir);
  return join(dir, "portaless.db");
}

async function sessionStore() {
  const path = tempDbPath();
  const db = await openSqlite(path);
  return { store: new SqliteSessionStore(db), db, path };
}

describe("sesiones activas: listado sin fuga", () => {
  it("lista solo las sesiones vivas del usuario, sin token ni hash", async () => {
    const { store, db } = await sessionStore();
    try {
      const a = await store.create("ana", "admin", { userAgent: "Mozilla/5.0 (Macintosh)" });
      const b = await store.create("ana", "admin", { userAgent: "Firefox/120" });
      await store.create("beto", "editor", { userAgent: "Otro usuario" });

      const sessions = await store.listForUser("ana", a.token);
      expect(sessions).toHaveLength(2);
      expect(sessions.filter((session) => session.current)).toHaveLength(1);

      const serialized = JSON.stringify(sessions);
      for (const secretMaterial of [a.token, b.token]) {
        expect(serialized).not.toContain(secretMaterial);
      }
      // Tampoco el hash almacenado del token.
      const { createHash } = await import("node:crypto");
      const storedHash = createHash("sha256").update(a.token).digest("hex");
      expect(serialized).not.toContain(storedHash);

      for (const session of sessions) {
        expect(Object.keys(session).sort()).toEqual(
          ["createdAt", "current", "expiresAt", "id", "lastSeenAt", "userAgent"].sort()
        );
        expect(session.id).toMatch(/^[0-9a-f-]{36}$/);
      }
      expect(sessions.map((session) => session.userAgent).sort()).toEqual(["Firefox/120", "Mozilla/5.0 (Macintosh)"]);
    } finally {
      db.close();
    }
  });

  it("una sesion vencida no aparece en el listado", async () => {
    const { store, db } = await sessionStore();
    try {
      const live = await store.create("ana", "admin");
      db.prepare("UPDATE sessions SET expires_at = ? WHERE token = ?").run(
        new Date(Date.now() - 1000).toISOString(),
        (await import("node:crypto")).createHash("sha256").update(live.token).digest("hex")
      );
      expect(await store.listForUser("ana", live.token)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("el user agent se sanea (sin caracteres de control y acotado)", () => {
    expect(sanitizeUserAgent("Mozilla/5.0\u0000 (X11;\n Linux)")).toBe("Mozilla/5.0 (X11; Linux)");
    expect(sanitizeUserAgent("   ")).toBeNull();
    expect(sanitizeUserAgent(null)).toBeNull();
    expect(sanitizeUserAgent("a".repeat(500))).toHaveLength(180);
  });
});

describe("sesiones activas: revocacion", () => {
  it("revoca una sesion concreta y su siguiente validacion falla", async () => {
    const { store, db } = await sessionStore();
    try {
      const keep = await store.create("ana", "admin");
      const target = await store.create("ana", "admin");

      const sessions = await store.listForUser("ana", keep.token);
      const targetId = sessions.find((session) => !session.current)!.id;

      expect(await store.revokeById(targetId, "ana")).toBe(true);
      expect(await store.get(target.token)).toBeNull();
      expect(await store.get(keep.token)).not.toBeNull();
      // revocar dos veces no es un exito silencioso
      expect(await store.revokeById(targetId, "ana")).toBe(false);
    } finally {
      db.close();
    }
  });

  it("no se puede revocar una sesion de otro usuario", async () => {
    const { store, db } = await sessionStore();
    try {
      const ana = await store.create("ana", "admin");
      await store.create("beto", "editor");
      const betoSessions = await store.listForUser("beto", null);
      expect(await store.revokeById(betoSessions[0].id, "ana")).toBe(false);
      expect(await store.get(ana.token)).not.toBeNull();
      expect(await store.listForUser("beto", null)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("scope 'others' revoca todas las demas y conserva la actual", async () => {
    const { store, db } = await sessionStore();
    try {
      const current = await store.create("ana", "admin");
      const other1 = await store.create("ana", "admin");
      const other2 = await store.create("ana", "admin");

      const sessions = await store.listForUser("ana", current.token);
      const currentId = sessions.find((session) => session.current)!.id;

      expect(await store.revokeOthers("ana", currentId)).toBe(2);
      expect(await store.get(current.token)).not.toBeNull();
      expect(await store.get(other1.token)).toBeNull();
      expect(await store.get(other2.token)).toBeNull();
      expect(await store.listForUser("ana", current.token)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("touch registra last_seen_at y user_agent sin tocar sesiones revocadas", async () => {
    const { store, db } = await sessionStore();
    try {
      const session = await store.create("ana", "admin");
      const later = new Date(Date.now() + 120_000).toISOString();
      await store.touch(session.token, { userAgent: "Safari/17", at: later });

      const [updated] = await store.listForUser("ana", null);
      expect(updated.userAgent).toBe("Safari/17");
      expect(updated.lastSeenAt).toBe(later);

      const sessions = await store.listForUser("ana", null);
      await store.revokeById(sessions[0].id, "ana");
      await store.touch(session.token, { userAgent: "Otro", at: new Date(Date.now() + 240_000).toISOString() });
      expect(await store.listForUser("ana", null)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("codigos de respaldo 2FA", () => {
  it("genera 10 codigos XXXX-XXXX de alta entropia sin caracteres ambiguos", () => {
    const codes = generateBackupCodes();
    expect(codes).toHaveLength(BACKUP_CODE_COUNT);
    expect(new Set(codes).size).toBe(BACKUP_CODE_COUNT);
    for (const code of codes) {
      expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      for (const char of normalizeBackupCode(code)) {
        expect(BACKUP_CODE_ALPHABET).toContain(char);
      }
      for (const ambiguous of ["0", "O", "1", "I", "L"]) {
        expect(normalizeBackupCode(code)).not.toContain(ambiguous);
      }
    }
    expect(generateBackupCode()).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  });

  it("normaliza mayusculas y guiones, y el hash es SHA-256 hexadecimal", () => {
    expect(normalizeBackupCode("abcd-efgh")).toBe("ABCDEFGH");
    expect(normalizeBackupCode("ABCD EFGH")).toBe("ABCDEFGH");
    expect(normalizeBackupCode("abcd_efgh")).toBe("ABCDEFGH");
    expect(hashBackupCode("abcd-efgh", "ana")).toBe(hashBackupCode("ABCDEFGH", "ana"));
    expect(hashBackupCode("ABCD-EFGH", "ana")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("v0.13.0: el hash lleva dominio y userId, asi que el mismo codigo no colisiona entre usuarios", () => {
    const code = "ABCD-EFGH";
    const ana = hashBackupCode(code, "ana");
    const beto = hashBackupCode(code, "beto");
    expect(ana).not.toBe(beto);
    // y no es el SHA-256 desnudo del codigo (el vector del ataque por diccionario)
    expect(ana).not.toBe(
      createHash("sha256").update(normalizeBackupCode(code)).digest("hex")
    );
    expect(hashBackupCode(code, "ana", { PORTALESS_BACKUP_CODE_SECRET: "s3creto-de-nodo" })).not.toBe(ana);
    expect(BACKUP_CODE_HASH_DOMAIN).toBe("portaless:2fa-backup:v2");
  });

  it("v0.13.0: el store liga el hash al usuario (mismo codigo, dos usuarios, filas distintas)", async () => {
    const path = tempDbPath();
    const store = await createTotpBackupCodesStore({ PORTALESS_SQLITE_PATH: path });
    await store.replaceForUser("ana", ["ABCD-EFGH"]);
    await store.replaceForUser("beto", ["ABCD-EFGH"]);
    const db = await openSqlite(path);
    try {
      const rows = db.prepare("SELECT user_id, code_hash FROM totp_backup_codes ORDER BY user_id").all() as Array<{
        user_id: string;
        code_hash: string;
      }>;
      expect(rows).toHaveLength(2);
      expect(rows[0].code_hash).not.toBe(rows[1].code_hash);
      expect(rows.map((row) => row.code_hash)).toEqual([
        hashBackupCode("ABCD-EFGH", "ana"),
        hashBackupCode("ABCD-EFGH", "beto"),
      ]);
    } finally {
      db.close();
    }
    // El consumo sigue siendo atomico y por usuario.
    expect(await store.consume("ana", "ABCD-EFGH")).toBe(true);
    expect(await store.consume("ana", "ABCD-EFGH")).toBe(false);
    expect(await store.consume("beto", "ABCD-EFGH")).toBe(true);
    expect(await store.consume("beto", "ABCD-EFGH")).toBe(false);
  });

  it("v0.13.0: con secreto de servidor el hash es HMAC-SHA256 del mensaje con dominio", async () => {
    const path = tempDbPath();
    const env = { PORTALESS_SQLITE_PATH: path, PORTALESS_BACKUP_CODE_SECRET: "s3creto-de-nodo" };
    const store = await createTotpBackupCodesStore(env);
    await store.replaceForUser("ana", ["ABCD-EFGH"]);
    const db = await openSqlite(path);
    try {
      const row = db.prepare("SELECT code_hash FROM totp_backup_codes WHERE user_id = 'ana'").get() as {
        code_hash: string;
      };
      expect(row.code_hash).toBe(hashBackupCode("ABCD-EFGH", "ana", env));
      expect(row.code_hash).not.toBe(hashBackupCode("ABCD-EFGH", "ana"));
    } finally {
      db.close();
    }
    expect(await store.consume("ana", "ABCD-EFGH")).toBe(true);
  });

  it("en la base solo queda el hash, nunca el codigo en claro", async () => {
    const path = tempDbPath();
    const store = await createTotpBackupCodesStore({ PORTALESS_SQLITE_PATH: path });
    const codes = generateBackupCodes();
    await store.replaceForUser("ana", codes);

    const db = await openSqlite(path);
    try {
      const rows = db.prepare("SELECT code_hash, used_at FROM totp_backup_codes").all() as Array<{
        code_hash: string;
        used_at: string | null;
      }>;
      expect(rows).toHaveLength(BACKUP_CODE_COUNT);
      const serialized = JSON.stringify(rows);
      for (const code of codes) {
        expect(serialized).not.toContain(code);
        expect(serialized).not.toContain(normalizeBackupCode(code));
      }
      expect(rows.every((row) => /^[0-9a-f]{64}$/.test(row.code_hash))).toBe(true);
      expect(rows.every((row) => row.used_at === null)).toBe(true);
    } finally {
      db.close();
    }
  });

  it("el consumo es atomico de un solo uso: el segundo intento falla", async () => {
    const store = await createTotpBackupCodesStore({ PORTALESS_SQLITE_PATH: tempDbPath() });
    const codes = generateBackupCodes();
    await store.replaceForUser("ana", codes);

    expect(await store.remaining("ana")).toBe(BACKUP_CODE_COUNT);
    expect(await store.consume("ana", codes[0])).toBe(true);
    expect(await store.consume("ana", codes[0])).toBe(false);
    expect(await store.consume("ana", "ZZZZ-ZZZZ")).toBe(false);
    expect(await store.remaining("ana")).toBe(BACKUP_CODE_COUNT - 1);
    // otro usuario no puede usar el codigo de ana
    expect(await store.consume("beto", codes[1])).toBe(false);
    expect(await store.remaining("ana")).toBe(BACKUP_CODE_COUNT - 1);
  });

  it("regenerar invalida todos los codigos previos no usados", async () => {
    const store = await createTotpBackupCodesStore({ PORTALESS_SQLITE_PATH: tempDbPath() });
    const first = generateBackupCodes();
    await store.replaceForUser("ana", first);
    await store.consume("ana", first[0]);

    const second = generateBackupCodes();
    await store.replaceForUser("ana", second);

    expect(await store.remaining("ana")).toBe(BACKUP_CODE_COUNT);
    for (const code of first.slice(1)) {
      expect(await store.consume("ana", code)).toBe(false);
    }
    expect(await store.consume("ana", second[0])).toBe(true);
  });

  it("el verificador del login es fail-closed sin persistencia", async () => {
    const verifier = createBackupCodeVerifier({});
    expect(await verifier.consume("ana", "ABCD-EFGH")).toBe(false);
  });
});

describe("login 2FA con codigo de respaldo (integracion)", () => {
  async function makeAuth() {
    const path = tempDbPath();
    const db = await openSqlite(path);
    const users = new SqliteUsersStore(db);
    const sessions = new SqliteSessionStore(db);
    const service = new AuthService(users, sessions);
    return { db, users, sessions, service, path };
  }

  it("acepta un codigo de respaldo valido y lo marca como usado", async () => {
    const { db, users, service, path } = await makeAuth();
    try {
      await users.createUser("ana", "clave-super-secreta", "admin");
      // Activa 2FA escribiendo el secreto directo: asi la prueba del codigo de
      // respaldo no depende del reloj ni de un codigo TOTP valido en el momento.
      const enrollment = await service.beginTotpEnrollment("ana");
      await users.setTotpSecret("ana", enrollment.secret);

      const store = await createTotpBackupCodesStore({ PORTALESS_SQLITE_PATH: path });
      const codes = generateBackupCodes();
      await store.replaceForUser("ana", codes);

      const login = await service.login("ana", "clave-super-secreta");
      expect(login).toMatchObject({ success: false, mfaRequired: true });

      const verifier = createBackupCodeVerifier({ PORTALESS_SQLITE_PATH: path });
      const ok = await service.completeMfaLogin(login.mfaChallengeToken!, codes[0], {
        userAgent: "Mozilla/5.0 (Test)",
        backupCodes: verifier,
      });
      expect(ok.success).toBe(true);
      expect(ok.session?.mfaVerified).toBe(true);
      expect(ok.session?.userAgent).toBe("Mozilla/5.0 (Test)");

      // el codigo ya se uso: un segundo intento con el mismo codigo falla
      const replay = await service.login("ana", "clave-super-secreta");
      const second = await service.completeMfaLogin(replay.mfaChallengeToken!, codes[0], {
        backupCodes: verifier,
      });
      expect(second.success).toBe(false);
      expect(await store.remaining("ana")).toBe(BACKUP_CODE_COUNT - 1);
    } finally {
      db.close();
    }
  });

  it("sin verificador inyectado el flujo TOTP sigue igual (retrocompatible)", async () => {
    const { db, users, service } = await makeAuth();
    try {
      await users.createUser("beto", "clave-super-secreta", "editor");
      const enrollment = await service.beginTotpEnrollment("beto");
      await users.setTotpSecret("beto", enrollment.secret);

      const login = await service.login("beto", "clave-super-secreta");
      const result = await service.completeMfaLogin(login.mfaChallengeToken!, "123456");
      expect(result.success).toBe(false);
      expect(result.error).toContain("incorrecto");
    } finally {
      db.close();
    }
  });
});
