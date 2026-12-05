// v0.8.0 E1: persistent public rate limits (public_rate_limits) shared by
// votes, webmentions and newsletter. The store must behave identically on the
// D1 and SQLite adapters, share counters across distinct store instances (two
// isolates over the same database), reset when the fixed window expires, and
// fail safe (in-memory fallback, never an uncontrolled 500) when no storage
// backend is available.

import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import {
  checkPublicRateLimit,
  createPublicRateLimitStore,
  hashPublicRateLimitKey,
  resetPublicRateLimitFallbackForTests,
} from "../../functions/_shared/public-rate-limit-store.js";
import { onRequestPost as votePost } from "../../functions/api/votes.js";

const tmpDirs: string[] = [];

function tempDbPath(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), `portaless-prl-${prefix}-`));
  tmpDirs.push(dir);
  return join(dir, "public-rate-limits.db");
}

afterAll(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

/** Minimal D1-shaped facade over better-sqlite3 so the D1 adapter is exercised for real. */
function fakeD1(db: InstanceType<typeof Database>) {
  return {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      return {
        bind(...params: unknown[]) {
          return {
            first: async <T>() => stmt.get(...params) as T ?? null,
            all: async () => stmt.all(...params),
            run: async () => stmt.run(...params),
          };
        },
        first: async <T>() => stmt.get() as T ?? null,
        all: async () => stmt.all(),
        run: async () => stmt.run(),
      };
    },
  };
}

describe("public_rate_limits: hashed keys", () => {
  it("hashes the raw key with SHA-256 and never stores or echoes the raw value", () => {
    expect(hashPublicRateLimitKey("203.0.113.77")).toMatch(/^[0-9a-f]{64}$/);
    expect(hashPublicRateLimitKey("203.0.113.77")).not.toContain("203.0.113.77");
    expect(hashPublicRateLimitKey("")).toBe("missing");
    expect(hashPublicRateLimitKey(null)).toBe("missing");
    expect(hashPublicRateLimitKey(undefined)).toBe("missing");
    // distinct keys -> distinct hashes
    expect(hashPublicRateLimitKey("203.0.113.77")).not.toBe(hashPublicRateLimitKey("203.0.113.88"));
  });
});

describe("public_rate_limits: SQLite persistence across isolates", () => {
  it("two distinct store instances over the same SQLite file share the counter (two isolates)", async () => {
    const dbPath = tempDbPath("isolates");
    // isolate A
    const storeA = await createPublicRateLimitStore({ PORTALESS_SQLITE_PATH: dbPath });
    expect(storeA).toBeTruthy();
    // isolate B: a NEW instance, as if a different Worker isolate / process
    const storeB = await createPublicRateLimitStore({ PORTALESS_SQLITE_PATH: dbPath });

    const window = 1_000_000;
    const w = 10 * window;
    expect(await storeA!.hit("votes", "k1", w)).toBe(1);
    expect(await storeA!.hit("votes", "k1", w)).toBe(2);
    // isolate B sees the counter persisted by isolate A and keeps bumping it
    expect(await storeB!.hit("votes", "k1", w)).toBe(3);
    expect(await storeA!.hit("votes", "k1", w)).toBe(4);

    // a different bucket or key is independent
    expect(await storeB!.hit("webmentions", "k1", w)).toBe(1);
    expect(await storeB!.hit("votes", "k2", w)).toBe(1);
  });

  it("the counter resets when the fixed window expires", async () => {
    const dbPath = tempDbPath("window");
    const store = await createPublicRateLimitStore({ PORTALESS_SQLITE_PATH: dbPath });
    const windowMs = 60_000;
    const w1 = 10 * windowMs;
    expect(await store!.hit("newsletter-subscribe", "k1", w1)).toBe(1);
    expect(await store!.hit("newsletter-subscribe", "k1", w1)).toBe(2);
    // next window: brand-new row, counter restarts
    const w2 = 11 * windowMs;
    expect(await store!.hit("newsletter-subscribe", "k1", w2)).toBe(1);

    // expired windows are cleaned up opportunistically on rollover
    const db = new Database(dbPath);
    const rows = db
      .prepare("SELECT window_start, count FROM public_rate_limits WHERE bucket = ? AND key_hash = ? ORDER BY window_start")
      .all("newsletter-subscribe", "k1") as Array<{ window_start: number; count: number }>;
    db.close();
    expect(rows).toEqual([{ window_start: w2, count: 1 }]);
  });
});

