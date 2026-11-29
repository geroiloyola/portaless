import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { openSqlite } from "@portaless/sqlite-driver";
import { verifyPassword } from "@portaless/auth/password";
import { applySchema } from "../../scripts/setup.mjs";
import {
  onRequestGet as listUsers,
  onRequestPost as createUser,
} from "../../functions/admin/api/users.js";
import {
  onRequestDelete as deleteUser,
  onRequestPatch as patchUser,
} from "../../functions/admin/api/users/[id].js";

function jsonReq(url: string, method: string, body?: unknown) {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function createFakeD1ForUsers() {
  const users = new Map<string, Record<string, unknown>>();
  const sessions = new Map<string, Record<string, unknown>>();

  return {
    sessions,
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async run() {
              if (/INSERT INTO users/i.test(sql)) {
                const [username, password_hash, role, created_at, email] = args;
                users.set(String(username), {
                  username,
                  password_hash,
                  role,
                  created_at,
                  email,
                  provider: "password",
                });
              } else if (/UPDATE users SET role = \? WHERE username = \?/i.test(sql)) {
                const [role, username] = args;
                const prev = users.get(String(username));
                if (prev) users.set(String(username), { ...prev, role });
              } else if (/UPDATE users SET role = \?, password_hash = \? WHERE username = \?/i.test(sql)) {
                const [role, password_hash, username] = args;
                const prev = users.get(String(username));
                if (prev) users.set(String(username), { ...prev, role, password_hash });
              } else if (/DELETE FROM sessions WHERE username = \?/i.test(sql)) {
                const username = String(args[0]);
                for (const [tok, s] of sessions.entries()) {
                  if (s.username === username) sessions.delete(tok);
                }
              } else if (/DELETE FROM users WHERE username = \?/i.test(sql)) {
                users.delete(String(args[0]));
              }
              return { meta: { changes: 1 } };
            },
            async all() {
              if (/SELECT COUNT\(\*\) AS cnt FROM users WHERE role = 'admin'/i.test(sql)) {
                const cnt = Array.from(users.values()).filter((u) => u.role === "admin").length;
                return { results: [{ cnt }] };
              }
              if (/WHERE username = \?/i.test(sql)) {
                const row = users.get(String(args[0]));
                return { results: row ? [row] : [] };
              }
              if (/FROM users/i.test(sql)) {
                return { results: Array.from(users.values()) };
              }
              return { results: [] };
            },
          };
        },
      };
    },
  };
}

