// Tests de regresión de seguridad del sandbox de plugins (Lote 1A, v1.3.1):
//   - SEC-01: puente `network:fetch` endurecido (safe-sandbox-fetch.ts) --
//     https: obligatorio, allowlist + anti-SSRF, redirecciones 3xx manuales
//     revalidadas, timeout global y tope duro de bytes en streaming.
//   - SEC-03: pool de isolates acotado (bounded-isolate-pool.ts) -- techo
//     duro maxIsolates, cola FIFO acotada con timeout, SandboxBusyError
//     (code "sandbox_busy") y mapeo a HTTP 503 + Retry-After en
//     functions/admin/api/plugins/run.js.
//
// Los helpers son puros a propósito: estos tests corren en cualquier Node
// (p.ej. Node 22 sin binding nativo de isolated-vm); el E2E real de
// isolated-vm corre aparte en CI (Node 24).

import { describe, it, expect, beforeEach } from "vitest";
import {
  safeSandboxFetch,
  SandboxFetchError,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_MAX_RESPONSE_BYTES,
} from "../../packages/plugin-sandbox/src/adapters/safe-sandbox-fetch";
import {
  BoundedIsolatePool,
  SandboxBusyError,
} from "../../packages/plugin-sandbox/src/adapters/bounded-isolate-pool";
import { AdapterRegistry } from "../../packages/plugin-sandbox/src/adapters/adapter-registry";
import { onRequestPost } from "../../functions/admin/api/plugins/run.js";
import { createPluginRegistryStore } from "../../packages/plugin-sandbox/src/registry/store-factory";
import {
  createPluginArtifactStore,
  __resetPluginArtifactStoreForTests,
} from "../../packages/plugin-sandbox/src/registry/plugin-artifacts";

// ---------------------------------------------------------------------------
// Helpers de mock fetch
// ---------------------------------------------------------------------------

interface FetchCall {
  url: string;
  init: Record<string, unknown> & { headers: Record<string, string> };
}

type FetchHandler = (url: string, init: FetchCall["init"], calls: FetchCall[]) => Response | Promise<Response>;

