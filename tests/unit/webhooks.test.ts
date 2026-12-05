// v0.11.0 — webhooks salientes firmados (HMAC-SHA256) con proteccion anti-SSRF,
// reintentos acotados y trazabilidad en webhook_deliveries.
//
// Todo corre sobre SQLite real (archivo temporal); no hay red: el `fetch` se
// inyecta para simular entregas correctas, 5xx y timeouts.

import { afterEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  WEBHOOK_EVENTS,
  WEBHOOK_MAX_ATTEMPTS,
  WebhookUrlError,
  assertDeliverableWebhookUrl,
  canSealWebhookSecrets,
  computeWebhookSignature,
  createWebhooksStore,
  dispatchWebhookEvent,
  formatWebhookSignature,
  isValidWebhookEvent,
  openWebhookSecret,
  sealWebhookSecret,
  verifyWebhookSignature,
} from "../../functions/_shared/webhooks.js";

/**
 * Llaves de prueba generadas en tiempo de ejecucion: son efimeras y no se
 * parecen a una credencial real (asi el escaneo de secretos del CI no las
 * reporta como fuga).
 */
const SEAL_KEY = randomBytes(32).toString("hex");
const freshSecret = () => randomBytes(18).toString("hex");

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

function tempEnv(extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "portaless-webhooks-"));
  cleanup.push(dir);
  return {
    PORTALESS_SQLITE_PATH: join(dir, "portaless.db"),
    PORTALESS_WEBHOOK_SECRET_KEY: SEAL_KEY,
    PORTALESS_WEBHOOK_RETRY_DELAY_MS: "1",
    ...extra,
  } as Record<string, any>;
}

