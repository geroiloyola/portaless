// v0.12.0 — Inbox ActivityPub (/ap/inbox): HTTP Signatures, Digest, ventana
// temporal, anti-SSRF, idempotencia, limites y los 4 tipos de actividad.
//
// Todas las claves (RSA y Ed25519) se generan en tiempo de ejecucion con
// node:crypto: no hay PEMs ni tokens estaticos que puedan parecer un secreto
// filtrado en el diff.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ed25519JwkToMultibase } from "../../src/lib/activitypub.ts";

// El firmante del nodo se resuelve via createSiteIdentityStore: se controla por
// test con un estado hoisted (mismo patron que el resto de la suite).
const signerState = vi.hoisted(() => ({ store: null as any }));

vi.mock("@portaless/trust-storage-adapters", () => ({
  createSiteIdentityStore: async () => signerState.store,
}));
import { createApInboxStore } from "../../functions/_shared/ap-inbox-store.js";
import { onRequestGet, onRequestPost, sanitizeIncomingNote, sanitizeIncomingText } from "../../functions/ap/inbox.js";

const ORIGIN = "https://nodo.example";
const ACTOR_URL = `${ORIGIN}/ap/actor`;
const INBOX_URL = `${ORIGIN}/ap/inbox`;
const REMOTE_ACTOR = "https://remote.example/ap/actor";
const REMOTE_KEY_ID = `${REMOTE_ACTOR}#main-key`;
const REMOTE_INBOX = "https://remote.example/ap/inbox";

// --- claves efimeras -------------------------------------------------------

function rsaFixture() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateDer: privateKey.export({ type: "pkcs8", format: "der" }),
  };
}

function ed25519Fixture() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" });
  return {
    publicJwk: jwk,
    multibase: ed25519JwkToMultibase(jwk),
    privateDer: privateKey.export({ type: "pkcs8", format: "der" }),
  };
}

async function rsaSigner(der) {
  return crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
}

async function ed25519Signer(der) {
  return crypto.subtle.importKey("pkcs8", der, { name: "Ed25519" }, false, ["sign"]);
}

/** Firma un POST al inbox local con la cadena canonica de HTTP Signatures. */
async function signedInboxRequest({ activity, privateKey, keyId, algorithm, bodyOverride, dateOverride }) {
  const body = bodyOverride ?? JSON.stringify(activity);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
  const digestHeader = `SHA-256=${Buffer.from(digest).toString("base64")}`;
  const dateHeader = dateOverride ?? new Date().toUTCString();

  const signingString = [
    "(request-target): post /ap/inbox",
    `host: nodo.example`,
    `date: ${dateHeader}`,
    `digest: ${digestHeader}`,
  ].join("\n");

  const signAlgorithm = algorithm === "ed25519" ? { name: "Ed25519" } : { name: "RSASSA-PKCS1-v1_5" };
  const signature = new Uint8Array(
    await crypto.subtle.sign(signAlgorithm, privateKey, new TextEncoder().encode(signingString))
  );

  return new Request(INBOX_URL, {
    method: "POST",
    headers: {
      host: "nodo.example",
      "content-type": "application/activity+json",
      date: dateHeader,
      digest: digestHeader,
      signature: `keyId="${keyId}",algorithm="${algorithm}",headers="(request-target) host date digest",signature="${Buffer.from(
        signature
      ).toString("base64")}"`,
    },
    body,
  });
}

// --- estado de prueba ------------------------------------------------------

let dir;
let env;
let store;
let remoteActorDoc;
let rsa;
let deliveries;
const pending = [];

function makeEnv(extra = {}) {
  return {
    PORTALESS_SQLITE_PATH: join(dir, "portaless.db"),
    __apFetch: vi.fn(async (url, init) => {
      const target = String(url);
      if (init?.method === "POST") {
        deliveries.push({ url: target, headers: init.headers, body: init.body });
        return new Response("", { status: 202 });
      }
      if (target.startsWith(REMOTE_ACTOR)) {
        return new Response(JSON.stringify(remoteActorDoc), {
          status: 200,
          headers: { "content-type": "application/activity+json" },
        });
      }
      return new Response("not found", { status: 404 });
    }),
    ...extra,
  };
}