function createMockFetch(handler: FetchHandler) {
  const calls: FetchCall[] = [];
  const impl = (async (url: unknown, init?: unknown) => {
    const call: FetchCall = { url: String(url), init: (init ?? {}) as FetchCall["init"] };
    calls.push(call);
    return handler(call.url, call.init, calls);
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const ALLOWED = ["api.allowed.test", "cdn.allowed.test"];

function policy(over: Record<string, unknown> = {}) {
  return {
    allowedHosts: ALLOWED,
    fetchImpl: (async () => new Response("ok")) as unknown as typeof fetch,
    ...over,
  } as Parameters<typeof safeSandboxFetch>[2];
}

// ---------------------------------------------------------------------------
// SEC-01 — safeSandboxFetch
// ---------------------------------------------------------------------------

describe("SEC-01: safeSandboxFetch (puente network:fetch endurecido)", () => {
  it("rechaza http:// aunque el host este en allowedHosts, sin llamar al fetch", async () => {
    const { impl, calls } = createMockFetch(() => new Response("ok"));
    await expect(
      safeSandboxFetch("http://api.allowed.test/x", undefined, policy({ fetchImpl: impl }))
    ).rejects.toMatchObject({ name: "SandboxFetchError", reason: "insecure_scheme" });
    expect(calls).toHaveLength(0);
  });

  it("rechaza file:, data:, credenciales embebidas y URLs malformadas", async () => {
    const cases: Array<[string, string]> = [
      ["file:///etc/passwd", "insecure_scheme"],
      ["data:text/plain,hola", "insecure_scheme"],
      ["ftp://api.allowed.test/", "insecure_scheme"],
      ["https://user:pass@api.allowed.test/", "url_has_credentials"],
      ["no-es-una-url", "invalid_url"],
      ["", "invalid_url"],
    ];
    for (const [url, reason] of cases) {
      await expect(safeSandboxFetch(url, undefined, policy())).rejects.toMatchObject({ reason });
    }
  });

  it.each([
    "https://127.0.0.1/admin",
    "https://127.8.8.8/",
    "https://169.254.169.254/latest/meta-data/",
    "https://10.0.0.5/",
    "https://172.16.0.9/",
    "https://192.168.1.1/",
    "https://100.64.0.1/",
    "https://0.0.0.0/",
    "https://[::1]/",
    "https://[::ffff:127.0.0.1]/",
    "https://[::ffff:169.254.169.254]/",
    "https://[fd00::1]/",
    "https://[fe80::1]/",
    "https://[ff02::1]/",
  ])("bloquea IP privada/bloqueada aunque este en allowedHosts: %s", async (url) => {
    const host = new URL(url).host; // forma normalizada (p.ej. [::ffff:7f00:1])
    const { impl, calls } = createMockFetch(() => new Response("no deberia llegar"));
    await expect(
      safeSandboxFetch(url, undefined, policy({ allowedHosts: [host], fetchImpl: impl }))
    ).rejects.toMatchObject({ reason: "private_address" });
    expect(calls).toHaveLength(0);
  });

  it("bloquea hostnames internos (localhost, sin punto, *.internal) aunque esten en allowedHosts", async () => {
    for (const [url, host] of [
      ["https://localhost/x", "localhost"],
      ["https://intranet/", "intranet"],
      ["https://db.internal/", "db.internal"],
    ] as const) {
      await expect(
        safeSandboxFetch(url, undefined, policy({ allowedHosts: [host] }))
      ).rejects.toMatchObject({ reason: "internal_hostname" });
    }
  });

  it("bloquea 302 hacia http://169.254.169.254/latest/meta-data/ sin seguir el salto", async () => {
    const { impl, calls } = createMockFetch((url) => {
      if (url.startsWith("https://api.allowed.test")) {
        return new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        });
      }
      return new Response("no deberia llegar aqui");
    });
    await expect(
      safeSandboxFetch("https://api.allowed.test/start", undefined, policy({ fetchImpl: impl }))
    ).rejects.toMatchObject({ reason: "insecure_scheme" });
    expect(calls).toHaveLength(1);
  });

  it("bloquea 302 hacia https://127.0.0.1/admin y hacia Location protocol-relative a IP privada", async () => {
    for (const location of ["https://127.0.0.1/admin", "//169.254.169.254/latest"]) {
      const { impl, calls } = createMockFetch((url) => {
        if (url.startsWith("https://api.allowed.test")) {
          return new Response(null, { status: 302, headers: { location } });
        }
        return new Response("no deberia llegar");
      });
      await expect(
        safeSandboxFetch("https://api.allowed.test/start", undefined, policy({ fetchImpl: impl }))
      ).rejects.toMatchObject({ reason: "private_address" });
      expect(calls).toHaveLength(1);
    }
  });

  it("bloquea 302 hacia otro host HTTPS fuera de allowedHosts", async () => {
    const { impl, calls } = createMockFetch((url) => {
      if (url.startsWith("https://api.allowed.test")) {
        return new Response(null, { status: 302, headers: { location: "https://fuera.example.net/secreto" } });
      }
      return new Response("no deberia llegar");
    });
    await expect(
      safeSandboxFetch("https://api.allowed.test/start", undefined, policy({ fetchImpl: impl }))
    ).rejects.toMatchObject({ reason: "host_not_allowed" });
    expect(calls).toHaveLength(1);
  });

  it("bloquea por exceso de redirecciones (> 3 saltos) dentro de hosts permitidos", async () => {
    const chain = [
      "https://api.allowed.test/h0",
      "https://cdn.allowed.test/h1",
      "https://api.allowed.test/h2",
      "https://cdn.allowed.test/h3",
      "https://api.allowed.test/h4",
    ];
    const { impl, calls } = createMockFetch((url) => {
      const idx = chain.indexOf(url);
      if (idx >= 0 && idx < chain.length - 1) {
        return new Response(null, { status: 302, headers: { location: chain[idx + 1]! } });
      }
      return new Response("final", { status: 200 });
    });
    await expect(
      safeSandboxFetch(chain[0]!, undefined, policy({ fetchImpl: impl }))
    ).rejects.toMatchObject({ reason: "redirect_limit_exceeded" });
    expect(calls).toHaveLength(4); // h0..h3 pedidos; el 4º salto ya no se sigue
  });

  it("bloquea respuesta con Content-Length por encima del tope sin leer el cuerpo", async () => {
    const { impl, calls } = createMockFetch(
      () => new Response(null, { status: 200, headers: { "content-length": String(DEFAULT_MAX_RESPONSE_BYTES + 1) } })
    );
    await expect(
      safeSandboxFetch("https://api.allowed.test/big", undefined, policy({ fetchImpl: impl }))
    ).rejects.toMatchObject({ reason: "response_too_large" });
    expect(calls).toHaveLength(1);
  });

  it("bloquea respuesta en streaming (chunked, sin Content-Length) que supera maxResponseBytes", async () => {
    const enc = new TextEncoder();
    const big = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode("a".repeat(700_000)));
        c.enqueue(enc.encode("b".repeat(700_000)));
        c.close();
      },
    });
    const { impl } = createMockFetch(() => new Response(big, { status: 200 }));
    await expect(
      safeSandboxFetch("https://api.allowed.test/big", undefined, policy({ fetchImpl: impl }))
    ).rejects.toMatchObject({ reason: "response_too_large" });
  });

  it("acepta una respuesta en streaming exactamente en el tope", async () => {
    const enc = new TextEncoder();
    const exact = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode("x".repeat(DEFAULT_MAX_RESPONSE_BYTES)));
        c.close();
      },
    });
    const { impl } = createMockFetch(() => new Response(exact, { status: 200 }));
    const body = await safeSandboxFetch("https://api.allowed.test/exact", undefined, policy({ fetchImpl: impl }));
    expect(body).toHaveLength(DEFAULT_MAX_RESPONSE_BYTES);
  });

  it("bloquea por timeout global (AbortSignal) cubriendo todo el ciclo", async () => {
    const impl = ((_url: unknown, init: { signal: AbortSignal }) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason));
      })) as unknown as typeof fetch;
    const start = Date.now();
    await expect(
      safeSandboxFetch("https://api.allowed.test/lento", undefined, policy({ fetchImpl: impl, timeoutMs: 60 }))
    ).rejects.toMatchObject({ reason: "timeout" });
    expect(Date.now() - start).toBeLessThan(3000);
  });

  it("caso feliz: https:// a host permitido devuelve el cuerpo", async () => {
    const { impl, calls } = createMockFetch(() => new Response('{"ok":true}', { status: 200 }));
    const body = await safeSandboxFetch("https://api.allowed.test/data", undefined, policy({ fetchImpl: impl }));
    expect(body).toBe('{"ok":true}');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.redirect).toBe("manual");
  });

  it("caso feliz: 302 valido a otro host permitido dentro de los limites se sigue", async () => {
    const { impl, calls } = createMockFetch((url) => {
      if (url === "https://api.allowed.test/data") {
        return new Response(null, { status: 302, headers: { location: "https://cdn.allowed.test/final" } });
      }
      if (url === "https://cdn.allowed.test/final") return new Response("final-body", { status: 200 });
      return new Response("inesperado", { status: 500 });
    });
    const body = await safeSandboxFetch("https://api.allowed.test/data", undefined, policy({ fetchImpl: impl }));
    expect(body).toBe("final-body");
    expect(calls.map((c) => c.url)).toEqual(["https://api.allowed.test/data", "https://cdn.allowed.test/final"]);
  });

  it("Location relativo (/v2/data) se resuelve contra la URL del salto anterior y se revalida", async () => {
    const { impl, calls } = createMockFetch((url) => {
      if (url === "https://api.allowed.test/v1/data") {
        return new Response(null, { status: 302, headers: { location: "/v2/data" } });
      }
      if (url === "https://api.allowed.test/v2/data") return new Response("v2", { status: 200 });
      return new Response("mal", { status: 500 });
    });
    const body = await safeSandboxFetch("https://api.allowed.test/v1/data", undefined, policy({ fetchImpl: impl }));
    expect(body).toBe("v2");
    expect(calls[1]!.url).toBe("https://api.allowed.test/v2/data");
  });

  it("204 No Content y respuestas sin body devuelven string vacio sin error", async () => {
    const impl204 = (async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
    await expect(safeSandboxFetch("https://api.allowed.test/empty", undefined, policy({ fetchImpl: impl204 }))).resolves.toBe("");
    const impl200null = (async () => new Response(null, { status: 200 })) as unknown as typeof fetch;
    await expect(safeSandboxFetch("https://api.allowed.test/empty2", undefined, policy({ fetchImpl: impl200null }))).resolves.toBe("");
  });

  it("sanitiza opciones: whitelist de method/headers/body e ignora campos peligrosos del plugin", async () => {
    const { impl, calls } = createMockFetch(() => new Response("ok"));
    const pluginSignal = AbortSignal.timeout(60_000);
    await safeSandboxFetch(
      "https://api.allowed.test/x",
      {
        method: "post",
        headers: {
          Host: "evil.test",
          Connection: "keep-alive",
          "Content-Length": "999",
          "Transfer-Encoding": "chunked",
          Authorization: "Bearer t",
          "X-Custom": "1",
        },
        body: "payload",
        redirect: "follow",
        credentials: "include",
        signal: pluginSignal,
        dispatcher: { evil: true },
        mode: "cors",
        cache: "no-store",
      },
      policy({ fetchImpl: impl })
    );
    const init = calls[0]!.init;
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(init.credentials).toBeUndefined();
    expect(init.mode).toBeUndefined();
    expect(init.dispatcher).toBeUndefined();
    expect(init.cache).toBeUndefined();
    expect(init.signal).not.toBe(pluginSignal);
    expect((init.signal as AbortSignal).aborted).toBe(false);
    const headers = init.headers as Record<string, string>;
    expect(headers.host).toBeUndefined();
    expect(headers.connection).toBeUndefined();
    expect(headers["content-length"]).toBeUndefined();
    expect(headers["transfer-encoding"]).toBeUndefined();
    expect(headers.authorization).toBe("Bearer t");
    expect(headers["x-custom"]).toBe("1");
    expect(init.body).toBe("payload");
  });

  it("rechaza body con GET/HEAD, body no-string, body > 256 KiB y metodo fuera de la whitelist", async () => {
    await expect(
      safeSandboxFetch("https://api.allowed.test/x", { method: "GET", body: "x" }, policy())
    ).rejects.toMatchObject({ reason: "body_not_allowed_for_method" });
    await expect(
      safeSandboxFetch("https://api.allowed.test/x", { method: "HEAD", body: "x" }, policy())
    ).rejects.toMatchObject({ reason: "body_not_allowed_for_method" });
    await expect(
      safeSandboxFetch("https://api.allowed.test/x", { method: "POST", body: { a: 1 } }, policy())
    ).rejects.toMatchObject({ reason: "body_must_be_string" });
    await expect(
      safeSandboxFetch("https://api.allowed.test/x", { method: "POST", body: "x".repeat(DEFAULT_MAX_BODY_BYTES + 1) }, policy())
    ).rejects.toMatchObject({ reason: "body_too_large" });
    await expect(
      safeSandboxFetch("https://api.allowed.test/x", { method: "TRACE" }, policy())
    ).rejects.toMatchObject({ reason: "method_not_allowed" });

    // Body exactamente en el tope (256 KiB) sí pasa.
    const { impl, calls } = createMockFetch(() => new Response("ok"));
    await safeSandboxFetch(
      "https://api.allowed.test/x",
      { method: "POST", body: "x".repeat(DEFAULT_MAX_BODY_BYTES) },
      policy({ fetchImpl: impl })
    );
    expect(String(calls[0]!.init.body)).toHaveLength(DEFAULT_MAX_BODY_BYTES);
  });

  it("en redirect a otro host permitido limpia body, authorization y cookie (deja el resto)", async () => {
    const { impl, calls } = createMockFetch((url) => {
      if (url === "https://api.allowed.test/login") {
        return new Response(null, { status: 302, headers: { location: "https://cdn.allowed.test/landing" } });
      }
      return new Response("ok", { status: 200 });
    });
    await safeSandboxFetch(
      "https://api.allowed.test/login",
      { method: "POST", body: "secreto", headers: { authorization: "Bearer t", cookie: "sesion=1", "x-ok": "si" } },
      policy({ fetchImpl: impl })
    );
    expect(calls).toHaveLength(2);
    const init2 = calls[1]!.init;
    expect(init2.body).toBeUndefined();
    expect(init2.headers.authorization).toBeUndefined();
    expect(init2.headers.cookie).toBeUndefined();
    expect(init2.headers["x-ok"]).toBe("si");
  });

  it("en 303 cambia el metodo a GET y limpia body y cabeceras sensibles", async () => {
    const { impl, calls } = createMockFetch((url) => {
      if (url === "https://api.allowed.test/form") {
        return new Response(null, { status: 303, headers: { location: "https://api.allowed.test/see-other" } });
      }
      return new Response("ok", { status: 200 });
    });
    await safeSandboxFetch(
      "https://api.allowed.test/form",
      { method: "POST", body: "datos", headers: { authorization: "Bearer t", cookie: "c=1" } },
      policy({ fetchImpl: impl })
    );
    expect(calls).toHaveLength(2);
    expect(calls[1]!.init.method).toBe("GET");
    expect(calls[1]!.init.body).toBeUndefined();
    expect(calls[1]!.init.headers.authorization).toBeUndefined();
    expect(calls[1]!.init.headers.cookie).toBeUndefined();
  });

  it("notifica violaciones de política via onPolicyViolation (telemetria deniedCapabilityAttempts)", async () => {
    const reasons: string[] = [];
    await expect(
      safeSandboxFetch("http://api.allowed.test/", undefined, policy({ onPolicyViolation: (r) => reasons.push(r) }))
    ).rejects.toBeInstanceOf(SandboxFetchError);
    expect(reasons).toEqual(["insecure_scheme"]);
  });

  // --- Observaciones de GLM 5.3 Flash sobre PR #232 (v1.3.1) ---

  it("GLM: rechaza cabeceras con CR/LF (inyeccion de cabeceras) con invalid_header", async () => {
    await expect(
      safeSandboxFetch("https://api.allowed.test/x", { headers: { "X-Evil": "a\r\nX-Injected: 1" } }, policy())
    ).rejects.toMatchObject({ reason: "invalid_header" });
    await expect(
      safeSandboxFetch("https://api.allowed.test/x", { headers: { "X-Evil": "a\nb" } }, policy())
    ).rejects.toMatchObject({ reason: "invalid_header" });
    await expect(
      safeSandboxFetch("https://api.allowed.test/x", { headers: { "X-\r\nEvil": "1" } }, policy())
    ).rejects.toMatchObject({ reason: "invalid_header" });
    // Un valor limpio sigue pasando.
    const { impl, calls } = createMockFetch(() => new Response("ok"));
    await safeSandboxFetch(
      "https://api.allowed.test/x",
      { headers: { "X-Ok": "valor limpio" } },
      policy({ fetchImpl: impl })
    );
    expect(calls[0]!.init.headers["x-ok"]).toBe("valor limpio");
  });

  it("GLM: bloquea Location protocol-relative a un host publico fuera de allowedHosts", async () => {
    const { impl, calls } = createMockFetch((url) => {
      if (url.startsWith("https://api.allowed.test")) {
        return new Response(null, {
          status: 302,
          headers: { location: "//otro-host-publico.example/path" },
        });
      }
      return new Response("no deberia llegar");
    });
    await expect(
      safeSandboxFetch("https://api.allowed.test/start", undefined, policy({ fetchImpl: impl }))
    ).rejects.toMatchObject({ reason: "host_not_allowed" });
    expect(calls).toHaveLength(1);
  });

  it("GLM: mide el body en bytes UTF-8 (multi-byte), no en chars UTF-16", async () => {
    // "é" = 2 bytes UTF-8: 131072 chars = 262144 bytes exactos.
    const exact = "é".repeat(DEFAULT_MAX_BODY_BYTES / 2);
    await expect(
      safeSandboxFetch("https://api.allowed.test/x", { method: "POST", body: `${exact}x` }, policy())
    ).rejects.toMatchObject({ reason: "body_too_large" });
    // Emoji (4 bytes UTF-8): 65537 x 4 = 262148 bytes > tope.
    await expect(
      safeSandboxFetch("https://api.allowed.test/x", { method: "POST", body: "😀".repeat(65537) }, policy())
    ).rejects.toMatchObject({ reason: "body_too_large" });
    const { impl, calls } = createMockFetch(() => new Response("ok"));
    await safeSandboxFetch("https://api.allowed.test/x", { method: "POST", body: exact }, policy({ fetchImpl: impl }));
    expect(calls[0]!.init.body).toBe(exact);
  });

  it("GLM: cancela el cuerpo de la respuesta 3xx intermedia antes de seguir el salto", async () => {
    let cancelCalled = 0;
    const { impl } = createMockFetch((url) => {
      if (url === "https://api.allowed.test/a") {
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode("ignorado"));
          },
          cancel() {
            cancelCalled++;
          },
        });
        return new Response(body, { status: 302, headers: { location: "https://cdn.allowed.test/b" } });
      }
      return new Response("final", { status: 200 });
    });
    const body = await safeSandboxFetch("https://api.allowed.test/a", undefined, policy({ fetchImpl: impl }));
    expect(body).toBe("final");
    expect(cancelCalled).toBe(1);
  });

  it("GLM: cancela el cuerpo de una 3xx rechazada (host_not_allowed y redirect_limit_exceeded)", async () => {
    // Rechazo por allowlist: la respuesta 3xx recibida se drena igual.
    let cancelHost = 0;
    const { impl: implHost } = createMockFetch(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(new TextEncoder().encode("x"));
            },
            cancel() {
              cancelHost++;
            },
          }),
          { status: 302, headers: { location: "https://fuera.example.net/x" } }
        )
    );
    await expect(
      safeSandboxFetch("https://api.allowed.test/a", undefined, policy({ fetchImpl: implHost }))
    ).rejects.toMatchObject({ reason: "host_not_allowed" });
    expect(cancelHost).toBe(1);

    // Rechazo por exceso de saltos: las 4 respuestas 3xx recibidas se drenan.
    let cancelLimit = 0;
    const { impl: implLimit } = createMockFetch((url) => {
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode("x"));
        },
        cancel() {
          cancelLimit++;
        },
      });
      return new Response(stream, { status: 302, headers: { location: `${url}x` } });
    });
    await expect(
      safeSandboxFetch("https://api.allowed.test/a", undefined, policy({ fetchImpl: implLimit }))
    ).rejects.toMatchObject({ reason: "redirect_limit_exceeded" });
    expect(cancelLimit).toBe(4);
  });

  it("GLM: aborta y cancela al rechazar por Content-Length excesivo", async () => {
    let canceled = 0;
    let seenSignal: AbortSignal | null = null;
    const impl = (async (_url: unknown, init: { signal: AbortSignal }) => {
      seenSignal = init.signal;
      return new Response(
        new ReadableStream<Uint8Array>({
          start() {
            /* cuerpo que nunca termina: debe cancelarse por Content-Length */
          },
          cancel() {
            canceled++;
          },
        }),
        { status: 200, headers: { "content-length": String(DEFAULT_MAX_RESPONSE_BYTES + 1) } }
      );
    }) as unknown as typeof fetch;

    await expect(
      safeSandboxFetch("https://api.allowed.test/big", undefined, policy({ fetchImpl: impl }))
    ).rejects.toMatchObject({ reason: "response_too_large" });
    expect(canceled).toBe(1);
    expect(seenSignal!.aborted).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// SEC-03 — BoundedIsolatePool
// ---------------------------------------------------------------------------

interface FakeIsolate {
  id: number;
  isDisposed: boolean;
  dispose(): void;
}

function makeIsolate(id: number): FakeIsolate {
  return {
    id,
    isDisposed: false,
    dispose() {
      this.isDisposed = true;
    },
  };
}

function makePool(over: Partial<ConstructorParameters<typeof BoundedIsolatePool<FakeIsolate>>[0]> = {}) {
  let nextId = 0;
  const created: FakeIsolate[] = [];
  const pool = new BoundedIsolatePool<FakeIsolate>({
    maxIsolates: 2,
    acquireTimeoutMs: 5000,
    createIsolate: () => {
      const iso = makeIsolate(++nextId);
      created.push(iso);
      return iso;
    },
    isDisposed: (i) => i.isDisposed,
    dispose: (i) => i.dispose(),
    ...over,
  });
  return { pool, created };
}

describe("SEC-03: BoundedIsolatePool (tope duro + cola FIFO acotada)", () => {
  it("con maxIsolates=2 y 4 adquisiciones concurrentes nunca se crean mas de 2 (peakLive=2) y los waiters reciben turno al liberar", async () => {
    let peakLive = 0;
    let pool!: BoundedIsolatePool<FakeIsolate>;
    let created = 0;
    pool = new BoundedIsolatePool<FakeIsolate>({
      maxIsolates: 2,
      createIsolate: () => {
        created++;
        peakLive = Math.max(peakLive, pool.stats.live);
        return makeIsolate(created);
      },
      isDisposed: (i) => i.isDisposed,
      dispose: (i) => i.dispose(),
    });

    const pending = [pool.acquire(), pool.acquire(), pool.acquire(), pool.acquire()];
    const a = await pending[0]!;
    const b = await pending[1]!;
    expect(created).toBe(2);
    expect(pool.stats).toMatchObject({ live: 2, queued: 2 });

    pool.release(a);
    pool.release(b);
    const c = await pending[2]!;
    const d = await pending[3]!;
    // Handover directo en orden FIFO: los waiters recibieron los isolates
    // liberados, no se creo ninguno nuevo.
    expect(c).toBe(a);
    expect(d).toBe(b);
    expect(created).toBe(2);
    expect(peakLive).toBe(2);

    pool.release(c);
    pool.release(d);
    expect(pool.stats).toMatchObject({ idle: 2, live: 2, max: 2, queued: 0 });
  });

  it("con maxIsolates=1 y acquireTimeoutMs=50, el acquire extra rechaza con code sandbox_busy sin fugar slots", async () => {
    const { pool, created } = makePool({ maxIsolates: 1, acquireTimeoutMs: 50 });
    const a = await pool.acquire();
    const err = await pool.acquire().then(
      () => null,
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(SandboxBusyError);
    expect((err as SandboxBusyError).code).toBe("sandbox_busy");
    expect(pool.stats).toMatchObject({ live: 1, queued: 0 });

    pool.release(a);
    expect(pool.stats).toMatchObject({ live: 1, idle: 1 });
    const again = await pool.acquire();
    expect(again).toBe(a); // reutiliza el idle; no crea otro
    expect(created).toHaveLength(1);
    expect(pool.stats.live).toBe(1);
    pool.release(again);
  });

  it("con la cola llena (maxQueueSize) rechaza inmediatamente con sandbox_busy", async () => {
    const { pool } = makePool({ maxIsolates: 1, maxQueueSize: 1, acquireTimeoutMs: 5000 });
    const a = await pool.acquire();
    const queued = pool.acquire(); // ocupa la unica plaza de la cola
    const err = await pool.acquire().then(
      () => null,
      (e: unknown) => e
    );
    expect((err as SandboxBusyError).code).toBe("sandbox_busy");
    pool.release(a);
    const b = await queued; // el waiter recibe el isolate liberado
    expect(b).toBe(a);
    expect(pool.stats.queued).toBe(0);
    pool.release(b);
  });

  it("un error durante createIsolate libera el cupo y despierta/descarta sin romper el pool", async () => {
    let shouldThrow = true;
    let n = 0;
    const pool = new BoundedIsolatePool<FakeIsolate>({
      maxIsolates: 1,
      createIsolate: () => {
        if (shouldThrow) {
          shouldThrow = false;
          throw new Error("fallo nativo de creacion");
        }
        return makeIsolate(++n);
      },
      isDisposed: (i) => i.isDisposed,
      dispose: (i) => i.dispose(),
    });
    await expect(pool.acquire()).rejects.toThrow("fallo nativo de creacion");
    expect(pool.stats.live).toBe(0);
    const iso = await pool.acquire();
    expect(iso.isDisposed).toBe(false);
    expect(pool.stats.live).toBe(1);
    pool.release(iso);
  });

  it("liberar un isolate descartado (disposed) entrega uno nuevo al siguiente waiter dentro del tope", async () => {
    const { pool, created } = makePool({ maxIsolates: 1, acquireTimeoutMs: 1000 });
    const a = await pool.acquire();
    const pending = pool.acquire(); // queda en cola (pool lleno)
    a.dispose(); // el isolate quedo roto
    pool.release(a); // isDisposed → liveCount-- y despierta al waiter con uno nuevo
    const b = await pending;
    expect(b).not.toBe(a);
    expect(b.isDisposed).toBe(false);
    expect(created).toHaveLength(2);
    expect(pool.stats.live).toBe(1);
    pool.release(b);
    expect(pool.stats).toMatchObject({ idle: 1, live: 1, queued: 0 });
  });

  it("un waiter que expira por timeout justo antes de release() se salta sin fugar liveCount", async () => {
    const { pool, created } = makePool({ maxIsolates: 1, acquireTimeoutMs: 30 });
    const a = await pool.acquire();
    await expect(pool.acquire()).rejects.toMatchObject({ code: "sandbox_busy" }); // expira
    expect(pool.stats.queued).toBe(0);
    pool.release(a); // no hay waiters activos → va a idle
    expect(pool.stats).toMatchObject({ live: 1, idle: 1, queued: 0 });
    const c = await pool.acquire();
    expect(c).toBe(a); // reutiliza el idle, no crea otro
    expect(created).toHaveLength(1);
    pool.release(c);
  });

  it("disposeAll rechaza los waiters pendientes con sandbox_busy y limpia el pool", async () => {
    const { pool } = makePool({ maxIsolates: 1, acquireTimeoutMs: 5000 });
    await pool.acquire();
    const pending = pool.acquire();
    pool.disposeAll();
    await expect(pending).rejects.toMatchObject({ code: "sandbox_busy" });
    expect(pool.stats).toMatchObject({ live: 0, idle: 0, queued: 0 });
  });

  it("rechaza configuracion invalida (maxIsolates < 1)", () => {
    expect(() => makePool({ maxIsolates: 0 })).toThrow(/maxIsolates/);
  });

  it("GLM: el segundo release() del mismo isolate es no-op y dos acquire() nunca reciben la misma instancia", async () => {
    const { pool } = makePool({ maxIsolates: 2 });
    const a = await pool.acquire();
    pool.release(a);
    pool.release(a); // doble release: no-op idempotente
    const b = await pool.acquire();
    const c = await pool.acquire();
    expect(b).toBe(a); // el primero reutiliza el idle
    expect(c).not.toBe(a); // el segundo crea uno nuevo: nunca la misma instancia dos veces
    expect(pool.stats).toMatchObject({ live: 2, idle: 0, queued: 0 });
    pool.release(b);
    pool.release(c);
    expect(pool.stats).toMatchObject({ idle: 2, live: 2, queued: 0 });
  });
});

// ---------------------------------------------------------------------------
// SEC-03 — integración: run.js mapea sandbox_busy a HTTP 503 + Retry-After
// ---------------------------------------------------------------------------

describe("SEC-03: POST /admin/api/plugins/run mapea sandbox_busy a 503", () => {
  beforeEach(() => {
    __resetPluginArtifactStoreForTests();
  });

  async function registerBusyPlugin() {
    const publisher = "did:apw:pub.example";
    const manifest = {
      name: "busy-plugin",
      version: "1.0.0",
      entry: "index.js",
      runtime: "javascript" as const,
      requestedCapabilities: [],
    };
    const artifacts = await createPluginArtifactStore({});
    await artifacts.put({
      publisher,
      name: manifest.name,
      version: manifest.version,
      code: new TextEncoder().encode("1;"),
      manifest,
    });
    const registryStore = await createPluginRegistryStore({});
    await registryStore.register({
      pluginId: manifest.name,
      displayName: "Busy",
      author: publisher,
      version: manifest.version,
      sourceType: "closed",
      requestedCapabilities: [],
      registeredAt: new Date().toISOString(),
      installedAt: new Date().toISOString(),
      active: true,
    });
  }

  function post(body: unknown, deps?: Record<string, unknown>) {
    const request = new Request("https://sitio.test/admin/api/plugins/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return onRequestPost(
      { request, env: {}, data: { user: { role: "admin" } } } as never,
      deps as never
    );
  }

  it("err.code === 'sandbox_busy' responde 503 { ok:false, error:'sandbox_busy' } con Retry-After: 2", async () => {
    await registerBusyPlugin();
    const registry = new AdapterRegistry();
    registry.register({
      providerName: "fake-busy",
      supportsWasm: false,
      isAvailable: async () => true,
      execute: async () => {
        throw new SandboxBusyError("sandbox_busy: cola de espera del pool llena (test)");
      },
    } as never);
    const permissionStore = { getGrantsFor: async () => [] };

    const res = await post(
      { plugin: "busy-plugin" },
      { adapterRegistry: registry, permissionStore, noFs: true }
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("2");
    const body = await res.json();
    expect(body).toMatchObject({ ok: false, error: "sandbox_busy" });
  });

  it("otros errores del sandbox siguen propagando (no se enmascaran como 503)", async () => {
    await registerBusyPlugin();
    const registry = new AdapterRegistry();
    registry.register({
      providerName: "fake-boom",
      supportsWasm: false,
      isAvailable: async () => true,
      execute: async () => {
        throw new Error("fallo inesperado del adaptador");
      },
    } as never);
    const permissionStore = { getGrantsFor: async () => [] };

    await expect(
      post({ plugin: "busy-plugin" }, { adapterRegistry: registry, permissionStore, noFs: true })
    ).rejects.toThrow("fallo inesperado del adaptador");
  });
});

// ---------------------------------------------------------------------------
// Guarda: el modulo del adaptador sigue importando sin binding nativo y el
// check de version vulnerable (GHSA-864f-rcv7-6rh4) sigue activo.
// ---------------------------------------------------------------------------

describe("node-isolated-vm: import sin binding nativo y check de version", () => {
  it("carga el modulo sin isolated-vm instalado y rechaza versiones vulnerables", async () => {
    const mod = await import("../../packages/plugin-sandbox/src/adapters/node-isolated-vm");
    expect(() => new mod.NodeIsolatedVmAdapter({ installedVersion: "7.0.0" })).toThrow(/GHSA-864f-rcv7-6rh4/);
    expect(() => new mod.NodeIsolatedVmAdapter({ installedVersion: "6.1.0" })).toThrow(/GHSA-864f-rcv7-6rh4/);
    const ok = new mod.NodeIsolatedVmAdapter({ installedVersion: "7.0.1", poolMaxIsolates: 2 });
    expect(ok.poolStats).toBeNull();
    expect(ok.providerName).toBe("node-isolated-vm");
  });
});
