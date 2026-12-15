import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { canRegisterServiceWorker } from "../../src/lib/pwa-register";

const ROOT = process.cwd();

function loadServiceWorkerHarness() {
  const swPath = join(ROOT, "public/sw.js");
  const code = readFileSync(swPath, "utf8");
  const listeners = new Map<string, (event: any) => void>();
  const cacheStore = new Map<string, Map<string, any>>();

  const cachesApi = {
    async open(name: string) {
      if (!cacheStore.has(name)) cacheStore.set(name, new Map());
      const bucket = cacheStore.get(name)!;
      return {
        async add(req: any) {
          const key = typeof req === "string" ? req : req.url;
          bucket.set(key, { ok: true, status: 200, url: key });
        },
        async put(req: any, res: any) {
          const key = typeof req === "string" ? req : req.url;
          bucket.set(key, res);
        },
        async match(req: any) {
          const key = typeof req === "string" ? req : req.url;
          return bucket.get(key);
        },
      };
    },
    async keys() {
      return [...cacheStore.keys()];
    },
    async delete(name: string) {
      return cacheStore.delete(name);
    },
    async match(req: any) {
      const key = typeof req === "string" ? req : req.url;
      for (const bucket of cacheStore.values()) {
        if (bucket.has(key)) return bucket.get(key);
      }
      return undefined;
    },
  };

  let skipWaitingCalled = false;
  let claimCalled = false;

  const selfObj: any = {
    location: { origin: "https://example.portaless.org" },
    addEventListener(type: string, handler: (event: any) => void) {
      listeners.set(type, handler);
    },
    async skipWaiting() {
      skipWaitingCalled = true;
    },
    clients: {
      async claim() {
        claimCalled = true;
      },
    },
  };

  const sandbox: any = {
    self: selfObj,
    caches: cachesApi,
    URL,
    Request: class MockRequest {
      url: string;
      method: string;
      mode: string;
      headers: Headers;
      constructor(url: string, init: any = {}) {
        this.url = url.startsWith("http") ? url : `https://example.portaless.org${url}`;
        this.method = init.method || "GET";
        this.mode = init.mode || "cors";
        this.headers = new Headers(init.headers || {});
      }
    },
    fetch: async (req: any) => ({
      ok: true,
      status: 200,
      type: "basic",
      headers: new Headers({ "Cache-Control": "public, max-age=60" }),
      url: typeof req === "string" ? req : req.url,
      clone() {
        return { ...this };
      },
    }),
  };

  vm.runInNewContext(code, sandbox, { filename: "public/sw.js" });

  return {
    code,
    listeners,
    cacheStore,
    sandbox,
    getSkipWaiting: () => skipWaitingCalled,
    getClaim: () => claimCalled,
  };
}

