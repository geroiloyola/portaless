// v21 — Provenance declarada: motor puro (hash chain + Ed25519), máquina de
// estados, store D1/SQLite, endpoints fail-closed, migración v1->v21 y
// round-trip de frontmatter provenance en github-direct-commit.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeProvenanceEventHash,
  deriveProvenanceState,
  parseProvenanceTarget,
  signProvenanceEvent,
  verifyProvenanceChain,
  verifyProvenanceEvent,
  type ProvenanceEvent,
} from "../../src/lib/provenance-core";
import { rawEd25519ToDidKey } from "../../src/lib/ed25519-signing-core";
import { createProvenanceStore } from "../../functions/_shared/provenance-store.js";
import { verifyProvenancePqc } from "../../functions/_shared/provenance-pqc.js";
import {
  PQC_HYBRID_ALG,
  generateHybridKeyPair,
  signEd25519Only,
  signHybrid,
} from "@portaless/pqc-crypto";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";
import { onRequestGet as provenanceApiGet } from "../../functions/api/provenance.js";
import { onRequestGet as historyGet } from "../../functions/blog/[slug]/history.js";
import { onRequestGet as publicationsJsonGet } from "../../functions/publications.json.js";
import {
  parsePublicationMarkdown,
  serializePublicationMarkdown,
} from "../../src/lib/github-direct-commit";

const root = join(__dirname, "../..");
const tsx = join(root, "node_modules/tsx/dist/cli.mjs");

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

function makeSigner() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const did = rawEd25519ToDidKey(new Uint8Array(spki.subarray(-32)));
  return {
    did,
    signBytes: async (payload: Uint8Array) => new Uint8Array(cryptoSign(null, Buffer.from(payload), privateKey)),
  };
}

async function buildChain(steps: Array<{ actor: ReturnType<typeof makeSigner>; actorType: ProvenanceEvent["actor_type"]; action: ProvenanceEvent["action"] }>, target = { targetType: "publication" as const, targetKey: "mi-post" }) {
  const events: ProvenanceEvent[] = [];
  let prev: string | null = null;
  for (const step of steps) {
    const ev = await signProvenanceEvent(
      {
        targetType: target.targetType,
        targetKey: target.targetKey,
        actorDid: step.actor.did,
        actorType: step.actorType,
        action: step.action,
        prevHash: prev,
        createdAt: new Date(Date.now() + events.length * 1000).toISOString(),
      },
      step.actor
    );
    events.push(ev as ProvenanceEvent);
    prev = ev.event_hash;
  }
  return events;
}

describe("provenance-core: hash chain + firma Ed25519", () => {
  it("firma y verifica eventos individuales; detecta hash, prev_hash y firma alterados", async () => {
    const human = makeSigner();
    const agent = makeSigner();
    const events = await buildChain([
      { actor: human, actorType: "human", action: "create" },
      { actor: agent, actorType: "agent", action: "edit" },
      { actor: human, actorType: "human", action: "approve" },
    ]);

    for (const ev of events) {
      const v = await verifyProvenanceEvent(ev);
      expect(v.valid).toBe(true);
    }
    const chain = await verifyProvenanceChain(events);
    expect(chain.valid).toBe(true);
    expect(chain.head).toBe(events[2].event_hash);
    expect(chain.brokenAtIndex).toBeNull();

    // hash alterado
    const tamperedHash = { ...events[1], event_hash: "0".repeat(64) };
    const badHash = await verifyProvenanceChain([events[0], tamperedHash as ProvenanceEvent, events[2]]);
    expect(badHash.valid).toBe(false);
    expect(badHash.reason).toBe("hash_mismatch");
    expect(badHash.brokenAtIndex).toBe(1);

    // prev_hash roto
    const brokenLink = { ...events[2], prev_hash: "f".repeat(64) };
    const badLink = await verifyProvenanceChain([events[0], events[1], brokenLink as ProvenanceEvent]);
    expect(badLink.valid).toBe(false);
    expect(badLink.reason).toBe("prev_hash_mismatch");

    // firma alterada
    const badSig = { ...events[0], signature: events[0].signature.slice(0, -2) + (events[0].signature.endsWith("AA") ? "BB" : "AA") };
    const vBadSig = await verifyProvenanceEvent(badSig as ProvenanceEvent);
    expect(vBadSig.valid).toBe(false);
    expect(vBadSig.reason).toBe("invalid_signature");

    // firma de otro actor (sustitución de actor_did)
    const swapped = { ...events[1], actor_did: human.did };
    const vSwapped = await verifyProvenanceEvent(swapped as ProvenanceEvent);
    expect(vSwapped.valid).toBe(false);

    // event_hash recalculado coincide con computeProvenanceEventHash
    const { event_hash, signature, ...payload } = events[0];
    expect(await computeProvenanceEventHash(payload)).toBe(event_hash);
  });

  it("parseProvenanceTarget valida type:key", () => {
    expect(parseProvenanceTarget("publication:mi-post")).toEqual({ type: "publication", key: "mi-post" });
    expect(parseProvenanceTarget("page:profile")).toEqual({ type: "page", key: "profile" });
    expect(parseProvenanceTarget("vote:x")).toEqual({ type: "vote", key: "x" });
    expect(parseProvenanceTarget("bogus:x")).toBeNull();
    expect(parseProvenanceTarget("publication:")).toBeNull();
    expect(parseProvenanceTarget("nope")).toBeNull();
  });
});

