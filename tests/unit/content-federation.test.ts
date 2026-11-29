import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSiteIdentityStore } from "@portaless/trust-storage-adapters";
import { buildDidDocument, generateApwDid, publicJwkMembers } from "@verared/apw/did-apw";
import { applySchema } from "../../scripts/setup.mjs";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";
import { onRequestGet as federationFeedGet } from "../../functions/federation/feed.json.js";
import { onRequestGet as exploreJsonGet } from "../../functions/explore.json.js";
import {
  onRequestGet as peersGet,
  onRequestPost as peersPost,
} from "../../functions/admin/api/federation/peers.js";
import {
  onRequestDelete as peerDelete,
  onRequestPatch as peerPatch,
} from "../../functions/admin/api/federation/peers/[id].js";
import { onRequestPost as syncPost } from "../../functions/admin/api/federation/sync.js";
import {
  FEDERATION_FEED_SCHEMA,
  discoverPeerIdentity,
  fetchAndVerifyPeerFeed,
  signFederationFeed,
  verifyFederationFeed,
} from "../../src/lib/content-federation";

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

async function generateEd25519JwkPair() {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  const privJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const pubJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { privJwk, pubJwk, pubB64: String(pubJwk.x) };
}

async function makeTempEnv() {
  const dir = mkdtempSync(join(tmpdir(), "portaless-fed-"));
  cleanup.push(dir);
  const dbPath = join(dir, "portaless.db");
  await applySchema(dbPath, { quiet: true });
  return {
    PORTALESS_DB_PATH: dbPath,
    PORTALESS_SQLITE_PATH: dbPath,
    encryptionKey: Buffer.alloc(32, 7).toString("base64"),
    SITE_URL: "https://nodo-a.example",
  };
}

describe("content-federation: firma Ed25519 y verificación fail-closed", () => {
  it("verifica feed válido y rechaza 1 byte alterado, origin distinto, did distinto o item.url externo", async () => {
    const { privJwk, pubB64 } = await generateEd25519JwkPair();
    const body = {
      schema: FEDERATION_FEED_SCHEMA,
      issuerDid: "did:apw:nodo-b.example",
      origin: "https://nodo-b.example",
      generatedAt: "2026-11-28T00:00:00.000Z",
      items: [
        {
          slug: "hola-federacion",
          url: "https://nodo-b.example/blog/hola-federacion/",
          title: "Hola Federación",
          description: "Resumen",
          flairs: ["APW"],
          publishedAt: "2026-11-28T00:00:00.000Z",
        },
      ],
    };

    const signed = await signFederationFeed(body, privJwk, pubB64);
    const okRes = await verifyFederationFeed(signed, "https://nodo-b.example", "did:apw:nodo-b.example", pubB64);
    expect(okRes.ok).toBe(true);

    // 1 byte alterado en título
    const tampered = structuredClone(signed);
    tampered.items[0].title = "Hola Federacion";
    const badSig = await verifyFederationFeed(tampered, "https://nodo-b.example", "did:apw:nodo-b.example", pubB64);
    expect(badSig.ok).toBe(false);
    if (!badSig.ok) expect(badSig.code).toBe("INVALID_SIGNATURE");

    // origin distinto
    const badOrigin = await verifyFederationFeed(signed, "https://impostor.example", "did:apw:nodo-b.example", pubB64);
    expect(badOrigin.ok).toBe(false);
    if (!badOrigin.ok) expect(badOrigin.code).toBe("ORIGIN_MISMATCH");

    // issuerDid distinto
    const badDid = await verifyFederationFeed(signed, "https://nodo-b.example", "did:apw:otro.example", pubB64);
    expect(badDid.ok).toBe(false);
    if (!badDid.ok) expect(badDid.code).toBe("DID_MISMATCH");

    // item.url apuntando a otro origin (re-firmado por atacante)
    const spoofed = await signFederationFeed(
      {
        ...body,
        items: [{ ...body.items[0], url: "https://victima.example/phishing/" }],
      },
      privJwk,
      pubB64,
    );
    const badItemOrigin = await verifyFederationFeed(spoofed, "https://nodo-b.example", "did:apw:nodo-b.example", pubB64);
    expect(badItemOrigin.ok).toBe(false);
    if (!badItemOrigin.ok) expect(badItemOrigin.code).toBe("ORIGIN_MISMATCH");
  });

  it("bloquea SSRF en discoverPeerIdentity y fetchAndVerifyPeerFeed (http, 127.0.0.1, 169.254.169.254, redirección)", async () => {
    for (const bad of ["http://nodo.example", "https://127.0.0.1", "https://169.254.169.254"]) {
      const d = await discoverPeerIdentity({ origin: bad });
      expect(d.ok).toBe(false);
      const f = await fetchAndVerifyPeerFeed({ origin: bad, expectedDid: "did:apw:x", expectedPublicKeyB64: "x" });
      expect(f.ok).toBe(false);
    }

    const redirectFetch = async () =>
      new Response(null, { status: 302, headers: { location: "https://127.0.0.1/secret" } });
    const dRedir = await discoverPeerIdentity({ origin: "https://nodo-b.example", fetchImpl: redirectFetch as any });
    expect(dRedir.ok).toBe(false);
  });
});

