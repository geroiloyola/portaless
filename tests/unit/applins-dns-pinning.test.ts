// SEC-06 (v1.3.2): los endpoints admin de Applins (repositories.js y verify.js)
// deben enrutar el fetch del índice remoto a través de
// env.__PORTALESS_DIRECTORY_FETCHER (DNS pinning inyectado por el runtime
// Node self-host) cuando está presente, cayendo al fetch global en workerd.
import { describe, it, expect, vi, afterEach } from "vitest";
import { onRequestPost as repositoriesPost } from "../../functions/admin/api/plugins/repositories.js";
import { onRequestPost as verifyPost } from "../../functions/admin/api/plugins/verify.js";

const REPO_URL = "https://applins.example.org/index.v1.json";

function makeIndexResponse() {
  return new Response(JSON.stringify({ schema: "portaless-applins-index/v1", applins: [] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

// D1 stub mínimo: suficiente para createSiteSettingsStore(env).get/set.
function fakeD1() {
  return {
    prepare: () => ({
      bind: () => ({
        run: async () => ({ success: true }),
        all: async () => ({ results: [] }),
        first: async () => null,
      }),
    }),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SEC-06: DNS pinning via env.__PORTALESS_DIRECTORY_FETCHER", () => {
  it("verify.js usa el fetcher inyectado en env y no el fetch global", async () => {
    const globalFetchSpy = vi.fn(async () => {
      throw new Error("el fetch global no debe usarse cuando hay DNS pinning");
    });
    vi.stubGlobal("fetch", globalFetchSpy);

    const pinnedFetcher = vi.fn(async () => makeIndexResponse());
    const res = await verifyPost({
      request: new Request("https://node.example/admin/api/plugins/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repositoryUrl: REPO_URL }),
      }),
      env: { __PORTALESS_DIRECTORY_FETCHER: pinnedFetcher },
      data: { user: { username: "admin", role: "admin" } },
    } as never);

    expect(pinnedFetcher).toHaveBeenCalledTimes(1);
    expect(String(pinnedFetcher.mock.calls[0][0])).toBe(REPO_URL);
    expect(globalFetchSpy).not.toHaveBeenCalled();
    // El índice sin firma híbrida se rechaza, pero la respuesta llega del fetcher pinado.
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
  });

  it("repositories.js usa el fetcher inyectado en env y no el fetch global", async () => {
    const globalFetchSpy = vi.fn(async () => {
      throw new Error("el fetch global no debe usarse cuando hay DNS pinning");
    });
    vi.stubGlobal("fetch", globalFetchSpy);

    const pinnedFetcher = vi.fn(async () => makeIndexResponse());
    const res = await repositoriesPost({
      request: new Request("https://node.example/admin/api/plugins/repositories", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: REPO_URL }),
      }),
      env: { DB: fakeD1(), __PORTALESS_DIRECTORY_FETCHER: pinnedFetcher },
      data: { user: { username: "admin", role: "admin" } },
    } as never);

    expect(pinnedFetcher).toHaveBeenCalledTimes(1);
    expect(String(pinnedFetcher.mock.calls[0][0])).toBe(REPO_URL);
    expect(globalFetchSpy).not.toHaveBeenCalled();
    // Sin firma híbrida el índice se rechaza con 400, pero ya pasó por el fetcher pinado.
    expect(res.status).toBe(400);
  });

  it("sin env.__PORTALESS_DIRECTORY_FETCHER (workerd) cae al fetch global", async () => {
    const globalFetchSpy = vi.fn(async () => makeIndexResponse());
    vi.stubGlobal("fetch", globalFetchSpy);

    const res = await verifyPost({
      request: new Request("https://node.example/admin/api/plugins/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repositoryUrl: REPO_URL }),
      }),
      env: {},
      data: { user: { username: "admin", role: "admin" } },
    } as never);

    expect(globalFetchSpy).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(200);
  });
});
