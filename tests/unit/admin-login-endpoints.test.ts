// functions/admin/login.js y functions/admin/login-mfa.js: los dos pasos
// del login real. Estaban a 0% de cobertura (los tests de seguridad
// cubrian los endpoints de cambio de contrasena, no el login). Se ejercitan
// con AuthService y stores reales en memoria (password scrypt y TOTP RFC
// 6238 de verdad; el codigo TOTP se calcula con el mismo algoritmo que
// totp.ts), no con dobles: el objetivo es cubrir el cableado real del
// endpoint (form parsing, redirects, flags de cookie, handoff del
// challenge MFA entre los dos archivos).

import { describe, it, expect, vi } from "vitest";
import { createHmac } from "node:crypto";
import {
  LOGIN_ATTEMPT_LIMIT_PER_IP,
  LOGIN_LIMIT_PER_IP,
  LOGIN_WINDOW_MS,
  loginAttemptBucket,
  loginRateLimitBuckets,
} from "../../packages/auth/src/login-rate-limit";

vi.mock("@portaless/auth/store-factory", async () => {
  const { InMemoryUsersStore } = await import("../../packages/auth/src/users-store");
  const { InMemorySessionStore } = await import("../../packages/auth/src/session-store");
  const { InMemoryRateLimitStore } = await import("../../packages/auth/src/ephemeral-auth-store");
  const { sharedInMemoryMfaChallengeStore } = await import("../../packages/auth/src/ephemeral-auth-store");
  const users = new InMemoryUsersStore();
  const sessions = new InMemorySessionStore();
  const rateLimits = new InMemoryRateLimitStore();
  return {
    createUsersStore: async () => users,
    createSessionStore: async () => sessions,
    createMfaChallengeStore: async () => sharedInMemoryMfaChallengeStore,
    createRateLimitStore: async () => rateLimits,
    createPasswordResetStore: async () => ({ invalidateAllForUser: async () => {}, create: async () => ({ token: "x" }), consume: async () => null }),
  };
});

import * as login from "../../functions/admin/login";
import * as loginMfa from "../../functions/admin/login-mfa";

/** Codigo TOTP valido ahora (misma RFC 6238 que packages/auth/src/totp.ts). */
function currentTotpCode(secret: string, now = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const normalized = secret.toUpperCase().replace(/=+$/, "");
  let bits = 0;
  let value = 0;
  const key = Buffer.from(
    normalized.split("").flatMap((ch) => {
      value = (value << 5) | alphabet.indexOf(ch);
      bits += 5;
      if (bits >= 8) {
        bits -= 8;
        return [(value >> bits) & 0xff];
      }
      return [];
    })
  );
  const counter = Math.floor(now / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter % 0x100000000, 4);
  const hmac = createHmac("sha1", key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(bin % 10 ** 6).padStart(6, "0");
}

async function seedUsers() {
  const users = await (await import("@portaless/auth/store-factory")).createUsersStore({});
  if (!(await users.findByUsername("admin"))) {
    await users.createUser("admin", "Admin-Pass-1!", "admin");
  }
  if (!(await users.findByUsername("carol"))) {
    await users.createUser("carol", "Carol-Pass-1!", "viewer");
    await users.setTotpSecret("carol", "CAROLSECRETTOTP2A");
  }
}

function formRequest(url: string, fields: Record<string, string>) {
  const body = new URLSearchParams(fields).toString();
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin: new URL(url).origin },
    body,
  });
}

function context(request: Request, next = async () => new Response("static")) {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method) && !request.headers.has("origin")) {
    const headers = new Headers(request.headers);
    headers.set("origin", new URL(request.url).origin);
    request = new Request(request, { headers });
  }
  return {
    request,
    env: { PORTALESS_PUBLIC_URL: new URL(request.url).origin },
    data: {},
    params: {},
    next,
  } as any;
}