describe("PWA manifest & lightweight offline Service Worker", () => {
  it("public/manifest.webmanifest is valid JSON with required fields and local icons", () => {
    const manifestPath = join(ROOT, "public/manifest.webmanifest");
    expect(existsSync(manifestPath)).toBe(true);
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8"));

    expect(parsed.name).toBe("Portaless");
    expect(parsed.short_name).toBe("Portaless");
    expect(parsed.display).toBe("standalone");
    expect(parsed.start_url).toBe("/");
    expect(parsed.scope).toBe("/");
    expect(parsed.theme_color).toBe("#16171A");
    expect(parsed.background_color).toBe("#F4F4F1");
    expect(Array.isArray(parsed.icons)).toBe(true);
    expect(parsed.icons.length).toBeGreaterThanOrEqual(1);

    for (const icon of parsed.icons) {
      expect(icon.src.startsWith("/")).toBe(true);
      expect(existsSync(join(ROOT, "public", icon.src.slice(1)))).toBe(true);
    }
  });

  it("public/sw.js is zero-deps, under 130 lines, and uses portaless-v1.2.0 cache", () => {
    const swPath = join(ROOT, "public/sw.js");
    const content = readFileSync(swPath, "utf8");
    const lines = content.trim().split("\n");
    expect(lines.length).toBeLessThan(130);
    expect(content).toContain("portaless-v1.2.0");
    expect(content).not.toMatch(/importScripts|https?:\/\//);
  });

  it("enforces strict network-only bypass for /admin/api/, /api/, api.github.com, non-GET, and Authorization", () => {
    const { listeners, sandbox } = loadServiceWorkerHarness();
    const fetchHandler = listeners.get("fetch");
    expect(fetchHandler).toBeTypeOf("function");

    const bypassRequests = [
      new sandbox.Request("https://example.portaless.org/admin/", { mode: "navigate" }),
      new sandbox.Request("https://example.portaless.org/admin/backups", { mode: "navigate" }),
      new sandbox.Request("https://example.portaless.org/admin/api/publications"),
      new sandbox.Request("https://example.portaless.org/admin/api/backups/restore", { method: "POST" }),
      new sandbox.Request("https://example.portaless.org/api/site-skin"),
      new sandbox.Request("https://api.github.com/repos/owner/repo/contents/src/content/post.md"),
      new sandbox.Request("https://example.portaless.org/blog/post", {
        headers: { Authorization: "Bearer secret-token" },
      }),
      new sandbox.Request("https://example.portaless.org/blog/post", { method: "PUT" }),
    ];

    for (const request of bypassRequests) {
      let respondWithCalled = false;
      fetchHandler!({
        request,
        respondWith() {
          respondWithCalled = true;
        },
      });
      expect(respondWithCalled, `Expected network-only bypass for ${request.url}`).toBe(false);
    }
  });

  it("bypasses subpath deployments (/portaless/admin/, /portaless/api/) and still caches public slugs containing 'admin'", () => {
    const { listeners, sandbox } = loadServiceWorkerHarness();
    const fetchHandler = listeners.get("fetch");
    expect(fetchHandler).toBeTypeOf("function");

    const bypassRequests = [
      new sandbox.Request("https://example.portaless.org/admin"),
      new sandbox.Request("https://example.portaless.org/admin/"),
      new sandbox.Request("https://example.portaless.org/portaless/admin/", { mode: "navigate" }),
      new sandbox.Request("https://example.portaless.org/portaless/admin/editor", { mode: "navigate" }),
      new sandbox.Request("https://example.portaless.org/api/votes"),
      new sandbox.Request("https://example.portaless.org/portaless/api/votes"),
      new sandbox.Request("https://example.portaless.org/portaless/admin/api/me"),
    ];

    for (const request of bypassRequests) {
      let respondWithCalled = false;
      fetchHandler!({
        request,
        respondWith() {
          respondWithCalled = true;
        },
      });
      expect(respondWithCalled, `Expected network-only bypass for ${request.url}`).toBe(false);
    }

    // Un slug publico con "admin" en medio NO es /admin/: sigue cacheable.
    const cacheableRequests = [
      new sandbox.Request("https://example.portaless.org/blog/mi-post/", { mode: "navigate" }),
      new sandbox.Request("https://example.portaless.org/blog/guia-administracion/", { mode: "navigate" }),
    ];

    for (const request of cacheableRequests) {
      let respondWithCalled = false;
      fetchHandler!({
        request,
        respondWith() {
          respondWithCalled = true;
        },
      });
      expect(respondWithCalled, `Expected cacheable navigation for ${request.url}`).toBe(true);
    }
  });

  it("las exclusiones de /admin/ y /api/ son case-insensitive (/ADMIN/, /Portaless/Admin/editor, /PORTALESS/API/votes)", () => {
    const { listeners, sandbox } = loadServiceWorkerHarness();
    const fetchHandler = listeners.get("fetch");
    expect(fetchHandler).toBeTypeOf("function");

    const bypassRequests = [
      new sandbox.Request("https://example.portaless.org/ADMIN/", { mode: "navigate" }),
      new sandbox.Request("https://example.portaless.org/Portaless/Admin/editor", { mode: "navigate" }),
      new sandbox.Request("https://example.portaless.org/PORTALESS/API/votes"),
      new sandbox.Request("https://example.portaless.org/admin/API/me"),
    ];

    for (const request of bypassRequests) {
      let respondWithCalled = false;
      fetchHandler!({
        request,
        respondWith() {
          respondWithCalled = true;
        },
      });
      expect(respondWithCalled, `Expected network-only bypass for ${request.url}`).toBe(false);
    }

    // Un slug publico en minusculas con "administracion" en medio sigue cacheable.
    let cacheableCalled = false;
    fetchHandler!({
      request: new sandbox.Request("https://example.portaless.org/blog/guia-administracion/", { mode: "navigate" }),
      respondWith() {
        cacheableCalled = true;
      },
    });
    expect(cacheableCalled).toBe(true);
  });

  it("purges old cache versions on activate and keeps portaless-v1.2.0", async () => {
    const { listeners, cacheStore, getClaim } = loadServiceWorkerHarness();
    cacheStore.set("portaless-v1.1.0", new Map());
    cacheStore.set("portaless-v1.1.1", new Map());
    cacheStore.set("portaless-v1.2.0", new Map());

    const activateHandler = listeners.get("activate");
    expect(activateHandler).toBeTypeOf("function");

    let waitPromise: Promise<unknown> | null = null;
    activateHandler!({
      waitUntil(p: Promise<unknown>) {
        waitPromise = p;
      },
    });

    expect(waitPromise).not.toBeNull();
    await waitPromise;
    expect(cacheStore.has("portaless-v1.2.0")).toBe(true);
    expect(cacheStore.has("portaless-v1.1.0")).toBe(false);
    expect(cacheStore.has("portaless-v1.1.1")).toBe(false);
    expect(getClaim()).toBe(true);
  });

  it("canRegisterServiceWorker allows only https and localhost", () => {
    expect(canRegisterServiceWorker({ protocol: "https:", hostname: "example.com" })).toBe(true);
    expect(canRegisterServiceWorker({ protocol: "http:", hostname: "localhost" })).toBe(true);
    expect(canRegisterServiceWorker({ protocol: "http:", hostname: "127.0.0.1" })).toBe(true);
    expect(canRegisterServiceWorker({ protocol: "http:", hostname: "example.com" })).toBe(false);
  });
});