function contextWith(request, extra = {}) {
  return {
    request,
    env,
    waitUntil: (promise) => {
      pending.push(Promise.resolve(promise));
    },
    ...extra,
  };
}

/** Espera las tareas encoladas con waitUntil (entregas en segundo plano). */
async function flushPending() {
  while (pending.length) {
    await Promise.all(pending.splice(0, pending.length));
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "portaless-ap-inbox-"));
  deliveries = [];
  rsa = rsaFixture();
  remoteActorDoc = {
    "@context": "https://www.w3.org/ns/activitystreams",
    id: REMOTE_ACTOR,
    type: "Person",
    preferredUsername: "remoto",
    inbox: REMOTE_INBOX,
    endpoints: { sharedInbox: "https://remote.example/ap/shared-inbox" },
    publicKey: {
      id: REMOTE_KEY_ID,
      owner: REMOTE_ACTOR,
      publicKeyPem: rsa.publicPem,
    },
  };
  env = makeEnv();
  store = null;
  signerState.store = null;
  pending.length = 0;
});

afterEach(async () => {
  store?.db?.close?.();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function getStore() {
  if (!store) store = await createApInboxStore(env);
  return store;
}

function followActivity(overrides = {}) {
  return {
    "@context": "https://www.w3.org/ns/activitystreams",
    id: `${REMOTE_ACTOR}#follows/${randomUUID()}`,
    type: "Follow",
    actor: REMOTE_ACTOR,
    object: ACTOR_URL,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------

describe("inbox: admision fail-closed", () => {
  it("rechaza Content-Type que no es ActivityPub", async () => {
    const request = new Request(INBOX_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const response = await onRequestPost(contextWith(request));
    expect(response.status).toBe(415);
    expect((await response.json()).error).toBe("unsupported_media_type");
  });

  it("rechaza sin cabecera Signature (401)", async () => {
    const request = new Request(INBOX_URL, {
      method: "POST",
      headers: { "content-type": "application/activity+json", date: new Date().toUTCString() },
      body: JSON.stringify(followActivity()),
    });
    const response = await onRequestPost(contextWith(request));
    expect(response.status).toBe(401);
    expect((await response.json()).error).toBe("missing_signature");
  });

  it("rechaza una firma que no cubre (request-target) host date digest", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    const body = JSON.stringify(followActivity());
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
    const dateHeader = new Date().toUTCString();
    const signingString = [
      "(request-target): post /ap/inbox",
      `host: nodo.example`,
      `date: ${dateHeader}`,
    ].join("\n");
    const signature = new Uint8Array(
      await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, privateKey, new TextEncoder().encode(signingString))
    );
    const request = new Request(INBOX_URL, {
      method: "POST",
      headers: {
        host: "nodo.example",
        "content-type": "application/activity+json",
        date: dateHeader,
        digest: `SHA-256=${Buffer.from(digest).toString("base64")}`,
        signature: `keyId="${REMOTE_KEY_ID}",algorithm="rsa-sha256",headers="(request-target) host date",signature="${Buffer.from(
          signature
        ).toString("base64")}"`,
      },
      body,
    });
    const response = await onRequestPost(contextWith(request));
    expect(response.status).toBe(401);
    expect((await response.json()).error).toBe("signature_missing_headers");
  });

  it("rechaza una firma invalida (1 byte alterado del cuerpo)", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    const activity = followActivity();
    const signed = await signedInboxRequest({
      activity,
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "rsa-sha256",
    });
    // Se firma el cuerpo original y se envia otro distinto con el mismo Digest.
    const tampered = new Request(INBOX_URL, {
      method: "POST",
      headers: signed.headers,
      body: JSON.stringify({ ...activity, object: `${ACTOR_URL}x` }),
    });
    const response = await onRequestPost(contextWith(tampered));
    expect(response.status).toBe(401);
    expect((await response.json()).error).toBe("digest_mismatch");
  });

  it("rechaza una firma que no verifica aunque el Digest sea correcto", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    const activity = followActivity();
    const signed = await signedInboxRequest({
      activity,
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "rsa-sha256",
    });
    const body = await signed.text();
    const otherActivity = JSON.stringify({ ...activity, object: `${ACTOR_URL}?otro=1` });
    // Digest recalculado sobre el cuerpo nuevo, firma vieja: debe fallar.
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(otherActivity)));
    const headers = new Headers(signed.headers);
    headers.set("digest", `SHA-256=${Buffer.from(digest).toString("base64")}`);
    const request = new Request(INBOX_URL, { method: "POST", headers, body: otherActivity });
    expect(body.length).toBeGreaterThan(0);
    const response = await onRequestPost(contextWith(request));
    expect(response.status).toBe(401);
    expect((await response.json()).error).toBe("signature_invalid");
  });

  it("rechaza un Date fuera de la ventana de 300 s", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    const stale = new Date(Date.now() - 10 * 60 * 1000).toUTCString();
    const request = await signedInboxRequest({
      activity: followActivity(),
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "rsa-sha256",
      dateOverride: stale,
    });
    const response = await onRequestPost(contextWith(request));
    expect(response.status).toBe(401);
    expect((await response.json()).error).toBe("stale_date");
  });

  it("bloquea keyId que apunta a loopback o a metadata cloud (anti-SSRF)", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    for (const keyId of [
      "https://127.0.0.1/ap/actor#main-key",
      "https://169.254.169.254/latest/meta-data#main-key",
      "https://10.0.0.1/ap/actor#main-key",
      "http://remote.example/ap/actor#main-key",
    ]) {
      const request = await signedInboxRequest({
        activity: followActivity(),
        privateKey,
        keyId,
        algorithm: "rsa-sha256",
      });
      const response = await onRequestPost(contextWith(request));
      expect(response.status, keyId).toBe(401);
      const body = await response.json();
      expect(["private_address", "internal_hostname", "insecure_scheme"]).toContain(body.error);
    }
  });

  it("rechaza un cuerpo mayor a 64 KB (413)", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    const huge = JSON.stringify({ ...followActivity(), padding: "x".repeat(70 * 1024) });
    const request = await signedInboxRequest({
      activity: null,
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "rsa-sha256",
      bodyOverride: huge,
    });
    const response = await onRequestPost(contextWith(request));
    expect(response.status).toBe(413);
  });

  it("aplica rate limit persistente antes de procesar (429)", async () => {
    env = makeEnv({ AP_INBOX_RATE_LIMIT_MAX: "1" });
    const privateKey = await rsaSigner(rsa.privateDer);
    const first = await signedInboxRequest({
      activity: followActivity(),
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "rsa-sha256",
    });
    const second = await signedInboxRequest({
      activity: followActivity(),
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "rsa-sha256",
    });
    await onRequestPost(contextWith(first));
    const limited = await onRequestPost(contextWith(second));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
  });

  it("un tipo no soportado responde 422", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    const request = await signedInboxRequest({
      activity: { ...followActivity(), type: "Announce" },
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "rsa-sha256",
    });
    const response = await onRequestPost(contextWith(request));
    expect(response.status).toBe(422);
    expect((await response.json()).error).toBe("unsupported_activity_type");
  });

  it("rechaza actividades cuyo actor no es el dueño de la clave (403)", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    const request = await signedInboxRequest({
      activity: followActivity({ actor: "https://tercero.example/ap/actor" }),
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "rsa-sha256",
    });
    const response = await onRequestPost(contextWith(request));
    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe("actor_mismatch");
  });

  it("rechaza un documento de actor que se declara otro id (actorUri spoofing)", async () => {
    // Vector: el atacante controla https://evil.example/actor y sirve ahi un
    // documento con "id": "https://victima.example/users/alice" y SU PROPIA
    // clave publica. La firma verifica, pero el actor no es quien dice ser.
    const spoofed = rsaFixture();
    const evilActor = "https://evil.example/actor";
    const evilKeyId = `${evilActor}#main-key`;
    const victim = "https://victima.example/users/alice";
    env.__apFetch = vi.fn(async (url, init) => {
      if (init?.method === "POST") {
        deliveries.push({ url: String(url), headers: init.headers, body: init.body });
        return new Response("", { status: 202 });
      }
      if (String(url).startsWith(evilActor)) {
        return new Response(
          JSON.stringify({
            id: victim,
            type: "Person",
            inbox: "https://victima.example/ap/inbox",
            publicKey: { id: evilKeyId, owner: victim, publicKeyPem: spoofed.publicPem },
          }),
          { status: 200, headers: { "content-type": "application/activity+json" } }
        );
      }
      return new Response("not found", { status: 404 });
    });

    const privateKey = await rsaSigner(spoofed.privateDer);
    const attempts = [
      followActivity({ id: `${victim}#follows/1`, actor: victim }),
      {
        "@context": "https://www.w3.org/ns/activitystreams",
        id: `${victim}#undo/1`,
        type: "Undo",
        actor: victim,
        object: { id: `${victim}#follows/1`, type: "Follow", actor: victim },
      },
      {
        "@context": "https://www.w3.org/ns/activitystreams",
        id: `${victim}/notes/1`,
        type: "Create",
        actor: victim,
        object: { id: `${victim}/notes/1`, type: "Note", attributedTo: victim, content: "spoof" },
      },
      {
        "@context": "https://www.w3.org/ns/activitystreams",
        id: `${victim}/notes/1#delete`,
        type: "Delete",
        actor: victim,
        object: { id: `${victim}/notes/1`, type: "Tombstone" },
      },
    ];

    for (const activity of attempts) {
      const request = await signedInboxRequest({
        activity,
        privateKey,
        keyId: evilKeyId,
        algorithm: "rsa-sha256",
      });
      const response = await onRequestPost(contextWith(request));
      expect(response.status, activity.type).toBe(401);
      expect((await response.json()).error, activity.type).toBe("actor_id_mismatch");
    }
    // Ninguna actividad suplantada produjo un Accept ni toco el store.
    await flushPending();
    expect(deliveries).toHaveLength(0);
  });

  it("lee el documento del actor en streaming y corta al superar el tope (anti-OOM)", async () => {
    // Stream infinito de 1 KiB: el lector debe cancelar al pasar de 128 KiB en
    // vez de materializar `response.text()` entero.
    let produced = 0;
    let cancelled = false;
    const chunk = new Uint8Array(1024).fill(0x61);
    const stream = new ReadableStream({
      pull(controller) {
        if (produced >= 4000) {
          controller.close();
          return;
        }
        produced += 1;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    env.__apFetch = vi.fn(async (url, init) => {
      if (init?.method === "POST") return new Response("", { status: 202 });
      return new Response(stream, { status: 200, headers: { "content-type": "application/activity+json" } });
    });

    const privateKey = await rsaSigner(rsa.privateDer);
    const request = await signedInboxRequest({
      activity: followActivity(),
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "rsa-sha256",
    });
    const response = await onRequestPost(contextWith(request));
    expect(response.status).toBe(401);
    expect((await response.json()).error).toBe("actor_document_too_large");
    expect(cancelled).toBe(true);
    // 128 KiB de tope: se cortan ~129 chunks, no los 4000 del stream.
    expect(produced).toBeLessThan(200);
  });

  it("no confia en x-forwarded-for para el bucket de rate limit (self-host)", async () => {
    // max=1: la segunda peticion solo pasaria si cada IP spoofeada abriera su
    // propio bucket. Con la guarda compartida ambas caen en el mismo bucket.
    env.AP_INBOX_RATE_LIMIT_MAX = "1";
    const unsigned = (ip: string) =>
      new Request(INBOX_URL, {
        method: "POST",
        headers: { "content-type": "application/activity+json", "x-forwarded-for": ip },
        body: JSON.stringify(followActivity()),
      });

    const first = await onRequestPost(contextWith(unsigned("198.51.100.1")));
    expect(first.status).toBe(401);
    expect((await first.json()).error).toBe("missing_signature");
    const spoofed = await onRequestPost(contextWith(unsigned("198.51.100.2")));
    expect(spoofed.status).toBe(429);
    expect((await spoofed.json()).error).toBe("rate_limited");
  });

  it("con PORTALESS_TRUSTED_PROXY=forwarded si respeta la IP del proxy declarado", async () => {
    env.AP_INBOX_RATE_LIMIT_MAX = "1";
    env.PORTALESS_TRUSTED_PROXY = "forwarded";
    const unsigned = (ip: string) =>
      new Request(INBOX_URL, {
        method: "POST",
        headers: { "content-type": "application/activity+json", "x-forwarded-for": ip },
        body: JSON.stringify(followActivity()),
      });

    expect((await onRequestPost(contextWith(unsigned("198.51.100.1")))).status).toBe(401);
    // IP distinta y proxy confiable declarado: bucket propio, no 429.
    expect((await onRequestPost(contextWith(unsigned("198.51.100.2")))).status).toBe(401);
    // La misma IP si queda limitada.
    expect((await onRequestPost(contextWith(unsigned("198.51.100.2")))).status).toBe(429);
  });

  it("GET no revela nada (405)", async () => {
    const response = await onRequestGet();
    expect(response.status).toBe(405);
  });
});

describe("inbox: Follow + Accept", () => {
  it("registra al seguidor, entrega un Accept firmado y lo marca accepted", async () => {
    // El nodo firma con su clave activa: el documento del actor debe publicar
    // exactamente la misma clave publica (si no, resolveApSigner devuelve null).
    const nodePair = generateKeyPairSync("ed25519");
    const nodePublicJwk = nodePair.publicKey.export({ format: "jwk" });
    const nodePrivateJwk = nodePair.privateKey.export({ format: "jwk" });
    signerState.store = {
      get: async () => ({ did: "did:apw:nodo.example", publicKeyJwk: nodePublicJwk }),
      getActiveSigningKey: async () => ({
        kid: "kid-test",
        keyId: "did:apw:nodo.example#key-1",
        publicKeyJwk: nodePublicJwk,
        privateKeyJwk: nodePrivateJwk,
      }),
    };

    const privateKey = await rsaSigner(rsa.privateDer);
    const follow = followActivity();
    const request = await signedInboxRequest({
      activity: follow,
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "rsa-sha256",
    });

    const response = await onRequestPost(contextWith(request));
    expect(response.status).toBe(202);
    const body = await response.json();
    expect(body).toMatchObject({ ok: true, type: "Follow", follower: REMOTE_ACTOR });

    // La respuesta sale antes de la entrega: se espera el waitUntil.
    await flushPending();

    const dbStore = await getStore();
    const follower = await dbStore.getFollower(REMOTE_ACTOR);
    expect(follower).toMatchObject({
      actorUri: REMOTE_ACTOR,
      inboxUri: REMOTE_INBOX,
      sharedInboxUri: "https://remote.example/ap/shared-inbox",
      followActivityId: follow.id,
    });

    // El Accept salio firmado hacia el inbox del seguidor.
    const accept = deliveries.find((entry) => entry.url === REMOTE_INBOX);
    expect(accept).toBeTruthy();
    expect(String(accept.headers.get("signature"))).toContain(`keyId="${ACTOR_URL}#main-key"`);
    expect(String(accept.headers.get("signature"))).toContain('algorithm="ed25519"');
    const acceptBody = JSON.parse(accept.body);
    expect(acceptBody).toMatchObject({ type: "Accept", actor: ACTOR_URL, object: { id: follow.id, type: "Follow" } });
    expect(await dbStore.getFollower(REMOTE_ACTOR)).toMatchObject({ status: "accepted" });
  });

  it("sin clave de firma configurada registra al seguidor y no entrega Accept", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    const request = await signedInboxRequest({
      activity: followActivity(),
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "rsa-sha256",
    });
    const response = await onRequestPost(contextWith(request));
    expect(response.status).toBe(202);
    await flushPending();
    expect(deliveries).toHaveLength(0);
    expect(await (await getStore()).getFollower(REMOTE_ACTOR)).toMatchObject({ status: "pending" });
  });

  it("un Follow que apunta a otro actor responde 400", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    const request = await signedInboxRequest({
      activity: followActivity({ object: "https://otro.example/ap/actor" }),
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "rsa-sha256",
    });
    const response = await onRequestPost(contextWith(request));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("follow_target_not_local");
  });

  it("un replay del mismo Follow es idempotente y no re-entrega", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    const follow = followActivity();
    const request = await signedInboxRequest({
      activity: follow,
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "rsa-sha256",
    });
    await onRequestPost(contextWith(request));
    const again = await signedInboxRequest({
      activity: follow,
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "rsa-sha256",
    });
    const response = await onRequestPost(contextWith(again));
    expect(response.status).toBe(202);
    expect((await response.json()).duplicate).toBe(true);
  });
});