describe("public_rate_limits: D1 adapter parity", () => {
  it("two D1 store instances over the same database share the counter", async () => {
    const dbPath = tempDbPath("d1");
    const db = new Database(dbPath);
    const storeA = await createPublicRateLimitStore({ DB: fakeD1(db) as never });
    const storeB = await createPublicRateLimitStore({ DB: fakeD1(db) as never });
    const w = 600_000;
    expect(await storeA!.hit("webmentions", "d1k", w)).toBe(1);
    expect(await storeB!.hit("webmentions", "d1k", w)).toBe(2);
    expect(await storeA!.hit("webmentions", "d1k", w)).toBe(3);
    db.close();
  });
});

describe("checkPublicRateLimit: end-to-end semantics", () => {
  beforeEach(() => {
    resetPublicRateLimitFallbackForTests();
  });

  it("blocks with 429 Retry-After semantics once the persistent limit is exceeded, shared across env instances", async () => {
    const dbPath = tempDbPath("e2e");
    const envA = { PORTALESS_SQLITE_PATH: dbPath, VOTES_RATE_LIMIT_MAX: "3" };
    const envB = { PORTALESS_SQLITE_PATH: dbPath, VOTES_RATE_LIMIT_MAX: "3" };
    const now = Date.now();
    const opts = (env: Record<string, string>) => ({
      env, bucket: "votes", key: "203.0.113.77", max: 3, now,
    });
    expect((await checkPublicRateLimit(opts(envA))).allowed).toBe(true);
    expect((await checkPublicRateLimit(opts(envB))).allowed).toBe(true);
    expect((await checkPublicRateLimit(opts(envA))).allowed).toBe(true);
    const blocked = await checkPublicRateLimit(opts(envB));
    expect(blocked.allowed).toBe(false);
    expect(blocked.persistent).toBe(true);
    expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(1);
    // a different IP is not affected
    expect((await checkPublicRateLimit({ ...opts(envA), key: "198.51.100.9" })).allowed).toBe(true);
  });

  it("falls back to a per-isolate in-memory limiter when no storage is configured (no crash, still limits)", async () => {
    const env = {};
    const now = Date.now();
    const results = [];
    for (let i = 0; i < 3; i++) {
      results.push(
        await checkPublicRateLimit({ env, bucket: "votes", key: "203.0.113.77", max: 2, now })
      );
    }
    expect(results.map((r) => r.allowed)).toEqual([true, true, false]);
    expect(results.every((r) => r.persistent === false)).toBe(true);
    expect(results[2].retryAfterSec).toBeGreaterThanOrEqual(1);
  });

  it("does not throw when the configured storage is broken: degrades to the fallback instead of a 500", async () => {
    const env = { PORTALESS_SQLITE_PATH: "/nonexistent-dir-prl/db.sqlite" };
    const now = Date.now();
    const first = await checkPublicRateLimit({ env, bucket: "votes", key: "ip", max: 1, now });
    expect(first.allowed).toBe(true);
    expect(first.persistent).toBe(false);
    const second = await checkPublicRateLimit({ env, bucket: "votes", key: "ip", max: 1, now });
    expect(second.allowed).toBe(false);
  });
});

describe("POST /api/votes uses the persistent limiter", () => {
  it("shares the vote limit across two simulated isolates over the same SQLite DB and answers 429 + Retry-After", async () => {
    const dbPath = tempDbPath("endpoint");
    const makeReq = (ip: string) =>
      new Request("https://node.example/api/votes", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": ip },
        body: JSON.stringify({}),
      });
    const envA = { PORTALESS_SQLITE_PATH: dbPath, VOTES_RATE_LIMIT_MAX: "2" };
    const envB = { PORTALESS_SQLITE_PATH: dbPath, VOTES_RATE_LIMIT_MAX: "2" };
    // isolate A: 2 hits (fail later at payload validation -> 400)
    expect((await votePost({ request: makeReq("203.0.113.77"), env: envA } as never)).status).toBe(400);
    expect((await votePost({ request: makeReq("203.0.113.77"), env: envA } as never)).status).toBe(400);
    // isolate B (same DB): 3rd hit for the same IP -> 429 with Retry-After
    const blocked = await votePost({ request: makeReq("203.0.113.77"), env: envB } as never);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect((await blocked.json()).error).toBe("rate_limited");
    // a different IP is not affected by the exhausted bucket
    expect((await votePost({ request: makeReq("203.0.113.88"), env: envB } as never)).status).toBe(400);
  });
});