/** Crea un webhook suscrito a `events` y devuelve id + secreto en claro. */
async function createWebhook(env: any, url: string, events = ["publish"]) {
  const store = await createWebhooksStore(env);
  const secret = freshSecret();
  const sealed = await sealWebhookSecret(env, secret);
  const created = await store.create({
    id: `wh_${Math.random().toString(16).slice(2, 10)}`,
    url,
    secretEnc: sealed.secretEnc,
    secretIv: sealed.secretIv,
    events,
    enabled: true,
    createdBy: "tester",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  return { created, secret, store };
}

describe("webhooks: firma HMAC-SHA256", () => {
  it("la firma es sha256=<64 hex> sobre `${timestamp}.${rawBody}` y verifica", () => {
    const secret = freshSecret();
    const timestamp = 1_700_000_000;
    const rawBody = JSON.stringify({ event: "publish", data: { slug: "hola" } });

    const signature = formatWebhookSignature(secret, timestamp, rawBody);
    expect(signature).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(signature).toBe(`sha256=${computeWebhookSignature(secret, timestamp, rawBody)}`);

    expect(
      verifyWebhookSignature({ secret, timestamp, rawBody, signature, now: timestamp * 1000 })
    ).toBe(true);
  });

  it("un solo byte alterado del cuerpo invalida la firma", () => {
    const secret = freshSecret();
    const timestamp = 1_700_000_000;
    const rawBody = JSON.stringify({ event: "publish", data: { slug: "hola" } });
    const signature = formatWebhookSignature(secret, timestamp, rawBody);

    const tampered = rawBody.replace("hola", "holb");
    expect(tampered).not.toBe(rawBody);
    expect(
      verifyWebhookSignature({ secret, timestamp, rawBody: tampered, signature, now: timestamp * 1000 })
    ).toBe(false);
  });

  it("rechaza firma malformada, secreto distinto y timestamp fuera de tolerancia", () => {
    const timestamp = 1_700_000_000;
    const rawBody = "{}";
    const secretA = freshSecret();
    const secretB = freshSecret();
    const signature = formatWebhookSignature(secretA, timestamp, rawBody);

    expect(verifyWebhookSignature({ secret: secretA, timestamp, rawBody, signature: "sha256=zz", now: timestamp * 1000 })).toBe(false);
    expect(verifyWebhookSignature({ secret: secretB, timestamp, rawBody, signature, now: timestamp * 1000 })).toBe(false);
    expect(
      verifyWebhookSignature({ secret: "secreto-a", timestamp, rawBody, signature, now: (timestamp + 3600) * 1000 })
    ).toBe(false);
    // tolerancia 0 desactiva el chequeo de reloj pero no el HMAC
    expect(
      verifyWebhookSignature({ secret: secretA, timestamp, rawBody, signature, toleranceSeconds: 0, now: 0 })
    ).toBe(true);
  });
});

describe("webhooks: proteccion anti-SSRF", () => {
  it("acepta solo https:// publico", () => {
    expect(assertDeliverableWebhookUrl("https://example.com/hook")).toBe("https://example.com/hook");
    expect(assertDeliverableWebhookUrl("https://sub.example.org:8443/a?b=1")).toContain("sub.example.org");
  });

  it("bloquea loopback, redes privadas, link-local, metadata cloud e IPv6 interno", () => {
    const blocked = [
      "https://127.0.0.1/hook",
      "https://127.10.20.30/hook",
      "https://10.0.0.1/hook",
      "https://172.16.5.4/hook",
      "https://192.168.1.10/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://100.64.0.1/hook",
      "https://[::1]/hook",
      "https://[fc00::1]/hook",
      "https://[fe80::1]/hook",
      "https://[::ffff:127.0.0.1]/hook",
      "https://localhost/hook",
      "https://api.localhost/hook",
      "https://printer.local/hook",
      "https://metadata.google.internal/hook",
      "https://intranet/hook",
    ];
    for (const url of blocked) {
      expect(() => assertDeliverableWebhookUrl(url), url).toThrow(WebhookUrlError);
    }
  });

  it("bloquea los bypasses: punto final, IPv4-compatible y NAT64", () => {
    const blocked = [
      // punto final DNS: mismo host que localhost/metadata
      "https://localhost./hook",
      "https://localhost.../hook",
      "https://metadata.google.internal./hook",
      "https://intranet./hook",
      "https://printer.local./hook",
      // IPv4-compatible ::/96 (WHATWG lo normaliza a grupos hex)
      "https://[::127.0.0.1]/hook",
      "https://[::7f00:1]/hook",
      "https://[::a00:1]/hook",
      "https://[::169.254.169.254]/hook",
      // NAT64 64:ff9b::/96 y 64:ff9b:1::/48
      "https://[64:ff9b::7f00:1]/hook",
      "https://[64:ff9b::169.254.169.254]/hook",
      "https://[64:ff9b::a9fe:a9fe]/hook",
      "https://[64:ff9b:1::7f00:1]/hook",
    ];
    for (const url of blocked) {
      expect(() => assertDeliverableWebhookUrl(url), url).toThrow(WebhookUrlError);
    }
  });

  it("sigue aceptando hosts y literales IPv6 publicos legitimos", () => {
    const allowed = [
      "https://example.com/hook",
      "https://metadata.example.com/hook",
      "https://localhost.example.com/hook",
      "https://[2001:4860:4860::8888]/hook",
      "https://[2606:4700:4700::1111]/hook",
      "https://[64:ff9b::808:808]/hook",
    ];
    for (const url of allowed) {
      expect(() => assertDeliverableWebhookUrl(url), url).not.toThrow();
    }
  });

  it("rechaza esquemas distintos de https, credenciales en la URL y URLs invalidas", () => {
    for (const url of [
      "http://example.com/hook",
      "ftp://example.com/hook",
      "file:///etc/passwd",
      "https://user:pass@example.com/hook",
      "",
      "   ",
      "no-es-una-url",
    ]) {
      expect(() => assertDeliverableWebhookUrl(url), url).toThrow(WebhookUrlError);
    }
  });

  it("el override explicito de test permite http y hosts privados", () => {
    expect(assertDeliverableWebhookUrl("http://127.0.0.1:9999/hook", { allowInsecure: true })).toBe(
      "http://127.0.0.1:9999/hook"
    );
    expect(() => assertDeliverableWebhookUrl("http://127.0.0.1:9999/hook")).toThrow(WebhookUrlError);
  });

  it("un evento desconocido es fail-closed y no despacha nada", async () => {
    const env = tempEnv();
    await createWebhook(env, "https://example.com/hook");
    let calls = 0;
    const result = await dispatchWebhookEvent(env, {
      event: "delete-everything",
      payload: {},
      fetchImpl: async () => {
        calls += 1;
        return new Response("", { status: 200 });
      },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("unknown_event");
    expect(result.deliveries).toEqual([]);
    expect(calls).toBe(0);
    expect(isValidWebhookEvent("delete-everything")).toBe(false);
    expect(WEBHOOK_EVENTS).toEqual(["publish", "update", "vote", "webmention"]);
  });
});

describe("webhooks: sello del secreto en reposo", () => {
  it("el secreto se sella con AES-256-GCM y no queda en claro", async () => {
    const env = tempEnv();
    const secret = freshSecret();
    const sealed = await sealWebhookSecret(env, secret);
    expect(sealed.secretEnc).not.toContain(secret);
    expect(sealed.secretIv.length).toBeGreaterThan(10);
    expect(await openWebhookSecret(env, sealed.secretEnc, sealed.secretIv)).toBe(secret);
  });

  it("sin PORTALESS_WEBHOOK_SECRET_KEY el alta falla cerrada", async () => {
    const env = tempEnv({ PORTALESS_WEBHOOK_SECRET_KEY: undefined });
    expect(canSealWebhookSecrets(env)).toBe(false);
    await expect(sealWebhookSecret(env, "secreto-de-firma-super-secreto")).rejects.toThrow(
      "webhook_secret_key_not_configured"
    );
    expect(await openWebhookSecret(env, "abc", "def")).toBeNull();
  });
});

describe("webhooks: despacho, reintentos y trazabilidad", () => {
  it("entrega correcta: firma valida, cabeceras completas y delivery registrada", async () => {
    const env = tempEnv();
    const { created, secret } = await createWebhook(env, "https://example.com/hook", ["publish"]);

    const seen: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const result = await dispatchWebhookEvent(env, {
      event: "publish",
      payload: { slug: "hola-mundo", title: "Hola" },
      fetchImpl: async (url: string, init: any) => {
        seen.push({ url, headers: init.headers, body: init.body });
        return new Response("", { status: 200 });
      },
    });

    expect(result.ok).toBe(true);
    expect(result.deliveries).toHaveLength(1);
    expect(result.deliveries[0]).toMatchObject({ ok: true, attempts: 1, statusCode: 200 });

    expect(seen).toHaveLength(1);
    const { headers, body } = seen[0];
    expect(headers["x-portaless-event"]).toBe("publish");
    expect(headers["x-portaless-timestamp"]).toMatch(/^\d+$/);
    expect(headers["x-portaless-delivery"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(
      verifyWebhookSignature({
        secret,
        timestamp: headers["x-portaless-timestamp"],
        rawBody: body,
        signature: headers["x-portaless-signature-256"],
      })
    ).toBe(true);

    const store = await createWebhooksStore(env);
    const deliveries = await store.listDeliveries(created.id);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ event: "publish", status_code: 200, attempts: 1, error_code: null });
    expect(deliveries[0].delivered_at).toBeTruthy();
  });

  it("un 5xx se reintenta hasta el tope y deja el error_code final", async () => {
    const env = tempEnv();
    const { created } = await createWebhook(env, "https://example.com/hook", ["update"]);

    let calls = 0;
    const result = await dispatchWebhookEvent(env, {
      event: "update",
      payload: { slug: "x" },
      fetchImpl: async () => {
        calls += 1;
        return new Response("", { status: 503 });
      },
    });

    expect(calls).toBe(WEBHOOK_MAX_ATTEMPTS);
    expect(result.ok).toBe(false);
    expect(result.deliveries[0]).toMatchObject({ ok: false, attempts: WEBHOOK_MAX_ATTEMPTS, statusCode: 503 });

    const store = await createWebhooksStore(env);
    const deliveries = await store.listDeliveries(created.id);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ status_code: 503, attempts: WEBHOOK_MAX_ATTEMPTS, error_code: "http_503" });
  });

  it("un 4xx no se reintenta (solo 5xx/timeout/red)", async () => {
    const env = tempEnv();
    const { created } = await createWebhook(env, "https://example.com/hook", ["vote"]);

    let calls = 0;
    await dispatchWebhookEvent(env, {
      event: "vote",
      payload: { target: "/blog/x/" },
      fetchImpl: async () => {
        calls += 1;
        return new Response("", { status: 400 });
      },
    });
    expect(calls).toBe(1);

    const store = await createWebhooksStore(env);
    const [delivery] = await store.listDeliveries(created.id);
    expect(delivery).toMatchObject({ status_code: 400, attempts: 1, error_code: "http_400" });
  });

  it("un timeout se reintenta y queda registrado como error_code=timeout", async () => {
    const env = tempEnv({ PORTALESS_WEBHOOK_MAX_ATTEMPTS: "2" });
    const { created } = await createWebhook(env, "https://example.com/hook", ["webmention"]);

    let calls = 0;
    const result = await dispatchWebhookEvent(env, {
      event: "webmention",
      payload: { source: "https://a.example/x" },
      fetchImpl: async () => {
        calls += 1;
        const error = new Error("aborted");
        error.name = "AbortError";
        throw error;
      },
    });

    expect(calls).toBe(2);
    expect(result.deliveries[0]).toMatchObject({ ok: false, attempts: 2, errorCode: "timeout" });

    const store = await createWebhooksStore(env);
    const [delivery] = await store.listDeliveries(created.id);
    expect(delivery).toMatchObject({ error_code: "timeout", attempts: 2, delivered_at: null });
  });

  it("solo despacha a los webhooks habilitados que suscriben el evento", async () => {
    const env = tempEnv();
    const { created: publishOnly } = await createWebhook(env, "https://one.example.com/hook", ["publish"]);
    const { created: disabled } = await createWebhook(env, "https://two.example.com/hook", ["vote"]);
    const store = await createWebhooksStore(env);
    await store.update(disabled.id, { enabled: false });

    const urls: string[] = [];
    const result = await dispatchWebhookEvent(env, {
      event: "publish",
      payload: { slug: "solo-publish" },
      fetchImpl: async (url: string) => {
        urls.push(url);
        return new Response("", { status: 200 });
      },
    });

    expect(urls).toEqual(["https://one.example.com/hook"]);
    expect(result.deliveries).toHaveLength(1);
    expect(result.deliveries[0].webhookId).toBe(publishOnly.id);
  });

  it("una URL que pasa a ser privada se bloquea antes de despachar", async () => {
    const env = tempEnv();
    const store = await createWebhooksStore(env);
    const sealed = await sealWebhookSecret(env, freshSecret());
    // Alta directa en el store saltandose la guarda (simula un dato historico).
    const created = await store.create({
      id: "wh_private",
      url: "https://10.0.0.5/internal",
      secretEnc: sealed.secretEnc,
      secretIv: sealed.secretIv,
      events: ["publish"],
      enabled: true,
      createdBy: "tester",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    let calls = 0;
    const result = await dispatchWebhookEvent(env, {
      event: "publish",
      payload: {},
      fetchImpl: async () => {
        calls += 1;
        return new Response("", { status: 200 });
      },
    });

    expect(calls).toBe(0);
    expect(result.deliveries[0]).toMatchObject({ ok: false, attempts: 0, errorCode: "private_address" });
    const [delivery] = await store.listDeliveries(created.id);
    expect(delivery).toMatchObject({ error_code: "private_address", attempts: 0 });
  });

  it("sin persistencia configurada responde not_configured (nodo estatico)", async () => {
    const result = await dispatchWebhookEvent({}, { event: "publish", payload: {} });
    expect(result).toMatchObject({ ok: false, error: "not_configured" });
  });
});
