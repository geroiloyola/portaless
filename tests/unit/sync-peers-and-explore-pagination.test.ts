// v0.12.0 Fase 2 SE: caps y paginacion estricta en sync-peers y explore.json.
//
// El nucleo NO se mockea: el endpoint real corre su validacion anti-SSRF, su
// recorte de pagina y su llamada a syncIndexPeers. Solo la red (fetcher
// inyectado via env.__PORTALESS_DIRECTORY_FETCHER) y la resolucion de historia
// APW son fixtures, igual que en apw-index-peers-endpoints.test.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryWitnessIndexStore } from "@verared/apw/did-apw";
import { onRequestPost as syncPeersPost } from "../../functions/admin/api/index/sync-peers.js";
import { onRequestGet as exploreGet } from "../../functions/explore.json.js";
import { GET as exploreStaticGet } from "../../src/pages/explore.json.ts";
import {
  EXPLORE_MAX_PAGE,
  EXPLORE_PAGE_SIZE,
  MAX_FEED_BYTES,
  MAX_ITEMS_PER_PEER,
  MAX_PEERS_PER_RUN,
  PEER_TIMEOUT_MS,
  buildPagination,
  clampInt,
} from "../../src/lib/federation-caps.ts";
import {
  paginateExplorePayload,
  readExplorePageParams,
} from "../../src/lib/explore-pagination.ts";

const SITE_ID = "default";

const state = vi.hoisted(() => ({
  store: null as any,
  identityRow: null as any,
}));

vi.mock("@portaless/trust-storage-adapters", () => ({
  createWitnessIndexStore: async () => state.store,
  createSiteIdentityStore: async () => ({ get: async () => state.identityRow }),
}));

vi.mock("@verared/apw/did-apw", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@verared/apw/did-apw")>();
  return {
    ...actual,
    resolveApwHistory: async (domain: string) => ({
      verified: false,
      reason: "fixture_no_history",
      domain,
    }),
  };
});

const ADMIN = { role: "admin" };

/** Fetcher fixture: registra cada URL y devuelve 404 (ningun peer publica indice). */
function peerFetcher() {
  const calls: string[] = [];
  const fetcher = async (url: string) => {
    calls.push(url);
    return { ok: false, status: 404, text: "" };
  };
  return { calls, fetcher };
}

function syncCtx(body: unknown, user: { role: string } | null = ADMIN, fetcher?: unknown) {
  return {
    env: fetcher ? { __PORTALESS_DIRECTORY_FETCHER: fetcher } : {},
    request: new Request("https://indice.example/admin/api/index/sync-peers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    }),
    data: user ? { user } : {},
  };
}

async function seedPeers(domains: string[]) {
  for (const peerDomain of domains) {
    await state.store.addPeer({ siteId: SITE_ID, peerDomain, peerDid: null, addedAt: "2026-11-25T12:00:00.000Z" });
  }
}

beforeEach(() => {
  state.store = new InMemoryWitnessIndexStore();
  state.identityRow = { did: "did:apw:indice.example" };
});

describe("POST /admin/api/index/sync-peers caps (v0.12.0)", () => {
  it("exige sesion y rol admin antes de tocar la red", async () => {
    expect((await syncPeersPost(syncCtx({}, null) as any)).status).toBe(401);
    expect((await syncPeersPost(syncCtx({}, { role: "viewer" }) as any)).status).toBe(403);
  });

  it("rechaza mas de MAX_PEERS_PER_RUN peers en el body", async () => {
    const tooMany = Array.from({ length: MAX_PEERS_PER_RUN + 1 }, (_, i) => `par-${i}.example`);
    const res = await syncPeersPost(syncCtx({ peers: tooMany }) as any);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_peers" });
    expect(MAX_PEERS_PER_RUN).toBe(50);
  });

  it("rechaza peers del body que no son hostnames publicos", async () => {
    for (const bad of [["127.0.0.1"], ["localhost"], ["10.0.0.1"], ["169.254.169.254"], ["[::1]"]]) {
      const res = await syncPeersPost(syncCtx({ peers: bad }) as any);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "invalid_peers" });
    }
  });

  it("aplica anti-SSRF a los peers configurados ANTES de despachar egress", async () => {
    const { calls, fetcher } = peerFetcher();
    await seedPeers([
      "127.0.0.1",
      "10.0.0.1",
      "169.254.169.254",
      "192.168.1.10",
      "[::1]",
      "localhost",
      "metadata.google.internal",
      "par.example",
    ]);

    const res = await syncPeersPost(syncCtx({}, ADMIN, fetcher) as any);
    expect(res.status).toBe(200);
    const body = await res.json();

    const rejectedPeers = body.rejected.map((entry: { peer: string }) => entry.peer).sort();
    expect(rejectedPeers).toEqual(
      ["10.0.0.1", "127.0.0.1", "169.254.169.254", "192.168.1.10", "[::1]", "localhost", "metadata.google.internal"].sort()
    );
    for (const entry of body.rejected) {
      expect(["private_address", "internal_hostname"]).toContain(entry.reason);
    }
    // Un solo peer sobrevive a la guarda: solo el se sincroniza y solo el se baja.
    expect(body.peers).toHaveLength(1);
    expect(body.pagination.totalItems).toBe(1);
    expect(calls.every((url) => url.startsWith("https://par.example/"))).toBe(true);
    for (const blocked of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "[::1]", "localhost"]) {
      expect(calls.some((url) => url.includes(blocked))).toBe(false);
    }
  });

  it("no trunca en silencio: publica capped, skipped, caps y nextCursor", async () => {
    const { fetcher } = peerFetcher();
    await seedPeers(["a.example", "b.example", "c.example"]);

    const res = await syncPeersPost(syncCtx({ limit: 1 }, ADMIN, fetcher) as any);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.synced).toBe(0);
    expect(body.failed).toBe(1);
    expect(body.capped).toBe(true);
    expect(body.skipped).toBe(2);
    expect(body.pagination).toEqual({
      page: 1,
      pageSize: 1,
      totalItems: 3,
      totalPages: 3,
      hasNext: true,
      nextPage: "page=2&limit=1",
    });
    expect(body.nextCursor).toBe("page=2&limit=1");
    expect(body.caps).toEqual({
      maxPeersPerRun: MAX_PEERS_PER_RUN,
      maxItemsPerPeer: MAX_ITEMS_PER_PEER,
      maxFeedBytes: MAX_FEED_BYTES,
      peerTimeoutMs: PEER_TIMEOUT_MS,
    });
  });

  it("recorta limit=999999 al cap duro y page fuera de rango a la ultima pagina", async () => {
    const { fetcher } = peerFetcher();
    await seedPeers(["a.example", "b.example", "c.example"]);

    const clamped = await syncPeersPost(syncCtx({ limit: 999999 }, ADMIN, fetcher) as any);
    expect(clamped.status).toBe(200);
    const clampedBody = await clamped.json();
    expect(clampedBody.pagination.pageSize).toBe(MAX_PEERS_PER_RUN);
    expect(clampedBody.capped).toBe(false);
    expect(clampedBody.pagination.totalItems).toBe(3);

    const outOfRange = await syncPeersPost(
      syncCtx({ page: 999999999, limit: 1 }, ADMIN, fetcher) as any
    );
    expect(outOfRange.status).toBe(200);
    const outBody = await outOfRange.json();
    expect(outBody.pagination.page).toBe(10_000);
    expect(outBody.pagination.hasNext).toBe(false);
    expect(outBody.nextCursor).toBeNull();
    expect(outBody.peers).toEqual([]);
    expect(outBody.skipped).toBe(3);
  });
});