describe("content-federation: emisión /federation/feed.json, ciclo de 2 nodos, /explore.json y RBAC", () => {
  it("emite feed firmado excluyendo draft/scheduled/author_id y sincroniza Nodo B -> Nodo A -> /explore.json", async () => {
    const envA = await makeTempEnv();
    const envB = await makeTempEnv();
    envB.SITE_URL = "https://nodo-b.example";

    // Configurar identidad did:apw en Nodo B
    const keyPairB = await generateApwDid("nodo-b.example");
    const pubB = keyPairB.publicKeyJwk;
    const pubB64 = String(pubB.x);
    const idStoreB = await createSiteIdentityStore(envB);
    await idStoreB.create("default", keyPairB, "admin");

    // Publicaciones en Nodo B: 1 draft, 1 futura, 1 live
    const pubStoreB = (await createPublicationsStore(envB))!;
    await pubStoreB.create({
      slug: "borrador-secreto",
      title: "Secreto",
      description: "",
      body: "No debe salir",
      flairs: [],
      status: "draft",
      lang: "es",
      pubDate: "2026-11-28",
      updatedAt: new Date().toISOString(),
      updatedBy: "admin",
      authorId: "author-1",
    });
    await pubStoreB.create({
      slug: "futuro",
      title: "Futuro",
      description: "",
      body: "Futuro",
      flairs: [],
      status: "published",
      lang: "es",
      pubDate: "2026-11-28",
      publishAt: new Date(Date.now() + 86_400_000).toISOString(),
      updatedAt: new Date().toISOString(),
      updatedBy: "admin",
      authorId: "author-2",
    });
    await pubStoreB.create({
      slug: "articulo-federado",
      title: "Artículo Federado B",
      description: "Publicado desde Nodo B",
      body: "Contenido público",
      flairs: ["Federación"],
      status: "published",
      lang: "es",
      pubDate: "2026-11-28",
      updatedAt: new Date().toISOString(),
      updatedBy: "admin",
      authorId: "author-secret-id",
    });

    const feedResB = await federationFeedGet({
      request: new Request("https://nodo-b.example/federation/feed.json"),
      env: envB,
    });
    expect(feedResB.status).toBe(200);
    const feedJsonB = await feedResB.json();
    expect(feedJsonB.issuerDid).toBe("did:apw:nodo-b.example");
    expect(feedJsonB.items).toHaveLength(1);
    expect(feedJsonB.items[0].slug).toBe("articulo-federado");
    expect(JSON.stringify(feedJsonB)).not.toContain("author-secret-id");
    expect(JSON.stringify(feedJsonB)).not.toContain("borrador-secreto");
    expect(JSON.stringify(feedJsonB)).not.toContain("futuro");

    // Mock fetch en Nodo A para resolver did.json y feed.json de Nodo B
    const didDocB = buildDidDocument("did:apw:nodo-b.example", publicJwkMembers(pubB));
    const fetchForA = async (url: string) => {
      if (url === "https://nodo-b.example/.well-known/did.json") {
        return new Response(JSON.stringify(didDocB), { status: 200 });
      }
      if (url === "https://nodo-b.example/federation/feed.json") {
        return new Response(JSON.stringify(feedJsonB), { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    };
    const runtimeA = { ...envA, __federationFetch: fetchForA };

    // RBAC: editor no puede añadir peer (403); admin sí (201)
    const edAdd = await peersPost({
      request: new Request("https://nodo-a.example/admin/api/federation/peers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ origin: "https://nodo-b.example" }),
      }),
      data: { user: { username: "ed", role: "editor" } },
      env: runtimeA,
    });
    expect(edAdd.status).toBe(403);

    const adminAdd = await peersPost({
      request: new Request("https://nodo-a.example/admin/api/federation/peers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ origin: "https://nodo-b.example", displayName: "Nodo B" }),
      }),
      data: { user: { username: "admin", role: "admin" } },
      env: runtimeA,
    });
    expect(adminAdd.status).toBe(201);
    const added = await adminAdd.json();
    expect(added.peer.did).toBe("did:apw:nodo-b.example");
    expect(added.peer.publicKeyB64).toBe(pubB64);
    expect(added.peer.itemCount).toBe(1);

    // Editor puede listar peers y disparar sync
    const edList = await peersGet({
      data: { user: { username: "ed", role: "editor" } },
      env: runtimeA,
    });
    expect(edList.status).toBe(200);
    const edSync = await syncPost({
      request: new Request("https://nodo-a.example/admin/api/federation/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
      data: { user: { username: "ed", role: "editor" } },
      env: runtimeA,
    });
    expect(edSync.status).toBe(200);
    expect((await edSync.json()).results[0].ok).toBe(true);

    // /explore.json incluye federatedItems de Nodo B
    const explore1 = await (await exploreJsonGet({ env: runtimeA })).json();
    expect(explore1.federatedItems).toHaveLength(1);
    expect(explore1.federatedItems[0].title).toBe("Artículo Federado B");
    expect(explore1.federatedItems[0].peerDid).toBe("did:apw:nodo-b.example");

    // Pausar Nodo B -> desaparece de /explore.json
    const edPatch = await peerPatch({
      params: { id: added.peer.id },
      request: new Request(`https://nodo-a.example/admin/api/federation/peers/${added.peer.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "paused" }),
      }),
      data: { user: { username: "ed", role: "editor" } },
      env: runtimeA,
    });
    expect(edPatch.status).toBe(403);

    const adminPause = await peerPatch({
      params: { id: added.peer.id },
      request: new Request(`https://nodo-a.example/admin/api/federation/peers/${added.peer.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "paused" }),
      }),
      data: { user: { username: "admin", role: "admin" } },
      env: runtimeA,
    });
    expect(adminPause.status).toBe(200);

    const explore2 = await (await exploreJsonGet({ env: runtimeA })).json();
    expect(explore2.federatedItems).toEqual([]);

    // Eliminar Nodo B (solo admin)
    const adminDel = await peerDelete({
      params: { id: added.peer.id },
      data: { user: { username: "admin", role: "admin" } },
      env: runtimeA,
    });
    expect(adminDel.status).toBe(200);
  });
});