describe("provenance-core: máquina de estados deriveProvenanceState", () => {
  it("manual / auto / revisada / vuelta a auto / organizacion", async () => {
    const human = makeSigner();
    const agent = makeSigner();
    const org = makeSigner();

    expect(deriveProvenanceState([]).status).toBe("manual");
    expect(deriveProvenanceState([]).primaryDid).toBeNull();

    const soloHuman = await buildChain([{ actor: human, actorType: "human", action: "create" }]);
    const manual = deriveProvenanceState(soloHuman);
    expect(manual.status).toBe("manual");
    expect(manual.primaryDid).toBe(human.did);

    const conAgente = await buildChain([
      { actor: human, actorType: "human", action: "create" },
      { actor: agent, actorType: "agent", action: "edit" },
    ]);
    const auto = deriveProvenanceState(conAgente);
    expect(auto.status).toBe("auto");
    expect(auto.primaryDid).toBe(agent.did);
    expect(auto.agentDid).toBe(agent.did);

    const revisada = await buildChain([
      { actor: human, actorType: "human", action: "create" },
      { actor: agent, actorType: "agent", action: "edit" },
      { actor: human, actorType: "human", action: "approve" },
    ]);
    const rev = deriveProvenanceState(revisada);
    expect(rev.status).toBe("revisada");
    expect(rev.reviewerDid).toBe(human.did);
    expect(rev.agentDid).toBe(agent.did);

    // >=2 ediciones de agente tras una revisión humana vuelven a auto
    const vueltaAuto = await buildChain([
      { actor: human, actorType: "human", action: "create" },
      { actor: agent, actorType: "agent", action: "edit" },
      { actor: human, actorType: "human", action: "approve" },
      { actor: agent, actorType: "agent", action: "edit" },
      { actor: agent, actorType: "agent", action: "edit" },
    ]);
    const auto2 = deriveProvenanceState(vueltaAuto);
    expect(auto2.status).toBe("auto");
    expect(auto2.primaryDid).toBe(agent.did);
    expect(auto2.reviewedBy).toBe(human.did); // conserva quién revisó

    const orgChain = await buildChain([{ actor: org, actorType: "org", action: "publish" }]);
    expect(deriveProvenanceState(orgChain).status).toBe("organizacion");
  });
});