describe("inbox: Undo", () => {
  it("revoca al seguidor solo si el Undo viene del mismo actor", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    const follow = followActivity();
    await onRequestPost(
      contextWith(
        await signedInboxRequest({ activity: follow, privateKey, keyId: REMOTE_KEY_ID, algorithm: "rsa-sha256" })
      )
    );
    expect(await (await getStore()).getFollower(REMOTE_ACTOR)).toMatchObject({ status: "pending" });

    const undo = {
      id: `${REMOTE_ACTOR}#undo/${randomUUID()}`,
      type: "Undo",
      actor: REMOTE_ACTOR,
      object: { id: follow.id, type: "Follow", actor: REMOTE_ACTOR, object: ACTOR_URL },
    };
    const response = await onRequestPost(
      contextWith(await signedInboxRequest({ activity: undo, privateKey, keyId: REMOTE_KEY_ID, algorithm: "rsa-sha256" }))
    );
    expect(response.status).toBe(202);
    expect((await response.json()).revoked).toBe(true);
    expect(await (await getStore()).getFollower(REMOTE_ACTOR)).toMatchObject({ status: "revoked" });
  });

  it("un Undo de un Follow ajeno responde 403", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    const undo = {
      id: `${REMOTE_ACTOR}#undo/${randomUUID()}`,
      type: "Undo",
      actor: REMOTE_ACTOR,
      object: { type: "Follow", actor: "https://tercero.example/ap/actor" },
    };
    const response = await onRequestPost(
      contextWith(await signedInboxRequest({ activity: undo, privateKey, keyId: REMOTE_KEY_ID, algorithm: "rsa-sha256" }))
    );
    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe("undo_actor_mismatch");
  });
});

