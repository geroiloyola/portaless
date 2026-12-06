// v0.8.0 E2 (ADR #96): pre-auth egress budget for heavy public data routes.
// Covers the three required behaviors plus honesty guards:
//   1. normal threshold -> allows and charges,
//   2. budget exceeded -> blocks fail-closed (429 + Retry-After in enforce),
//   3. authenticated users -> exempt from the pre-auth quota,
// plus byte accounting, shadow-mode telemetry without PII, and fail-closed
// 503 on invalid configuration.

import { describe, it, expect } from "vitest";
import {
  createPublicEgressBudgetGuard,
  chargePublicEgressBytes,
  checkPublicEgressBudget,
  isHeavyPublicDataRoute,
  resolvePublicEgressMode,
  resolvePublicEgressLimits,
} from "../../functions/_shared/preauth-public-budget.js";

function requestFor(pathname: string, ip?: string) {
  const headers: Record<string, string> = {};
  if (ip) headers["cf-connecting-ip"] = ip;
  return new Request(`https://node.example${pathname}`, { headers });
}

const CLOUDFLARE_ENV = { PORTALESS_TRUSTED_PROXY: "cloudflare" };

function enforceEnv(overrides: Record<string, string> = {}) {
  return {
    PORTALESS_TRUSTED_PROXY: "cloudflare",
    PORTALESS_PUBLIC_EGRESS_MODE: "enforce",
    ...overrides,
  };
}

describe("public egress budget: configuration", () => {
  it("defaults to shadow and accepts the three valid modes; unknown values fail closed", () => {
    expect(resolvePublicEgressMode({})).toBe("shadow");
    expect(resolvePublicEgressMode({ PORTALESS_PUBLIC_EGRESS_MODE: "off" })).toBe("off");
    expect(resolvePublicEgressMode({ PORTALESS_PUBLIC_EGRESS_MODE: "ENFORCE" })).toBe("enforce");
    expect(() => resolvePublicEgressMode({ PORTALESS_PUBLIC_EGRESS_MODE: "yield" })).toThrow(
      /PORTALESS_PUBLIC_EGRESS_MODE invalido/
    );
  });

  it("limits are configurable via env with safe defaults", () => {
    const limits = resolvePublicEgressLimits({
      PORTALESS_PUBLIC_EGRESS_RESPONSES_PER_IP: "5",
      PORTALESS_PUBLIC_EGRESS_RESPONSES_GLOBAL: "10",
      PORTALESS_PUBLIC_EGRESS_BYTES_PER_IP: "1024",
      PORTALESS_PUBLIC_EGRESS_BYTES_GLOBAL: "4096",
      PORTALESS_PUBLIC_EGRESS_WINDOW_MS: "30000",
    });
    expect(limits).toEqual({
      responsesPerIp: 5,
      responsesGlobal: 10,
      bytesPerIp: 1024,
      bytesGlobal: 4096,
      windowMs: 30000,
    });
  });

  it("only heavy public data routes are in scope", () => {
    expect(isHeavyPublicDataRoute("/explore.json")).toBe(true);
    expect(isHeavyPublicDataRoute("/publications.json")).toBe(true);
    expect(isHeavyPublicDataRoute("/rss.xml")).toBe(true);
    expect(isHeavyPublicDataRoute("/")).toBe(false);
    expect(isHeavyPublicDataRoute("/blog/mi-post/")).toBe(false);
    expect(isHeavyPublicDataRoute("/admin/")).toBe(false);
    expect(isHeavyPublicDataRoute("/api/votes")).toBe(false);
  });
});