describe("provenance store (SQLite) + endpoints fail-closed", () => {
  async function envWithDb() {
    const dir = mkdtempSync(join(tmpdir(), "portaless-prov-"));
    cleanup.push(dir);
    const env: any = { PORTALESS_SQLITE_PATH: join(dir, "data.sqlite") };
    const pubs = await createPublicationsStore(env);
    await pubs!.create({
      slug: "post-live", title: "Live", description: "", body: "hola", flairs: [], status: "published",
      lang: "es", pubDate: new Date().toISOString(), authorId: "SECRET_AUTHOR_ID_123", updatedAt: new Date().toISOString(), updatedBy: "SECRET_AUTHOR_ID_123",
    });
    await pubs!.create({
      slug: "post-draft", title: "Draft", description: "", body: "secreto", flairs: [], status: "draft",
      lang: "es", pubDate: new Date().toISOString(), authorId: "SECRET_AUTHOR_ID_123", updatedAt: new Date().toISOString(), updatedBy: "SECRET_AUTHOR_ID_123",
    });
    await pubs!.create({
      slug: "post-future", title: "Future", description: "", body: "", flairs: [], status: "published",
      lang: "es", pubDate: new Date().toISOString(), publishAt: new Date(Date.now() + 86400_000).toISOString(),
      authorId: "SECRET_AUTHOR_ID_123", updatedAt: new Date().toISOString(), updatedBy: "SECRET_AUTHOR_ID_123",
    });
    pubs!.db?.close?.();
    return env;
  }

  it("agrega eventos firmados, encadena prev_hash y actualiza publications", async () => {
    const env = await envWithDb();
    const signer = makeSigner();
    const store = await createProvenanceStore(env);
    await store!.upsertActor({ did: signer.did, type: "human", displayName: "Nodo Test", verification: "node_key" });
    const e1 = await store!.appendProvenanceEvent({
      targetType: "publication", targetKey: "post-live", actorDid: signer.did, actorType: "human", action: "create", signer,
    });
    const e2 = await store!.appendProvenanceEvent({
      targetType: "publication", targetKey: "post-live", actorDid: signer.did, actorType: "human", action: "publish", signer,
    });
    expect(e1.prev_hash).toBeNull();
    expect(e2.prev_hash).toBe(e1.event_hash);

    const events = await store!.listEvents("publication", "post-live", { limit: 50, offset: 0 });
    expect(events.length).toBe(2);
    const chain = await verifyProvenanceChain(events);
    expect(chain.valid).toBe(true);
    expect(chain.head).toBe(e2.event_hash);

    const pubs = await createPublicationsStore(env);
    const pub = await pubs!.getBySlug("post-live");
    expect(pub!.provenance).toBe("manual");
    expect(pub!.lastActorDid).toBe(signer.did);
    expect(pub!.provenanceHead).toBe(e2.event_hash);
    pubs!.db?.close?.();
    store!.db?.close?.();
  });

  it("GET /api/provenance devuelve la cadena verificable y jamas author_id; 404 en draft/futuro/inexistente", async () => {
    const env = await envWithDb();
    const signer = makeSigner();
    const store = await createProvenanceStore(env);
    await store!.appendProvenanceEvent({
      targetType: "publication", targetKey: "post-live", actorDid: signer.did, actorType: "human", action: "publish", signer,
    });
    store!.db?.close?.();

    const req = (target: string) =>
      provenanceApiGet({ env, request: new Request(`https://x.test/api/provenance?target=${encodeURIComponent(target)}`) } as never);

    const ok = await req("publication:post-live");
    expect(ok.status).toBe(200);
    // Visibility and opt-out may change immediately after this read.
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const bodyText = await ok.text();
    expect(bodyText).not.toContain("SECRET_AUTHOR_ID_123");
    expect(bodyText).not.toContain("author_id");
    const body = JSON.parse(bodyText);
    expect(body.chainValid).toBe(true);
    expect(body.head).toMatch(/^[0-9a-f]{64}$/);
    expect(body.events[0].signature).toBeTruthy();
    expect(body.events[0].actor_did).toBe(signer.did);
    expect(body.pagination.total).toBe(1);

    expect((await req("publication:post-draft")).status).toBe(404);
    expect((await req("publication:post-future")).status).toBe(404);
    expect((await req("publication:no-existe")).status).toBe(404);
    expect((await req("vote:algo")).status).toBe(404);
    const badTarget = await provenanceApiGet({ env, request: new Request("https://x.test/api/provenance?target=zzz") } as never);
    expect(badTarget.status).toBe(400);

    // sin DB (sitio estatico) -> 404 silencioso
    const noDb = await provenanceApiGet({ env: {}, request: new Request("https://x.test/api/provenance?target=publication:post-live") } as never);
    expect(noDb.status).toBe(404);
  });

  it("GET /blog/:slug/history es 200 con cadena verificada en live y 404 en draft/futuro", async () => {
    const env = await envWithDb();
    const signer = makeSigner();
    const store = await createProvenanceStore(env);
    await store!.appendProvenanceEvent({
      targetType: "publication", targetKey: "post-live", actorDid: signer.did, actorType: "human", action: "publish", signer,
    });
    store!.db?.close?.();

    const ctx = (slug: string) => ({
      env,
      params: { slug },
      request: new Request(`https://x.test/blog/${slug}/history`),
      next: async () => new Response("next", { status: 404 }),
    }) as never;

    const ok = await historyGet(ctx("post-live"));
    expect(ok.status).toBe(200);
    const html = await ok.text();
    expect(html).toContain("provenance");
    expect(html).toContain("Cadena verificada");
    expect(html).not.toContain("SECRET_AUTHOR_ID_123");
    expect((await historyGet(ctx("post-draft"))).status).toBe(404);
    expect((await historyGet(ctx("post-future"))).status).toBe(404);
  });

  it("/publications.json incluye resumen provenance y nunca author_id", async () => {
    const env = await envWithDb();
    const signer = makeSigner();
    const store = await createProvenanceStore(env);
    await store!.appendProvenanceEvent({
      targetType: "publication", targetKey: "post-live", actorDid: signer.did, actorType: "human", action: "publish", signer,
    });
    store!.db?.close?.();

    const res = await publicationsJsonGet({ env, request: new Request("https://x.test/publications.json") } as never);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("SECRET_AUTHOR_ID_123");
    const body = JSON.parse(text);
    const live = body.publications.find((p: any) => p.slug === "post-live");
    expect(live.provenance.status).toBe("manual");
    expect(live.provenance.lastActorDid).toBe(signer.did);
    expect(live.provenance.head).toMatch(/^[0-9a-f]{64}$/);
    // draft y futuro no aparecen
    expect(body.publications.find((p: any) => p.slug === "post-draft")).toBeUndefined();
    expect(body.publications.find((p: any) => p.slug === "post-future")).toBeUndefined();
  });
});