describe("inbox: Create y Delete", () => {
  function noteActivity(overrides = {}) {
    const noteId = `${REMOTE_ACTOR}/notes/${randomUUID()}`;
    return {
      id: `${REMOTE_ACTOR}#creates/${randomUUID()}`,
      type: "Create",
      actor: REMOTE_ACTOR,
      object: {
        id: noteId,
        type: "Note",
        attributedTo: REMOTE_ACTOR,
        content: '<script>alert("xss")</script>Hola <b>mundo</b>',
        published: new Date().toISOString(),
        ...overrides,
      },
    };
  }

  it("guarda la Note saneada (sin HTML ejecutable) y es idempotente", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    const create = noteActivity();
    const request = await signedInboxRequest({
      activity: create,
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "rsa-sha256",
    });
    const response = await onRequestPost(contextWith(request));
    expect(response.status).toBe(202);

    const stored = await (await getStore()).getActivity(create.id);
    expect(stored).toMatchObject({ activityType: "Create", actorUri: REMOTE_ACTOR, objectId: create.object.id });
    const payload = JSON.parse(stored.payloadJson);
    expect(payload.content).toBe('alert("xss") Hola mundo');
    expect(payload.content).not.toContain("<");
    expect(stored.payloadJson).not.toContain("<script");

    const replay = await onRequestPost(
      contextWith(
        await signedInboxRequest({ activity: create, privateKey, keyId: REMOTE_KEY_ID, algorithm: "rsa-sha256" })
      )
    );
    expect(replay.status).toBe(202);
    expect((await replay.json()).duplicate).toBe(true);
  });

  it("rechaza una Note atribuida a otro actor (403)", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    const create = noteActivity({ attributedTo: "https://tercero.example/ap/actor" });
    const response = await onRequestPost(
      contextWith(
        await signedInboxRequest({ activity: create, privateKey, keyId: REMOTE_KEY_ID, algorithm: "rsa-sha256" })
      )
    );
    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe("create_actor_mismatch");
  });

  it("el dueño puede borrar su objeto; un tercero recibe 403", async () => {
    const privateKey = await rsaSigner(rsa.privateDer);
    const create = noteActivity();
    await onRequestPost(
      contextWith(
        await signedInboxRequest({ activity: create, privateKey, keyId: REMOTE_KEY_ID, algorithm: "rsa-sha256" })
      )
    );

    // Tercero: mismo cuerpo de Delete pero firmado por otro actor con su clave.
    const otherRsa = rsaFixture();
    const otherActor = "https://tercero.example/ap/actor";
    const originalFetch = env.__apFetch;
    env.__apFetch = vi.fn(async (url, init) => {
      if (String(url).startsWith(otherActor)) {
        return new Response(
          JSON.stringify({
            id: otherActor,
            type: "Person",
            inbox: "https://tercero.example/ap/inbox",
            publicKey: { id: `${otherActor}#main-key`, owner: otherActor, publicKeyPem: otherRsa.publicPem },
          }),
          { status: 200 }
        );
      }
      return originalFetch(url, init);
    });

    const deleteActivity = {
      id: `${otherActor}#deletes/${randomUUID()}`,
      type: "Delete",
      actor: otherActor,
      object: create.object.id,
    };
    const forbidden = await onRequestPost(
      contextWith(
        await signedInboxRequest({
          activity: deleteActivity,
          privateKey: await rsaSigner(otherRsa.privateDer),
          keyId: `${otherActor}#main-key`,
          algorithm: "rsa-sha256",
        })
      )
    );
    expect(forbidden.status).toBe(403);
    expect((await forbidden.json()).error).toBe("delete_forbidden");
    expect(await (await getStore()).getActivity(create.id)).toMatchObject({ deletedAt: null });

    // El dueño original si puede.
    const ownDelete = {
      id: `${REMOTE_ACTOR}#deletes/${randomUUID()}`,
      type: "Delete",
      actor: REMOTE_ACTOR,
      object: create.object.id,
    };
    const allowed = await onRequestPost(
      contextWith(
        await signedInboxRequest({ activity: ownDelete, privateKey, keyId: REMOTE_KEY_ID, algorithm: "rsa-sha256" })
      )
    );
    expect(allowed.status).toBe(202);
    expect((await allowed.json()).deleted).toBe(true);
    const tombstoned = await (await getStore()).getActivity(create.id);
    expect(tombstoned.deletedAt).toBeTruthy();
    // El id original sigue reservado: un replay del Create no lo resucita.
    const replay = await onRequestPost(
      contextWith(
        await signedInboxRequest({ activity: create, privateKey, keyId: REMOTE_KEY_ID, algorithm: "rsa-sha256" })
      )
    );
    expect((await replay.json()).duplicate).toBe(true);
  });
});