describe("public egress budget: threshold behavior", () => {
  it("allows under the threshold and charges the window (responses and bytes)", async () => {
    const guard = createPublicEgressBudgetGuard();
    const env = {
      ...enforceEnv(),
      __PORTALESS_PUBLIC_EGRESS_GUARD: guard,
      PORTALESS_PUBLIC_EGRESS_RESPONSES_PER_IP: "3",
    };
    const now = 1_000_000;
    const results = [];
    for (let i = 0; i < 3; i++) {
      results.push(
        await checkPublicEgressBudget({
          request: requestFor("/explore.json", "203.0.113.77"),
          env,
          pathname: "/explore.json",
          now,
        })
      );
    }
    expect(results.map((r: any) => r.allowed)).toEqual([true, true, true]);
    expect(results.every((r: any) => r.charged)).toBe(true);
  });

  it("blocks fail-closed with 429 + Retry-After when the per-IP budget is exceeded (enforce)", async () => {
    const guard = createPublicEgressBudgetGuard();
    const env = {
      ...enforceEnv({ PORTALESS_PUBLIC_EGRESS_RESPONSES_PER_IP: "2" }),
      __PORTALESS_PUBLIC_EGRESS_GUARD: guard,
    };
    const now = 1_000_000;
    const opts = (ip: string) => ({
      request: requestFor("/explore.json", ip),
      env,
      pathname: "/explore.json",
      now,
    });
    expect((await checkPublicEgressBudget(opts("203.0.113.77"))).allowed).toBe(true);
    expect((await checkPublicEgressBudget(opts("203.0.113.77"))).allowed).toBe(true);
    const blocked = await checkPublicEgressBudget(opts("203.0.113.77"));
    expect(blocked.allowed).toBe(false);
    expect(blocked.response).toBeTruthy();
    expect(blocked.response!.status).toBe(429);
    expect(Number(blocked.response!.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    const body = await blocked.response!.json();
    expect(body.error).toBe("public_egress_budget_exceeded");
    expect(body.scope).toBe("ip_responses");
    // a different IP is not affected by the exhausted bucket
    expect((await checkPublicEgressBudget(opts("198.51.100.9"))).allowed).toBe(true);
  });

  it("blocks on the byte budget with a distinct scope", async () => {
    const guard = createPublicEgressBudgetGuard();
    const env = {
      ...enforceEnv({
        PORTALESS_PUBLIC_EGRESS_RESPONSES_PER_IP: "100",
        PORTALESS_PUBLIC_EGRESS_BYTES_PER_IP: "100",
      }),
      __PORTALESS_PUBLIC_EGRESS_GUARD: guard,
    };
    const now = 1_000_000;
    const first = await checkPublicEgressBudget({
      request: requestFor("/publications.json", "203.0.113.77"),
      env,
      pathname: "/publications.json",
      bytes: 60,
      now,
    });
    expect(first.allowed).toBe(true);
    const blocked = await checkPublicEgressBudget({
      request: requestFor("/publications.json", "203.0.113.77"),
      env,
      pathname: "/publications.json",
      bytes: 60,
      now,
    });
    expect(blocked.allowed).toBe(false);
    const body = await blocked.response!.json();
    expect(body.scope).toBe("ip_bytes");
  });

  it("shadow mode logs the would-block event but allows (no 429)", async () => {
    const guard = createPublicEgressBudgetGuard();
    const events: any[] = [];
    const env = {
      ...CLOUDFLARE_ENV,
      PORTALESS_PUBLIC_EGRESS_RESPONSES_PER_IP: "1",
      __PORTALESS_PUBLIC_EGRESS_GUARD: guard,
      __PORTALESS_GATEKEEPER_SINK: (payload: any) => events.push(payload),
    };
    const now = 1_000_000;
    const opts = {
      request: requestFor("/explore.json", "203.0.113.77"),
      env,
      pathname: "/explore.json",
      now,
    };
    expect((await checkPublicEgressBudget(opts)).allowed).toBe(true);
    const second = await checkPublicEgressBudget(opts);
    expect(second.allowed).toBe(true);
    expect(second.response).toBeNull();
    // the structured event was emitted, without PII (no raw IP anywhere)
    const event = events.find((e) => e.reason === "public_egress_budget_exceeded");
    expect(event).toBeTruthy();
    expect(event.wouldBlock).toBe(true);
    expect(event.enforcedAction).toBe("shadow_allow");
    expect(event.mode).toBe("shadow");
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("203.0.113.77");
    expect(event.ipHash).toMatch(/^ip:[0-9a-f]{64}$/);
  });

  it("invalid configuration fails closed with 503 (never silently allows)", async () => {
    const result = await checkPublicEgressBudget({
      request: requestFor("/explore.json", "203.0.113.77"),
      env: { PORTALESS_PUBLIC_EGRESS_MODE: "sometimes" },
      pathname: "/explore.json",
    });
    expect(result.allowed).toBe(false);
    expect(result.response!.status).toBe(503);
    expect((await result.response!.json()).error).toBe("public_egress_misconfigured");
  });

  it("the window rolls over: an exhausted budget allows again in the next window", async () => {
    const guard = createPublicEgressBudgetGuard();
    const env = {
      ...enforceEnv({
        PORTALESS_PUBLIC_EGRESS_RESPONSES_PER_IP: "1",
        PORTALESS_PUBLIC_EGRESS_WINDOW_MS: "10000",
      }),
      __PORTALESS_PUBLIC_EGRESS_GUARD: guard,
    };
    const now = 100_000;
    const opts = (t: number) => ({
      request: requestFor("/explore.json", "203.0.113.77"),
      env,
      pathname: "/explore.json",
      now: t,
    });
    expect((await checkPublicEgressBudget(opts(now))).allowed).toBe(true);
    expect((await checkPublicEgressBudget(opts(now))).allowed).toBe(false);
    expect((await checkPublicEgressBudget(opts(now + 10_000))).allowed).toBe(true);
  });
});

describe("public egress budget: authenticated users are exempt", () => {
  it("authenticated requests are not blocked by (and do not consume) the pre-auth quota", async () => {
    const guard = createPublicEgressBudgetGuard();
    const env = {
      ...enforceEnv({ PORTALESS_PUBLIC_EGRESS_RESPONSES_PER_IP: "1" }),
      __PORTALESS_PUBLIC_EGRESS_GUARD: guard,
    };
    const now = 1_000_000;
    // exhaust the anonymous budget for this IP
    const anonOpts = {
      request: requestFor("/explore.json", "203.0.113.77"),
      env,
      pathname: "/explore.json",
      now,
    };
    expect((await checkPublicEgressBudget(anonOpts)).allowed).toBe(true);
    expect((await checkPublicEgressBudget(anonOpts)).allowed).toBe(false);
    // the same IP WITH a valid session is never subject to the pre-auth quota
    for (let i = 0; i < 5; i++) {
      const authed = await checkPublicEgressBudget({ ...anonOpts, authenticated: true });
      expect(authed.allowed).toBe(true);
      expect(authed.response).toBeNull();
      expect(authed.charged).toBe(false);
    }
    // and it did not consume budget: a fresh anonymous IP still passes
    expect(
      (await checkPublicEgressBudget({ ...anonOpts, request: requestFor("/explore.json", "198.51.100.9") })).allowed
    ).toBe(true);
  });

  it("chargePublicEgressBytes accounts response bytes without charging a new response", async () => {
    const guard = createPublicEgressBudgetGuard();
    const env = {
      ...enforceEnv({
        PORTALESS_PUBLIC_EGRESS_BYTES_PER_IP: "1000",
      }),
      __PORTALESS_PUBLIC_EGRESS_GUARD: guard,
    };
    const now = 1_000_000;
    const req = requestFor("/rss.xml", "203.0.113.77");
    const first = chargePublicEgressBytes({ env, request: req, bytes: 400, now });
    expect(first.accounted).toBe(true);
    expect(first.exceeded).toBe(false);
    const over = chargePublicEgressBytes({ env, request: req, bytes: 700, now });
    expect(over.accounted).toBe(true);
    expect(over.exceeded).toBe(true);
    // off mode: no accounting
    expect(
      chargePublicEgressBytes({
        env: { ...env, PORTALESS_PUBLIC_EGRESS_MODE: "off" },
        request: req,
        bytes: 700,
        now,
      }).accounted
    ).toBe(false);
  });

  it("una respuesta grande que cruza el tope de bytes queda contabilizada para la peticion siguiente", async () => {
    const guard = createPublicEgressBudgetGuard();
    const env = {
      ...enforceEnv({ PORTALESS_PUBLIC_EGRESS_BYTES_PER_IP: "1000" }),
      __PORTALESS_PUBLIC_EGRESS_GUARD: guard,
    };
    const now = 2_000_000;
    const req = requestFor("/explore.json", "203.0.113.88");

    // La respuesta emitida pesa mas que el tope entero: el consumo debe quedar
    // acreditado aunque el resultado sea "exceeded".
    const over = chargePublicEgressBytes({ env, request: req, bytes: 1500, now });
    expect(over.accounted).toBe(true);
    expect(over.exceeded).toBe(true);

    // La peticion inmediatamente posterior ve el consumo real: sin la
    // contabilidad, el contador valdria 0 y esta peticion pasaria.
    const next = await checkPublicEgressBudget({
      env,
      request: req,
      pathname: "/explore.json",
      now,
    });
    expect(next.allowed).toBe(false);
    expect(next.response?.status).toBe(429);
    expect(await next.response!.json()).toMatchObject({ scope: "ip_bytes" });

    // Otra IP no queda afectada por el consumo de la primera.
    const other = await checkPublicEgressBudget({
      env,
      request: requestFor("/explore.json", "198.51.100.10"),
      pathname: "/explore.json",
      now,
    });
    expect(other.allowed).toBe(true);
  });
});