// SEC-10a: el challenge MFA viaja en la cookie HttpOnly portaless_mfa_challenge,
// nunca en la query string ni en el body.
function mfaChallengeFromResponse(res: Response): string {
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith("portaless_mfa_challenge="));
  expect(cookie).toBeTruthy();
  return cookie!.slice("portaless_mfa_challenge=".length).split(";")[0];
}

function mfaRequest(url: string, challenge: string | null, body: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (challenge) headers.cookie = `portaless_mfa_challenge=${challenge}`;
  return new Request(url, { method: "POST", headers, body: JSON.stringify(body) });
}

describe("functions/admin/login.js", () => {
  it("GET deja pasar al siguiente (pagina estatica)", async () => {
    await seedUsers();
    const next = vi.fn(async () => new Response("login.html"));
    const res = await login.onRequestGet(context(new Request("http://x.test/admin/login"), next));
    expect(await res!.text()).toBe("login.html");
    expect(next).toHaveBeenCalled();
  });

  it("POST sin credenciales redirige a /admin/login?error=1", async () => {
    await seedUsers();
    const res = await login.onRequestPost(
      context(formRequest("http://x.test/admin/login", { username: "", password: "" }))
    );
    expect(res!.status).toBe(302);
    expect(res!.headers.get("location")).toBe("http://x.test/admin/login?error=1");
  });

  it("rechaza login publicado desde otro origen", async () => {
    const request = formRequest("https://x.test/admin/login", { username: "admin", password: "guess" });
    const headers = new Headers(request.headers);
    headers.set("origin", "https://attacker.example");
    const response = await login.onRequestPost(context(new Request(request, { headers })));
    expect(response!.status).toBe(403);
    expect(response!.headers.get("cache-control")).toBe("no-store");
  });

  it("rechaza cuerpos de login que exceden el límite antes de parsearlos", async () => {
    const request = new Request("http://x.test/admin/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://x.test" },
      body: `username=admin&password=${"x".repeat(17 * 1024)}`,
    });
    const res = await login.onRequestPost(context(request));
    expect(res!.headers.get("location")).toBe("http://x.test/admin/login?error=1");
  });

  it("POST con password incorrecta redirige a /admin/login?error=1", async () => {
    await seedUsers();
    const res = await login.onRequestPost(
      context(formRequest("http://x.test/admin/login", { username: "admin", password: "mala" }))
    );
    expect(res!.status).toBe(302);
    expect(res!.headers.get("location")).toBe("http://x.test/admin/login?error=1");
  });

  it("POST correcto redirige a /admin/ con cookie de sesion (sin Secure en http)", async () => {
    await seedUsers();
    const res = await login.onRequestPost(
      context(formRequest("http://x.test/admin/login", { username: "admin", password: "Admin-Pass-1!" }))
    );
    expect(res!.status).toBe(302);
    expect(res!.headers.get("location")).toBe("http://x.test/admin/");
    const cookie = res!.headers.get("set-cookie")!;
    expect(cookie).toContain("portaless_session=");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).toContain("Max-Age=86400");
    expect(cookie).not.toContain("Secure");
  });

  it("sobre https la cookie lleva Secure", async () => {
    await seedUsers();
    const res = await login.onRequestPost(
      context(formRequest("https://x.test/admin/login", { username: "admin", password: "Admin-Pass-1!" }))
    );
    expect(res!.headers.get("set-cookie")).toContain("Secure");
  });

  it("A-01: el bucket de usuario no bloquea una contraseña correcta tras 10 fallos de terceros", async () => {
    const users = await (await import("@portaless/auth/store-factory")).createUsersStore({});
    await users.createUser("login-bruteforce", "Correct-Password-123!", "admin");
    for (let i = 0; i < 10; i++) {
      const res = await login.onRequestPost(context(formRequest("http://x.test/admin/login", {
        username: "login-bruteforce",
        password: "wrong-password",
      })));
      expect(res!.headers.get("location")).toBe("http://x.test/admin/login?error=1");
    }
    const correct = await login.onRequestPost(context(formRequest("http://x.test/admin/login", {
      username: "login-bruteforce",
      password: "Correct-Password-123!",
    })));
    expect(correct!.status).toBe(302);
    expect(correct!.headers.get("location")).toBe("http://x.test/admin/");
    expect(correct!.headers.get("set-cookie")).toContain("portaless_session=");
  });

  it("A-01/N-03: 429 + Retry-After cuando el bucket de IP supera el límite", async () => {
    const users = await (await import("@portaless/auth/store-factory")).createUsersStore({});
    await users.createUser("rate-ip", "Correct-Password-123!", "admin");
    const store = await (await import("@portaless/auth/store-factory")).createRateLimitStore({});
    const windowStart = Math.floor(Date.now() / LOGIN_WINDOW_MS) * LOGIN_WINDOW_MS;
    const [ipBucket] = loginRateLimitBuckets("unknown", "rate-ip");
    for (let i = 0; i < LOGIN_LIMIT_PER_IP; i++) await store.hit(ipBucket, windowStart);

    const limited = await login.onRequestPost(context(formRequest("http://x.test/admin/login", {
      username: "rate-ip",
      password: "wrong-password",
    })));
    expect(limited!.status).toBe(429);
    expect(limited!.headers.get("content-type")).toContain("application/json");
    expect(Number(limited!.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await limited!.json()).toMatchObject({ success: false, error: "rate_limited" });

    // La credencial válida sigue entrando: el bucket de usuario no bloquea.
    const correct = await login.onRequestPost(context(formRequest("http://x.test/admin/login", {
      username: "rate-ip",
      password: "Correct-Password-123!",
    })));
    expect(correct!.status).toBe(302);
    expect(correct!.headers.get("location")).toBe("http://x.test/admin/");
  });

  it("A-01: 24 requests ya bloqueados responden 429 sin ejecutar scrypt ni bloquear el event loop", async () => {
    const users = await (await import("@portaless/auth/store-factory")).createUsersStore({});
    await users.createUser("attempt-budget", "Correct-Password-123!", "admin");
    const store = await (await import("@portaless/auth/store-factory")).createRateLimitStore({});
    const windowStart = Math.floor(Date.now() / LOGIN_WINDOW_MS) * LOGIN_WINDOW_MS;
    const bucket = loginAttemptBucket("unknown");
    for (let i = 0; i < LOGIN_ATTEMPT_LIMIT_PER_IP; i++) await store.hit(bucket, windowStart);
    const { AuthService } = await import("../../packages/auth/src/auth-service");
    const loginSpy = vi.spyOn(AuthService.prototype, "login");

    try {
      const healthTick = new Promise((resolve) => setTimeout(resolve, 0));
      const limited = await Promise.all(
        Array.from({ length: 24 }, () => login.onRequestPost(context(formRequest("http://x.test/admin/login", {
          username: "attempt-budget",
          password: "wrong-password",
        }))))
      );
      await healthTick;
      for (const response of limited) {
        expect(response!.status).toBe(429);
        expect(response!.headers.get("retry-after")).toBeTruthy();
        expect(await response!.json()).toMatchObject({ success: false, error: "rate_limited" });
      }
      expect(loginSpy).not.toHaveBeenCalled();
    } finally {
      loginSpy.mockRestore();
      await store.clear(bucket, windowStart);
    }
  });

  it("A-01: al agotar el presupuesto de IP, la contraseña correcta también recibe 429 (deliberado)", async () => {
    const users = await (await import("@portaless/auth/store-factory")).createUsersStore({});
    await users.createUser("attempt-correct", "Correct-Password-123!", "admin");
    const store = await (await import("@portaless/auth/store-factory")).createRateLimitStore({});
    const windowStart = Math.floor(Date.now() / LOGIN_WINDOW_MS) * LOGIN_WINDOW_MS;
    const bucket = loginAttemptBucket("unknown");
    for (let i = 0; i < LOGIN_ATTEMPT_LIMIT_PER_IP; i++) await store.hit(bucket, windowStart);

    try {
      const correct = await login.onRequestPost(context(formRequest("http://x.test/admin/login", {
        username: "attempt-correct",
        password: "Correct-Password-123!",
      })));
      expect(correct!.status).toBe(429);
      expect(Number(correct!.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await correct!.json()).toMatchObject({ success: false, error: "rate_limited" });
      expect(correct!.headers.get("set-cookie")).toBeNull();
    } finally {
      await store.clear(bucket, windowStart);
    }
  });

  it("responde 503 server_busy cuando la cola de scrypt está llena", async () => {
    await seedUsers();
    const { __resetLoginConcurrencyForTests, runWithLoginConcurrency } = await import(
      "../../functions/_shared/login-concurrency.js"
    );
    __resetLoginConcurrencyForTests();
    const env = {
      PORTALESS_PUBLIC_URL: "http://x.test",
      PORTALESS_LOGIN_CONCURRENCY: "1",
      PORTALESS_LOGIN_QUEUE_MAX: "0",
    };
    let release;
    const first = runWithLoginConcurrency(env, () => new Promise((resolve) => { release = resolve; }));
    try {
      const ctx = context(formRequest("http://x.test/admin/login", {
        username: "admin",
        password: "Admin-Pass-1!",
      }));
      ctx.env = env;
      const busy = await login.onRequestPost(ctx);
      expect(busy!.status).toBe(503);
      expect(busy!.headers.get("retry-after")).toBe("2");
      expect(await busy!.json()).toEqual({ success: false, error: "server_busy" });
    } finally {
      release("done");
      await first;
      __resetLoginConcurrencyForTests();
    }
  });

  it("usuario con 2FA: redirige a /admin/login-mfa limpio y emite el challenge en cookie HttpOnly (SEC-10a)", async () => {
    await seedUsers();
    const res = await login.onRequestPost(
      context(formRequest("http://x.test/admin/login", { username: "carol", password: "Carol-Pass-1!" }))
    );
    expect(res!.status).toBe(302);
    const location = res!.headers.get("location")!;
    // SEC-10a: el Location no lleva ?challenge=...
    expect(location).toBe("http://x.test/admin/login-mfa");
    const challengeCookie = res!.headers.getSetCookie().find((c) => c.startsWith("portaless_mfa_challenge="))!;
    expect(challengeCookie).toBeTruthy();
    expect(challengeCookie).toContain("HttpOnly");
    expect(challengeCookie).toContain("SameSite=Strict");
    expect(challengeCookie).toContain("Max-Age=300");
    expect(challengeCookie).toContain("Path=/admin/login-mfa");
    expect(challengeCookie).not.toContain("Secure"); // http local de pruebas
    expect(mfaChallengeFromResponse(res!)).toBeTruthy();
  });

  it("usuario con 2FA sobre https: la cookie del challenge lleva Secure", async () => {
    await seedUsers();
    const res = await login.onRequestPost(
      context(formRequest("https://x.test/admin/login", { username: "carol", password: "Carol-Pass-1!" }))
    );
    expect(res!.status).toBe(302);
    expect(res!.headers.get("location")).toBe("https://x.test/admin/login-mfa");
    const challengeCookie = res!.headers.getSetCookie().find((c) => c.startsWith("portaless_mfa_challenge="))!;
    expect(challengeCookie).toContain("Secure");
  });
});

