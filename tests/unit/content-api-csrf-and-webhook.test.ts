// v0.13.0 — Content API v1: CSRF en mutaciones autenticadas por cookie y
// filtro de draft en el webhook "publish".
//
// Dos vectores cerrados:
//   1. Una cookie de sesion viaja sola en un POST cross-site. La mutacion debe
//      exigir el mismo chequeo de origen que el panel (/admin) y fallar cerrado
//      con 403. Un `Authorization: Bearer pk_live_...` no es CSRF-able.
//   2. Un alta en `draft` despachaba el webhook "publish": los suscriptores
//      recibian como publicado algo que nadie puede ver.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionStore } from "@portaless/auth/store-factory";

const webhookDispatch = vi.hoisted(() => ({ calls: [] as Array<{ event: string; payload: unknown }> }));

vi.mock("../../functions/_shared/webhooks.js", () => ({
  dispatchWebhookEventInBackground: (_context: unknown, _env: unknown, event: string, payload: unknown) => {
    webhookDispatch.calls.push({ event, payload });
  },
}));

import { onRequestPost } from "../../functions/api/v1/content/index.js";
import { createApiKeyRecord, createApiKeysStore } from "../../functions/_shared/api-keys.js";
import { SESSION_COOKIE_NAME } from "../../functions/_shared/api-auth.js";

const ORIGIN = "https://nodo.example";

let dir: string;
let env: Record<string, unknown>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "portaless-content-csrf-"));
  env = {
    PORTALESS_SQLITE_PATH: join(dir, "portaless.db"),
    PORTALESS_PUBLIC_URL: ORIGIN,
  };
  webhookDispatch.calls.length = 0;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const PAYLOAD = {
  slug: "hola-mundo",
  title: "Hola mundo",
  description: "",
  body: "cuerpo",
  status: "published",
  lang: "es",
  pubDate: "2026-12-05T00:00:00.000Z",
};

async function sessionToken(username = "ana", role = "admin"): Promise<string> {
  const store = await createSessionStore(env as never);
  const session = await store.create(username, role);
  store.db?.close?.();
  return session.token;
}

function postRequest({ cookie, bearer, origin, fetchSite, body = PAYLOAD }: {
  cookie?: string;
  bearer?: string;
  origin?: string;
  fetchSite?: string;
  body?: Record<string, unknown>;
}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cookie) headers.cookie = `${SESSION_COOKIE_NAME}=${cookie}`;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  if (origin) headers.origin = origin;
  if (fetchSite) headers["sec-fetch-site"] = fetchSite;
  return new Request(`${ORIGIN}/api/v1/content`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("Content API v1: CSRF en mutaciones con cookie de sesion", () => {
  it("rechaza 403 una mutacion con cookie desde un origen no confiable", async () => {
    const token = await sessionToken();
    for (const headers of [
      { cookie: token, origin: "https://attacker.example" },
      { cookie: token, fetchSite: "cross-site", origin: ORIGIN },
      { cookie: token, origin: `${ORIGIN}.evil.example` },
    ]) {
      const response = await onRequestPost({ request: postRequest(headers), env } as never);
      expect(response.status, JSON.stringify(headers)).toBe(403);
      expect((await response.json()).error).toBe("invalid_request_origin");
    }
    // Nada se creo ni se despacho.
    expect(webhookDispatch.calls).toHaveLength(0);
  });

  it("rechaza 403 una mutacion con cookie sin Origin ni Referer (fail-closed)", async () => {
    const token = await sessionToken();
    const response = await onRequestPost({ request: postRequest({ cookie: token }), env } as never);
    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe("invalid_request_origin");
  });

  it("acepta la mutacion con cookie desde el origen publico configurado", async () => {
    const token = await sessionToken();
    const response = await onRequestPost({
      request: postRequest({ cookie: token, origin: ORIGIN }),
      env,
    } as never);
    expect(response.status).toBe(201);
    expect((await response.json()).slug).toBe("hola-mundo");
  });

  it("una API key Bearer no exige Origin (no es CSRF-able) y sigue creando", async () => {
    const store = await createApiKeysStore(env as never);
    const created = await createApiKeyRecord(store, { name: "CI", scopes: ["content:write"] });
    store.db?.close?.();
    expect(created.ok).toBe(true);
    const response = await onRequestPost({
      request: postRequest({ bearer: created.token as string }),
      env,
    } as never);
    expect(response.status).toBe(201);
  });
});

describe("Content API v1: el webhook publish solo sale para publicaciones publicadas", () => {
  async function createWith(bearer: string, body: Record<string, unknown>) {
    return onRequestPost({ request: postRequest({ bearer, body }), env } as never);
  }

  async function bearerToken(): Promise<string> {
    const store = await createApiKeysStore(env as never);
    const created = await createApiKeyRecord(store, { name: "CI", scopes: ["content:write"] });
    store.db?.close?.();
    return created.token as string;
  }

  it("no despacha publish cuando la publicacion nace en draft", async () => {
    const token = await bearerToken();
    const response = await createWith(token, { ...PAYLOAD, slug: "borrador", status: "draft" });
    expect(response.status).toBe(201);
    expect((await response.json()).status).toBe("draft");
    expect(webhookDispatch.calls).toHaveLength(0);
  });

  it("despacha publish cuando la publicacion nace publicada", async () => {
    const token = await bearerToken();
    const response = await createWith(token, { ...PAYLOAD, slug: "publicada", status: "published" });
    expect(response.status).toBe(201);
    expect(webhookDispatch.calls).toHaveLength(1);
    expect(webhookDispatch.calls[0].event).toBe("publish");
    expect(webhookDispatch.calls[0].payload).toMatchObject({ slug: "publicada", status: "published" });
  });
});