describe("inbox: firma Ed25519", () => {
  it("acepta un actor con publicKeyMultibase Ed25519", async () => {
    const ed = ed25519Fixture();
    remoteActorDoc = {
      id: REMOTE_ACTOR,
      type: "Person",
      inbox: REMOTE_INBOX,
      publicKey: { id: REMOTE_KEY_ID, owner: REMOTE_ACTOR, publicKeyMultibase: ed.multibase },
    };
    const privateKey = await ed25519Signer(ed.privateDer);
    const request = await signedInboxRequest({
      activity: followActivity(),
      privateKey,
      keyId: REMOTE_KEY_ID,
      algorithm: "ed25519",
    });
    const response = await onRequestPost(contextWith(request));
    expect(response.status).toBe(202);
    expect(await (await getStore()).getFollower(REMOTE_ACTOR)).toMatchObject({ status: "pending" });
  });
});

describe("inbox: saneado de texto", () => {
  it("reduce HTML a texto plano, mantiene entidades escapadas (sin unescape post-strip) y acota la longitud", () => {
    expect(sanitizeIncomingText("<b>hola</b> <i>mundo</i>")).toBe("hola mundo");
    expect(sanitizeIncomingText("a &amp; b &lt;c&gt;")).toBe("a &amp; b &lt;c&gt;");
    expect(sanitizeIncomingText("&lt;script&gt;alert(1)&lt;/script&gt;")).not.toContain("<script>");
    expect(sanitizeIncomingText("<script>alert(1)</script>")).toBe("alert(1)");
    expect(sanitizeIncomingText("x".repeat(9000))).toHaveLength(5000);
    expect(sanitizeIncomingText(null)).toBe("");
  });

  it("descarta HTML en la vista persistida de la Note", () => {
    const view = sanitizeIncomingNote({
      id: "https://remote.example/n/1",
      type: "Note",
      attributedTo: REMOTE_ACTOR,
      content: "<img src=x onerror=alert(1)>Texto",
      inReplyTo: "https://nodo.example/blog/x/",
    });
    expect(view.content).toBe("Texto");
    expect(view.attributedTo).toBe(REMOTE_ACTOR);
    expect(view.inReplyTo).toBe("https://nodo.example/blog/x");
  });
});