describe("functions/admin/login-mfa.js", () => {
  it("rechaza completar MFA desde un origen distinto", async () => {
    const request = new Request("https://x.test/admin/login-mfa", {
      method: "POST",
      headers: { origin: "https://attacker.example", "content-type": "application/json" },
      body: JSON.stringify({ code: "000000" }),
    });
    const response = await loginMfa.onRequestPost(context(request));
    expect(response!.status).toBe(403);
    expect(response!.headers.get("cache-control")).toBe("no-store");
  });

  async function challengeForCarol(): Promise<string> {
    await seedUsers();
    const res = await login.onRequestPost(
      context(formRequest("http://x.test/admin/login", { username: "carol", password: "Carol-Pass-1!" }))
    );
    // SEC-10a: el challenge sale de la cookie set-cookie, no del Location.
    return mfaChallengeFromResponse(res!);
  }

  it("body que no es JSON valido responde 400", async () => {
    const request = new Request("http://x.test/admin/login-mfa", { method: "POST", body: "no-es-json" });
    const res = await loginMfa.onRequestPost(context(request));
    expect(res!.status).toBe(400);
    expect((await res!.json()).error).toContain("inválido");
  });

  it("sin cookie de challenge o sin code responde 400", async () => {
    // Sin cookie portaless_mfa_challenge
    const noCookie = await loginMfa.onRequestPost(
      context(mfaRequest("http://x.test/admin/login-mfa", null, { code: "123456" }))
    );
    expect(noCookie!.status).toBe(400);
    expect((await noCookie!.json()).error).toContain("Faltan");

    // Con cookie pero sin code
    const noCode = await loginMfa.onRequestPost(
      context(mfaRequest("http://x.test/admin/login-mfa", "synthetic", { code: "" }))
    );
    expect(noCode!.status).toBe(400);
    expect((await noCode!.json()).error).toContain("Faltan");
  });

  it("codigo incorrecto responde 401 y conserva la cookie (el challenge sigue vigente)", async () => {
    const challenge = await challengeForCarol();
    const res = await loginMfa.onRequestPost(
      context(mfaRequest("http://x.test/admin/login-mfa", challenge, { code: "000000" }))
    );
    expect(res!.status).toBe(401);
    expect((await res!.json()).success).toBe(false);
    // El challenge sigue en el store: no se limpia la cookie para permitir reintento.
    expect(res!.headers.getSetCookie().some((c) => c.startsWith("portaless_mfa_challenge="))).toBe(false);
  });

  it("codigo correcto: 200, cookie de sesion y cookie de challenge limpia (SEC-10a)", async () => {
    const challenge = await challengeForCarol();
    const code = currentTotpCode("CAROLSECRETTOTP2A");
    const res = await loginMfa.onRequestPost(
      context(mfaRequest("http://x.test/admin/login-mfa", challenge, { code }))
    );
    expect(res!.status).toBe(200);
    expect(await res!.json()).toEqual({ success: true });
    const cookies = res!.headers.getSetCookie();
    const session = cookies.find((c) => c.startsWith("portaless_session="))!;
    expect(session).toContain("SameSite=Strict");
    expect(session).not.toContain("Secure");
    // El challenge se consume: se emite la cookie de limpieza (Max-Age=0).
    const cleared = cookies.find((c) => c.startsWith("portaless_mfa_challenge="))!;
    expect(cleared).toContain("Max-Age=0");
    expect(cleared).toContain("Path=/admin/login-mfa");
    expect(cleared).toContain("HttpOnly");

    // Un solo uso: reintentar con el mismo challenge ya consumido falla y limpia la cookie
    // (request nuevo: el body del anterior ya fue leido).
    const replay = await loginMfa.onRequestPost(
      context(mfaRequest("http://x.test/admin/login-mfa", challenge, { code }))
    );
    expect(replay!.status).toBe(401);
    expect(replay!.headers.getSetCookie().some((c) => c.startsWith("portaless_mfa_challenge=") && c.includes("Max-Age=0"))).toBe(true);
  });

  it("sobre https la cookie del segundo paso lleva Secure", async () => {
    await seedUsers();
    const loginRes = await login.onRequestPost(
      context(formRequest("https://x.test/admin/login", { username: "carol", password: "Carol-Pass-1!" }))
    );
    const challenge = mfaChallengeFromResponse(loginRes!);
    const res = await loginMfa.onRequestPost(
      context(mfaRequest("https://x.test/admin/login-mfa", challenge, { code: currentTotpCode("CAROLSECRETTOTP2A") }))
    );
    expect(res!.status).toBe(200);
    expect(res!.headers.getSetCookie().find((c) => c.startsWith("portaless_session="))!).toContain("Secure");
  });
});
