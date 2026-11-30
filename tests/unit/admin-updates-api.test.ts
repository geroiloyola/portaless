// U3: GET /admin/api/updates — 60 s in-memory cache per upstream repo,
// GITHUB_TOKEN bearer support, and redirect fallback on 403/429.
import { beforeEach, describe, expect, it } from "vitest";
import {
  UPDATES_CACHE_TTL_MS,
  clearUpdatesCacheForTest,
  handleUpdatesGet,
} from "../../functions/admin/api/updates.js";

const ADMIN = { data: { user: { id: "u1", role: "admin" } }, env: {} };

function okRelease(tag: string) {
  return new Response(
    JSON.stringify({
      tag_name: tag,
      html_url: `https://github.com/geroiloyola/portaless/releases/tag/${tag}`,
      published_at: "2026-11-30T00:00:00Z",
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

beforeEach(() => {
  clearUpdatesCacheForTest();
});

describe("U3: /admin/api/updates cache + token + fallback", () => {
  it("TTL is 60 seconds", () => {
    expect(UPDATES_CACHE_TTL_MS).toBe(60_000);
  });

  it("makes only 1 fetch for 2 consecutive calls within 60 s (MISS then HIT)", async () => {
    let fetchCount = 0;
    const fetchImpl = async () => {
      fetchCount++;
      return okRelease("v9.9.9");
    };
    let now = 1_000_000_000;
    const first = await handleUpdatesGet(ADMIN, { fetchImpl, now: () => now });
    const second = await handleUpdatesGet(ADMIN, { fetchImpl, now: () => now });
    expect(fetchCount).toBe(1);
    expect(first.headers.get("x-portaless-updates-cache")).toBe("MISS");
    expect(second.headers.get("x-portaless-updates-cache")).toBe("HIT");
    const body = await second.json();
    expect(body.latestVersion).toBe("9.9.9");
    expect(body.updateAvailable).toBe(true);
  });

  it("re-fetches after the 60 s TTL expires", async () => {
    let fetchCount = 0;
    const fetchImpl = async () => {
      fetchCount++;
      return okRelease("v9.9.9");
    };
    let now = 1_000_000_000;
    await handleUpdatesGet(ADMIN, { fetchImpl, now: () => now });
    now += UPDATES_CACHE_TTL_MS - 1;
    const stillCached = await handleUpdatesGet(ADMIN, { fetchImpl, now: () => now });
    expect(stillCached.headers.get("x-portaless-updates-cache")).toBe("HIT");
    expect(fetchCount).toBe(1);
    now += 2; // now past expiresAt
    const expired = await handleUpdatesGet(ADMIN, { fetchImpl, now: () => now });
    expect(expired.headers.get("x-portaless-updates-cache")).toBe("MISS");
    expect(fetchCount).toBe(2);
  });

  it("sends GITHUB_TOKEN as Authorization: Bearer to api.github.com", async () => {
    let seenAuth = "";
    let seenUrl = "";
    const fetchImpl = async (url: string, init?: { headers?: Record<string, string> }) => {
      seenUrl = String(url);
      seenAuth = init?.headers?.authorization || "";
      return okRelease("v9.9.9");
    };
    const res = await handleUpdatesGet(
      { data: { user: { id: "u1", role: "admin" } }, env: { GITHUB_TOKEN: "ghs_secret123" } },
      { fetchImpl, now: () => 1 }
    );
    expect(res.status).toBe(200);
    expect(seenUrl).toBe("https://api.github.com/repos/geroiloyola/portaless/releases/latest");
    expect(seenAuth).toBe("Bearer ghs_secret123");
  });

  it("falls back to the releases/latest redirect on HTTP 403 and still resolves the tag", async () => {
    const calls: string[] = [];
    const fetchImpl = async (url: string) => {
      calls.push(String(url));
      if (String(url).includes("api.github.com")) {
        return new Response("rate limited", { status: 403 });
      }
      return new Response(null, {
        status: 302,
        headers: { location: "https://github.com/geroiloyola/portaless/releases/tag/v9.9.9" },
      });
    };
    const res = await handleUpdatesGet(ADMIN, { fetchImpl, now: () => 1 });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.latestVersion).toBe("9.9.9");
    expect(body.releaseUrl).toBe("https://github.com/geroiloyola/portaless/releases/tag/v9.9.9");
    expect(body.releaseCheckError).toBeUndefined();
    expect(calls).toEqual([
      "https://api.github.com/repos/geroiloyola/portaless/releases/latest",
      "https://github.com/geroiloyola/portaless/releases/latest",
    ]);
  });

  it("does NOT cache error responses (every call re-fetches)", async () => {
    let fetchCount = 0;
    const fetchImpl = async () => {
      fetchCount++;
      return new Response("boom", { status: 500 });
    };
    const now = 1_000_000_000;
    const first = await handleUpdatesGet(ADMIN, { fetchImpl, now: () => now });
    const second = await handleUpdatesGet(ADMIN, { fetchImpl, now: () => now });
    expect(fetchCount).toBe(2);
    expect(first.headers.get("x-portaless-updates-cache")).toBe("MISS");
    expect(second.headers.get("x-portaless-updates-cache")).toBe("MISS");
    const body = await first.json();
    expect(body.latestVersion).toBeNull();
    expect(body.releaseCheckError).toBe("HTTP 500");
  });

  it("caches per upstream repo independently", async () => {
    let fetchCount = 0;
    const fetchImpl = async (url: string) => {
      fetchCount++;
      if (String(url).includes("geroiloyola/portaless")) return okRelease("v9.9.9");
      return okRelease("v1.2.3");
    };
    const now = 5_000_000_000;
    const a1 = await handleUpdatesGet(ADMIN, { fetchImpl, now: () => now });
    const b1 = await handleUpdatesGet(ADMIN, {
      fetchImpl,
      now: () => now,
      upstreamRepo: "someone/fork",
    });
    const a2 = await handleUpdatesGet(ADMIN, { fetchImpl, now: () => now });
    expect(fetchCount).toBe(2);
    expect(a1.headers.get("x-portaless-updates-cache")).toBe("MISS");
    expect(b1.headers.get("x-portaless-updates-cache")).toBe("MISS");
    expect(a2.headers.get("x-portaless-updates-cache")).toBe("HIT");
    expect((await a1.json()).latestVersion).toBe("9.9.9");
    expect((await b1.json()).latestVersion).toBe("1.2.3");
  });

  it("still enforces admin RBAC fail-closed (401/403) before any fetch", async () => {
    let fetchCount = 0;
    const fetchImpl = async () => {
      fetchCount++;
      return okRelease("v9.9.9");
    };
    const unauth = await handleUpdatesGet({ data: {}, env: {} }, { fetchImpl });
    expect(unauth.status).toBe(401);
    const denied = await handleUpdatesGet(
      { data: { user: { id: "u2", role: "editor" } }, env: {} },
      { fetchImpl }
    );
    expect(denied.status).toBe(403);
    expect(fetchCount).toBe(0);
  });
});