describe("admin users & role management", () => {
  it("enforces strict admin-only RBAC (401 anonymous, 403 for viewer/author/editor)", async () => {
    const fakeD1 = createFakeD1ForUsers();
    const env = { DB: fakeD1 };

    // 401 anonymous
    expect((await listUsers({ data: {}, env })).status).toBe(401);
    expect(
      (await createUser({ request: jsonReq("https://example.com/admin/api/users", "POST", {}), data: {}, env })).status
    ).toBe(401);
    expect(
      (await patchUser({ request: jsonReq("https://example.com/admin/api/users/alice", "PATCH", { role: "editor" }), data: {}, env, params: { id: "alice" } })).status
    ).toBe(401);
    expect(
      (await deleteUser({ data: {}, env, params: { id: "alice" } })).status
    ).toBe(401);

    // 403 for viewer, author, editor
    for (const role of ["viewer", "author", "editor"]) {
      const user = { username: `${role}1`, userId: `${role}1`, role };
      expect((await listUsers({ data: { user }, env })).status).toBe(403);
      expect(
        (await createUser({ request: jsonReq("https://example.com/admin/api/users", "POST", {}), data: { user }, env })).status
      ).toBe(403);
      expect(
        (await patchUser({ request: jsonReq("https://example.com/admin/api/users/alice", "PATCH", { role: "editor" }), data: { user }, env, params: { id: "alice" } })).status
      ).toBe(403);
      expect(
        (await deleteUser({ data: { user }, env, params: { id: "alice" } })).status
      ).toBe(403);
    }

    // 501 NOT_CONFIGURED without DB
    const admin = { username: "root", userId: "root", role: "admin" };
    expect((await listUsers({ data: { user: admin }, env: {} })).status).toBe(501);
  });

  it("creates users with normalized ID, scrypt hash, role validation, duplicate 409, and zero hash leak in SQLite", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "portaless-users-"));
    const dbPath = join(tmpDir, "users.db");
    await applySchema(dbPath, { quiet: true });
    const env = { PORTALESS_SQLITE_PATH: dbPath };
    const admin = { username: "admin", userId: "admin", role: "admin" };

    try {
      // Invalid role -> 400
      const badRole = await createUser({
        request: jsonReq("https://example.com/admin/api/users", "POST", {
          username: "ana",
          password: "SuperStrongPassword123!",
          role: "superadmin",
        }),
        data: { user: admin },
        env,
      });
      expect(badRole.status).toBe(400);

      // Weak password (< 12 chars) -> 400
      const weakPw = await createUser({
        request: jsonReq("https://example.com/admin/api/users", "POST", {
          username: "ana",
          password: "short",
          role: "author",
        }),
        data: { user: admin },
        env,
      });
      expect(weakPw.status).toBe(400);

      // Valid creation (normalized lowercase)
      const okRes = await createUser({
        request: jsonReq("https://example.com/admin/api/users", "POST", {
          username: "  Ana@Ejemplo.COM  ",
          password: "CorrectHorseBatteryStaple99!",
          role: "author",
        }),
        data: { user: admin },
        env,
      });
      expect(okRes.status).toBe(201);
      const okText = await okRes.text();
      expect(okText).not.toContain("password_hash");
      expect(okText).not.toContain("scrypt:");
      const okBody = JSON.parse(okText);
      expect(okBody.user.username).toBe("ana@ejemplo.com");
      expect(okBody.user.role).toBe("author");

      // Verify real scrypt hash in SQLite matches packages/auth verifyPassword
      const db = await openSqlite(dbPath);
      const row = db.prepare("SELECT password_hash FROM users WHERE username = ?").get("ana@ejemplo.com") as {
        password_hash: string;
      };
      expect(row.password_hash.startsWith("scrypt:")).toBe(true);
      expect(await verifyPassword("CorrectHorseBatteryStaple99!", row.password_hash)).toBe(true);
      db.close();

      // Duplicate -> 409
      const dupRes = await createUser({
        request: jsonReq("https://example.com/admin/api/users", "POST", {
          username: "ana@ejemplo.com",
          password: "AnotherStrongPassword123!",
          role: "editor",
        }),
        data: { user: admin },
        env,
      });
      expect(dupRes.status).toBe(409);
      expect((await dupRes.json()).error).toBe("user_already_exists");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("updates roles, revokes active sessions, and protects last admin & self-delete (D1 & SQLite)", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "portaless-users-ops-"));
    const dbPath = join(tmpDir, "ops.db");
    await applySchema(dbPath, { quiet: true });
    const env = { PORTALESS_SQLITE_PATH: dbPath };
    const admin = { username: "sole-admin", userId: "sole-admin", role: "admin" };

    try {
      // Seed sole admin + author
      await createUser({
        request: jsonReq("https://example.com/admin/api/users", "POST", {
          username: "sole-admin",
          password: "AdminPassword12345!",
          role: "admin",
        }),
        data: { user: admin },
        env,
      });
      await createUser({
        request: jsonReq("https://example.com/admin/api/users", "POST", {
          username: "writer",
          password: "WriterPassword12345!",
          role: "author",
        }),
        data: { user: admin },
        env,
      });

      // Seed active session for writer
      const db = await openSqlite(dbPath);
      db.prepare(
        "INSERT INTO sessions (token, username, role, created_at, expires_at, mfa_verified) VALUES (?, ?, ?, ?, ?, 0)"
      ).run("tok-writer-1", "writer", "author", new Date().toISOString(), new Date(Date.now() + 60_000).toISOString());
      db.close();

      // Cannot demote last admin -> 409 last_admin_protected
      const demoteLast = await patchUser({
        request: jsonReq("https://example.com/admin/api/users/sole-admin", "PATCH", { role: "editor" }),
        data: { user: admin },
        env,
        params: { id: "sole-admin" },
      });
      expect(demoteLast.status).toBe(409);
      expect((await demoteLast.json()).error).toBe("last_admin_protected");

      // Cannot delete self -> 409 cannot_delete_self
      const deleteSelf = await deleteUser({
        data: { user: admin },
        env,
        params: { id: "sole-admin" },
      });
      expect(deleteSelf.status).toBe(409);
      expect((await deleteSelf.json()).error).toBe("cannot_delete_self");

      // Promote writer -> editor (revokes writer's active sessions)
      const promoteRes = await patchUser({
        request: jsonReq("https://example.com/admin/api/users/writer", "PATCH", { role: "editor" }),
        data: { user: admin },
        env,
        params: { id: "writer" },
      });
      expect(promoteRes.status).toBe(200);
      expect((await promoteRes.json()).user.role).toBe("editor");

      const dbCheck = await openSqlite(dbPath);
      const remainingSessions = dbCheck
        .prepare("SELECT COUNT(*) AS cnt FROM sessions WHERE username = ?")
        .get("writer") as { cnt: number };
      expect(remainingSessions.cnt).toBe(0);
      dbCheck.close();

      // List users -> never exposes password_hash, marks isSelf
      const listRes = await listUsers({ data: { user: admin }, env });
      expect(listRes.status).toBe(200);
      const listText = await listRes.text();
      expect(listText).not.toContain("password_hash");
      const listJson = JSON.parse(listText);
      expect(listJson.users).toHaveLength(2);
      expect(listJson.users.find((u: { username: string }) => u.username === "sole-admin").isSelf).toBe(true);

      // Delete writer -> 200
      const delWriter = await deleteUser({
        data: { user: admin },
        env,
        params: { id: "writer" },
      });
      expect(delWriter.status).toBe(200);
      expect((await delWriter.json()).removed).toBe(true);

      // D1 parity check
      const fakeD1 = createFakeD1ForUsers();
      await createUser({
        request: jsonReq("https://example.com/admin/api/users", "POST", {
          username: "d1-admin",
          password: "D1AdminPassword123!",
          role: "admin",
        }),
        data: { user: { username: "d1-admin", userId: "d1-admin", role: "admin" } },
        env: { DB: fakeD1 },
      });
      const d1Demote = await patchUser({
        request: jsonReq("https://example.com/admin/api/users/d1-admin", "PATCH", { role: "viewer" }),
        data: { user: { username: "d1-admin", userId: "d1-admin", role: "admin" } },
        env: { DB: fakeD1 },
        params: { id: "d1-admin" },
      });
      expect(d1Demote.status).toBe(409);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps strict CSP A-07 and zero innerHTML in src/pages/admin/users.astro", () => {
    const src = readFileSync(resolve(process.cwd(), "src/pages/admin/users.astro"), "utf8");
    expect(src).toContain('id="new-user-form"');
    expect(src).toContain("Solo administradores pueden gestionar usuarios y roles");
    expect(src).not.toMatch(/innerHTML\s*=/);
    expect(src).not.toMatch(/<script[^>]*is:inline/);
    expect(src).not.toMatch(/\son(?:click|input|change|submit|load)=/i);
  });
});