describe("migración v1 -> v27 y backfill de publications", () => {
  it("verify-upgrade migra v1->v27 y las publicaciones nuevas quedan en 'manual'", () => {
    const dir = mkdtempSync(join(tmpdir(), "portaless-v21-"));
    cleanup.push(dir);
    const db = join(dir, "snap.db");
    execFileSync(process.execPath, [tsx, join(root, "scripts/make-db-snapshot.mjs"), db], { stdio: "pipe" });
    const out = execFileSync(process.execPath, [tsx, join(root, "scripts/verify-upgrade.mjs"), db], { encoding: "utf8" });
    expect(out).toContain("v1 -> v27");
    expect(out).toContain("[upgrade] OK");

    const conn = new Database(db, { readonly: true });
    try {
      expect(conn.prepare("SELECT MAX(version) v FROM schema_migrations").get().v).toBe(27);
      const tables = conn.prepare("SELECT name FROM sqlite_master WHERE name IN ('actors','provenance_events')").all().map((r: any) => r.name);
      expect(tables.sort()).toEqual(["actors", "provenance_events"]);
      const cols = conn.prepare("SELECT name FROM pragma_table_info('publications')").all().map((r: any) => r.name);
      for (const c of ["provenance", "last_actor_did", "last_actor_type", "provenance_head"]) expect(cols).toContain(c);
      // backfill: una publicación insertada queda en 'manual' por el DEFAULT
      conn.close();
      const rw = new Database(db);
      rw.prepare("INSERT INTO publications (slug, title, body, pub_date, updated_at) VALUES ('backfill-test', 'T', '', '2026-01-01', '2026-01-01')").run();
      const row = rw.prepare("SELECT provenance FROM publications WHERE slug = 'backfill-test'").get() as any;
      expect(row.provenance).toBe("manual");
      rw.close();
    } finally {
      try { conn.close(); } catch { /* ya cerrado */ }
    }
  });
});