describe("explore.json paginacion acotada (v0.12.0)", () => {
  function params(query: string) {
    return readExplorePageParams(new URLSearchParams(query));
  }

  it("clampa page/limit fail-closed en readExplorePageParams", () => {
    expect(params("")).toEqual({ page: 1, pageSize: EXPLORE_PAGE_SIZE });
    expect(EXPLORE_PAGE_SIZE).toBe(100);
    expect(params("limit=999999")).toEqual({ page: 1, pageSize: 100 });
    expect(params("limit=10")).toEqual({ page: 1, pageSize: 10 });
    expect(params("limit=0")).toEqual({ page: 1, pageSize: 100 });
    expect(params("limit=-5")).toEqual({ page: 1, pageSize: 100 });
    expect(params("limit=abc")).toEqual({ page: 1, pageSize: 100 });
    expect(params("page=0")).toEqual({ page: 1, pageSize: 100 });
    expect(params("page=abc")).toEqual({ page: 1, pageSize: 100 });
    expect(params("page=2&limit=5")).toEqual({ page: 2, pageSize: 5 });
    expect(params("page=999999999")).toEqual({ page: EXPLORE_MAX_PAGE, pageSize: 100 });
  });

  it("clampInt respeta min/max y cae al fallback fuera de rango", () => {
    expect(clampInt(undefined, { min: 1, max: 10, fallback: 3 })).toBe(3);
    expect(clampInt("7", { min: 1, max: 10, fallback: 3 })).toBe(7);
    expect(clampInt("99", { min: 1, max: 10, fallback: 3 })).toBe(10);
    expect(clampInt("-1", { min: 1, max: 10, fallback: 3 })).toBe(3);
    expect(clampInt("2.9", { min: 1, max: 10, fallback: 3 })).toBe(2);
  });

  it("pagina items/trustedOrder/order sin cambiar la forma del payload", () => {
    const items: Record<string, unknown> = {};
    for (let i = 0; i < 250; i += 1) items[`/pages/p-${i}/`] = { score: i };
    const trustedOrder = Object.keys(items);
    const payload = { source: "node", hasSignals: true, items, trustedOrder, order: trustedOrder };

    const first = paginateExplorePayload(payload, { page: 1, pageSize: 100 }, (p) => `/explore.json?page=${p}&limit=100`);
    expect(Object.keys(first.items)).toHaveLength(100);
    expect(first.trustedOrder).toHaveLength(100);
    expect(first.order).toHaveLength(100);
    expect(first.pagination).toEqual({
      page: 1,
      pageSize: 100,
      totalItems: 250,
      totalPages: 3,
      hasNext: true,
      nextPage: "/explore.json?page=2&limit=100",
    });
    expect(first.source).toBe("node");

    const last = paginateExplorePayload(payload, { page: 3, pageSize: 100 }, (p) => `/explore.json?page=${p}&limit=100`);
    expect(Object.keys(last.items)).toHaveLength(50);
    expect(last.pagination.hasNext).toBe(false);
    expect(last.pagination.nextPage).toBeNull();

    // Sin solapamiento entre paginas: 250 claves unicas repartidas 100/100/50.
    const pages = [1, 2, 3].map((p) =>
      Object.keys(paginateExplorePayload(payload, { page: p, pageSize: 100 }, (n) => `${n}`).items)
    );
    expect(new Set(pages.flat()).size).toBe(250);
    for (const key of pages[2]) expect(trustedOrder).toContain(key);
  });

  it("buildPagination con 0 items devuelve una sola pagina sin nextPage", () => {
    expect(buildPagination(1, EXPLORE_PAGE_SIZE, 0, (p) => `${p}`)).toEqual({
      page: 1,
      pageSize: EXPLORE_PAGE_SIZE,
      totalItems: 0,
      totalPages: 1,
      hasNext: false,
      nextPage: null,
    });
  });

  it("el endpoint del nodo recorta limit=999999 y no filtra borradores ni author_id", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const db = {
      prepare(sql: string) {
        return {
          bind() {
            return {
              async all() {
                if (sql.includes("FROM community_attestations")) {
                  return {
                    results: [
                      {
                        iss: "did:apw:issuer-should-not-leak",
                        site_id: SITE_ID,
                        sub: "/pages/public-guide/",
                        category: "content_accuracy",
                        val: 5,
                        iat: nowSec - 60,
                      },
                      {
                        iss: "did:apw:issuer-should-not-leak",
                        site_id: SITE_ID,
                        sub: "/pages/secret-draft/",
                        category: "content_accuracy",
                        val: 5,
                        iat: nowSec - 60,
                      },
                    ],
                  };
                }
                if (sql.includes("FROM pages")) {
                  return {
                    results: [
                      { slug: "public-guide", layout_json: JSON.stringify({ status: "published" }) },
                      { slug: "secret-draft", layout_json: JSON.stringify({ status: "draft" }) },
                    ],
                  };
                }
                return { results: [] };
              },
            };
          },
        };
      },
    };

    const res = await exploreGet({
      env: { DB: db },
      request: new Request("https://nodo.example/explore.json?page=1&limit=999999"),
    } as any);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("secret-draft");
    expect(text).not.toContain("issuer-should-not-leak");
    expect(text).not.toContain("author_id");

    const body = JSON.parse(text);
    expect(body.source).toBe("node");
    expect(body.hasSignals).toBe(true);
    expect(body.items["/pages/public-guide/"]).toBeTruthy();
    expect(body.pagination).toMatchObject({ page: 1, pageSize: EXPLORE_PAGE_SIZE });
    expect(body.pagination.pageSize).toBeLessThanOrEqual(EXPLORE_PAGE_SIZE);
    expect(body.pagination.totalItems).toBe(1);
    expect(body.pagination.hasNext).toBe(false);
    expect(body.pagination.nextPage).toBeNull();
  });

  it("el endpoint del nodo clampa page=0 a la pagina 1", async () => {
    const res = await exploreGet({
      env: {},
      request: new Request("https://nodo.example/explore.json?page=0&limit=0"),
    } as any);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.pagination.page).toBe(1);
    expect(body.pagination.pageSize).toBe(EXPLORE_PAGE_SIZE);
  });

  it("el build estatico publica la pagina 1 honesta con pagination y source static", async () => {
    const res = await exploreStaticGet({ site: undefined } as any);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    const body = await res.json();

    // source "static" es deliberado: ExplorePage.astro solo hidrata con "node",
    // asi que el satelite no intenta votar contra un /api/votes inexistente.
    expect(body.source).toBe("static");
    expect(body.hasSignals).toBe(false);
    expect(body.items).toEqual({});
    expect(body.trustedOrder).toEqual([]);
    expect(body.order).toEqual([]);
    expect(body.federatedItems).toEqual([]);
    // Mismo cap duro que en Modo Nodo: la forma del documento es identica.
    expect(body.pagination).toEqual({
      page: 1,
      pageSize: EXPLORE_PAGE_SIZE,
      totalItems: 0,
      totalPages: 1,
      hasNext: false,
      nextPage: null,
    });
    expect(Object.keys(body)).not.toContain("author_id");
    expect(JSON.stringify(body)).not.toContain("author_id");

    // Un satelite no consulta base de datos ni importa nada de functions/.
    const source = readFileSync(join(process.cwd(), "src", "pages", "explore.json.ts"), "utf8");
    expect(source).not.toMatch(/from\s+["'][^"']*functions\//);
    expect(source).not.toContain("openSqlite");
  });
});