describe("github-direct-commit: round-trip de frontmatter provenance", () => {
  const base = {
    slug: "mi-post",
    title: "Mi post",
    description: "desc",
    pubDate: "2026-11-30",
    status: "published" as const,
    flairs: ["tech"],
    lang: "es" as const,
    body: "# Hola\n\ntexto",
  };

  it("conserva provenance en parse -> serialize -> parse", () => {
    const prov = {
      type: "revisada" as const,
      dids: ["did:key:z6Mkabc", "did:key:z6Mkdef"],
      agentName: "mistral-vibe",
      reviewedBy: "did:key:z6Mkabc",
      head: "a".repeat(64),
    };
    const md = serializePublicationMarkdown({ ...base, provenance: prov });
    expect(md).toContain("provenance:");
    expect(md).toContain('type: "revisada"');
    const parsed = parsePublicationMarkdown(md, "mi-post");
    expect(parsed.provenance).toEqual(prov);
    const md2 = serializePublicationMarkdown({ ...base, provenance: parsed.provenance });
    const parsed2 = parsePublicationMarkdown(md2, "mi-post");
    expect(parsed2.provenance).toEqual(prov);
  });

  it("sin provenance no inventa el campo (posts existentes intactos)", () => {
    const md = serializePublicationMarkdown({ ...base });
    expect(md).not.toContain("provenance");
    const parsed = parsePublicationMarkdown(md, "mi-post");
    expect(parsed.provenance).toBeUndefined();
    expect(parsed.title).toBe("Mi post");
    expect(parsed.body).toContain("# Hola");
  });

  it("parsea un .md escrito a mano con bloque provenance (dids en lista)", () => {
    const md = [
      "---",
      'title: "Post manual"',
      "pubDate: 2026-11-30",
      "draft: false",
      "lang: es",
      "provenance:",
      '  type: "auto"',
      "  dids:",
      '  - "did:key:z6Mkuno"',
      '  agentName: "agente-x"',
      "---",
      "",
      "cuerpo",
    ].join("\n");
    const parsed = parsePublicationMarkdown(md, "post-manual");
    expect(parsed.provenance?.type).toBe("auto");
    expect(parsed.provenance?.dids).toEqual(["did:key:z6Mkuno"]);
    expect(parsed.provenance?.agentName).toBe("agente-x");
  });
});

// v0.12.1 — El evento que declara `hybridAlg` hibrido no puede degradarse a un
// sobre Ed25519-only valido: la mitad ML-DSA-65 es obligatoria (fail-closed).
describe("verifyProvenancePqc: sin downgrade silencioso a Ed25519-only", () => {
  const EVENT_HASH = "sha256:6fe0da841a23457d5f4d8ff2e3e339b2789f8fc145bea32921bc7ff0a06d2106";

  it("rechaza un sobre Ed25519-only valido en un evento marcado hibrido", async () => {
    const kp = await generateHybridKeyPair();
    const legacy = await signEd25519Only({
      domain: "apw-provenance",
      payload: EVENT_HASH,
      ed25519PrivateKeyJwk: kp.ed25519.privateKeyJwk,
    });
    expect(legacy.alg).toBe("ed25519");

    const result = await verifyProvenancePqc({
      evidence: {
        eventHash: EVENT_HASH,
        hybridAlg: PQC_HYBRID_ALG,
        hybridSignature: JSON.stringify(legacy),
        slhSeal: null,
      },
      ed25519PublicKey: kp.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: kp.mlDsa65.publicKeyB64u,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("hybrid_alg_downgrade");
  });

  it("sigue aceptando el sobre hibrido real sobre el mismo evento", async () => {
    const kp = await generateHybridKeyPair();
    const envelope = await signHybrid({
      domain: "apw-provenance",
      payload: EVENT_HASH,
      ed25519PrivateKeyJwk: kp.ed25519.privateKeyJwk,
      mlDsa65SecretKeyB64u: kp.mlDsa65.secretKeyB64u,
    });
    const result = await verifyProvenancePqc({
      evidence: {
        eventHash: EVENT_HASH,
        hybridAlg: PQC_HYBRID_ALG,
        hybridSignature: JSON.stringify(envelope),
        slhSeal: null,
      },
      ed25519PublicKey: kp.ed25519.publicKeyJwk,
      mlDsa65PublicKeyB64u: kp.mlDsa65.publicKeyB64u,
    });
    expect(result).toEqual({ ok: true, hybrid: true, seal: false });
  });
});
