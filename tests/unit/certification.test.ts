// v22 — Fase 4: certificacion comunitaria (eje ortogonal a provenance).
// Cubre: motor puro (Sybil bloqueado por peso F4, certificacion legitima,
// agente etiquetado como agent), API /api/certification fail-closed (404 en
// draft/privado/futuro, sin DB, jamas author_id), embed en /api/provenance y
// /publications.json, historial /blog/[slug]/history con ambos bloques y
// render del badge compuesto (honesto: sin umbral solo conteo crudo).
import Database from "better-sqlite3";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { migrateSqlite } from "../../packages/persistence-migrations/src/runner";
import { computeCertification, certificationSummary, targetSubVariants } from "../../src/lib/certification-core.mjs";
import { renderCertificationBadgeHtml } from "../../src/lib/publications";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";
import { createProvenanceStore } from "../../functions/_shared/provenance-store.js";
import { onRequestGet as certificationApiGet } from "../../functions/api/certification.js";
import { onRequestGet as provenanceApiGet } from "../../functions/api/provenance.js";
import { onRequestGet as publicationsJsonGet } from "../../functions/publications.json.js";
import { onRequestGet as historyGet } from "../../functions/blog/[slug]/history.js";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { rawEd25519ToDidKey } from "../../src/lib/ed25519-signing-core";

const root = join(__dirname, "../..");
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

async function envWithDb() {
  const dir = mkdtempSync(join(tmpdir(), "portaless-cert-"));
  cleanup.push(dir);
  const dbPath = join(dir, "data.sqlite");
  const boot = new Database(dbPath);
  boot.exec(readFileSync(join(root, "schema.sql"), "utf8"));
  boot.close();
  await migrateSqlite(dbPath);
  const env: any = { PORTALESS_SQLITE_PATH: dbPath };
  const pubs = await createPublicationsStore(env);
  const now = new Date().toISOString();
  await pubs!.create({ slug: "post-live", title: "Live", description: "", body: "hola", flairs: [], status: "published", lang: "es", pubDate: now, authorId: "SECRET_AUTHOR_ID_9", updatedAt: now, updatedBy: "SECRET_AUTHOR_ID_9" });
  await pubs!.create({ slug: "post-draft", title: "Draft", description: "", body: "x", flairs: [], status: "draft", lang: "es", pubDate: now, authorId: "SECRET_AUTHOR_ID_9", updatedAt: now, updatedBy: "SECRET_AUTHOR_ID_9" });
  await pubs!.create({ slug: "post-future", title: "Future", description: "", body: "", flairs: [], status: "published", lang: "es", pubDate: now, publishAt: new Date(Date.now() + 86_400_000).toISOString(), authorId: "SECRET_AUTHOR_ID_9", updatedAt: now, updatedBy: "SECRET_AUTHOR_ID_9" });
  pubs!.db?.close?.();
  return { env, dbPath };
}

function insertAttestation(dbPath: string, { iss, jti, sub, val, iat = 1_700_000_000, category = "content_accuracy" }) {
  const db = new Database(dbPath);
  db.prepare(
    "INSERT OR IGNORE INTO community_attestations (iss, jti, site_id, sub, category, val, iat, jws, emitter_first_seen_iat, received_at) VALUES (?, ?, 'default', ?, ?, ?, ?, 'jws', NULL, '2026-11-30')"
  ).run(iss, jti, sub, category, val, iat);
  db.close();
}

function insertReputation(dbPath: string, did: string, weight: number, actorType = "human") {
  const db = new Database(dbPath);
  db.prepare(
    "INSERT INTO voter_reputation (did, actor_type, conduct_score, witness_count, verified_group, reputation_weight, computed_at) VALUES (?, ?, 1, 3, 0, ?, '2026-11-30') ON CONFLICT(did) DO UPDATE SET reputation_weight = excluded.reputation_weight"
  ).run(did, actorType, weight);
  db.close();
}

function insertActor(dbPath: string, did: string, type: string, displayName: string) {
  const db = new Database(dbPath);
  db.prepare(
    "INSERT INTO actors (did, type, display_name, verification, members_json, created_at, updated_at) VALUES (?, ?, ?, NULL, NULL, '2026-11-30', '2026-11-30') ON CONFLICT(did) DO UPDATE SET type = excluded.type, display_name = excluded.display_name"
  ).run(did, type, displayName);
  db.close();
}

const apiGet = (env: any, target: string) =>
  certificationApiGet({ env, request: new Request(`https://x.test/api/certification?target=${encodeURIComponent(target)}`) } as never);

describe("certification-core (puro)", () => {
  it("targetSubVariants mapea publication -> publication:slug, /blog/slug/, slug", () => {
    expect(targetSubVariants("publication", "mi-post")).toEqual(["publication:mi-post", "/blog/mi-post/", "mi-post"]);
  });

  it("ataque Sybil bloqueado: 5 did:key nuevos con val=5 -> certified false por peso F4 insuficiente", () => {
    const attestations = [];
    const weights: Record<string, number> = {};
    for (let i = 0; i < 5; i++) {
      const iss = `did:key:zSybil${i}`;
      weights[iss] = 0.15; // tope anti-Sybil (Fase 3)
      attestations.push({ iss, sub: "publication:post-live", category: "content_accuracy", val: 5, iat: 1_700_000_000 + i });
    }
    const cert = computeCertification({ attestations, weights, actors: {}, witnessCount: 0 });
    expect(cert.distinctIssuers).toBe(5);
    expect(cert.totalReputationWeight).toBe(0.75);
    expect(cert.meanVal).toBe(5);
    expect(cert.certified).toBe(false); // 0.75 < minReputationWeight 2.0
    const summary = certificationSummary(cert);
    expect(summary!.certified).toBe(false);
    expect(summary!.attestationCount).toBe(5); // solo conteo crudo
  });

  it("certificacion legitima: 4 emisores con peso 0.9, val 5 -> certified true, score /10 correcto", () => {
    const attestations = [];
    const weights: Record<string, number> = {};
    const actors: Record<string, any> = {};
    for (let i = 0; i < 4; i++) {
      const iss = `did:apw:verifier${i}.example.com`;
      weights[iss] = 0.9;
      actors[iss] = { type: "human", displayName: `Verifier ${i}` };
      attestations.push({ iss, sub: "publication:post-live", category: "content_accuracy", val: 5, iat: 1_700_000_000 + i });
    }
    const cert = computeCertification({ attestations, weights, actors, witnessCount: 3 });
    expect(cert.certified).toBe(true);
    expect(cert.totalReputationWeight).toBe(3.6);
    expect(cert.scoreOutOf10).toBe(10);
    expect(cert.meanVal).toBe(5);
    expect(cert.wilsonScore).toBeGreaterThan(0.8);
    expect(cert.witnessCount).toBe(3);
    expect(cert.attestations[0].displayName).toContain("Verifier");
  });

  it("dedup por emisor (Set de iss): reemitir agrega, no duplica; gana la vigente (mayor iat)", () => {
    const iss = "did:apw:v.example.com";
    const attestations = [
      { iss, sub: "publication:p", category: "content_accuracy", val: 1, iat: 100 },
      { iss, sub: "publication:p", category: "content_accuracy", val: 5, iat: 200 },
    ];
    const cert = computeCertification({ attestations, weights: { [iss]: 1 }, actors: {} });
    expect(cert.distinctIssuers).toBe(1);
    expect(cert.meanVal).toBe(5);
  });

  it("agente atestiguando aparece como actorType 'agent', nunca 'human'", () => {
    const iss = "did:key:zAgent1";
    const cert = computeCertification({
      attestations: [{ iss, sub: "publication:p", category: "content_accuracy", val: 5, iat: 1 }],
      weights: { [iss]: 0.9 },
      actors: { [iss]: { type: "agent", displayName: "Bot" } },
    });
    expect(cert.attestations[0].actorType).toBe("agent");
  });
});

describe("GET /api/certification fail-closed y honesto", () => {
  it("certified solo con peso F4 suficiente; sin umbral solo conteo crudo; 404 en draft/futuro/inexistente/sin DB; jamas author_id", async () => {
    const { env, dbPath } = await envWithDb();
    // post-live: 5 emisores Sybil (0.15 c/u) -> NO certificado
    for (let i = 0; i < 5; i++) {
      const iss = `did:key:zSyb${i}`;
      insertActor(dbPath, iss, "human", `Syb ${i}`);
      insertReputation(dbPath, iss, 0.15);
      insertAttestation(dbPath, { iss, jti: `j-syb-${i}`, sub: "publication:post-live", val: 5 });
    }
    const res = await apiGet(env, "publication:post-live");
    expect(res.status).toBe(200);
    const bodyText = await res.text();
    expect(bodyText).not.toContain("author_id");
    expect(bodyText).not.toContain("SECRET_AUTHOR_ID_9");
    const body = JSON.parse(bodyText);
    expect(body.certified).toBe(false);
    expect(body.attestationCount).toBe(5); // conteo crudo expuesto
    expect(body.attestations).toEqual([]); // sin badge: no se lista detalle en la API

    // ahora 4 emisores con buena reputacion -> certificado
    for (let i = 0; i < 4; i++) {
      const iss = `did:apw:good${i}.example.com`;
      insertActor(dbPath, iss, i === 3 ? "agent" : "human", i === 3 ? "Agent Verifier" : `Good ${i}`);
      insertReputation(dbPath, iss, 0.9, i === 3 ? "agent" : "human");
      insertAttestation(dbPath, { iss, jti: `j-good-${i}`, sub: "/blog/post-live/", val: 5 });
    }
    const res2 = await apiGet(env, "publication:post-live");
    const body2 = JSON.parse(await res2.text());
    expect(body2.certified).toBe(true);
    expect(body2.scoreOutOf10).toBe(10);
    expect(body2.distinctIssuers).toBe(9); // 5 sybil + 4 buenos, dedup por iss
    expect(body2.attestations.length).toBe(9);
    const agentAtt = body2.attestations.find((a: any) => a.iss === "did:apw:good3.example.com");
    expect(agentAtt.actorType).toBe("agent"); // jamas human

    // fail-closed
    expect((await apiGet(env, "publication:post-draft")).status).toBe(404);
    expect((await apiGet(env, "publication:post-future")).status).toBe(404);
    expect((await apiGet(env, "publication:no-existe")).status).toBe(404);
    expect((await apiGet(env, "vote:algo")).status).toBe(404);
    const noDb = await apiGet({}, "publication:post-live");
    expect(noDb.status).toBe(404);
    const bad = await certificationApiGet({ env, request: new Request("https://x.test/api/certification?target=zzz") } as never);
    expect(bad.status).toBe(400);
  });
});

describe("embed de certification en /api/provenance y /publications.json", () => {
  it("/api/provenance incluye certification y jamas author_id; /publications.json incluye certification solo en live", async () => {
    const { env, dbPath } = await envWithDb();
    const signer = makeSigner();
    const prov = await createProvenanceStore(env);
    await prov!.upsertActor({ did: signer.did, type: "human", displayName: "Nodo", verification: "node_key" });
    await prov!.appendProvenanceEvent({ targetType: "publication", targetKey: "post-live", actorDid: signer.did, actorType: "human", action: "publish", signer });
    prov!.db?.close?.();

    const iss = "did:apw:good.example.com";
    insertActor(dbPath, iss, "human", "Verifier");
    insertReputation(dbPath, iss, 0.9);
    insertAttestation(dbPath, { iss, jti: "j-1", sub: "publication:post-live", val: 5 });

    const provRes = await provenanceApiGet({ env, request: new Request("https://x.test/api/provenance?target=publication:post-live") } as never);
    expect(provRes.status).toBe(200);
    const provText = await provRes.text();
    expect(provText).not.toContain("author_id");
    const provBody = JSON.parse(provText);
    expect(provBody.certification).toBeTruthy();
    expect(provBody.certification.certified).toBe(false); // 1 emisor < 4
    expect(provBody.certification.attestationCount).toBe(1);

    const pubsRes = await publicationsJsonGet({ env, request: new Request("https://x.test/publications.json") } as never);
    const pubsBody = JSON.parse(await pubsRes.text());
    expect(pubsBody.publications.find((p: any) => p.slug === "post-draft")).toBeUndefined();
    const live = pubsBody.publications.find((p: any) => p.slug === "post-live");
    expect(live.certification.attestationCount).toBe(1);
    expect(JSON.stringify(pubsBody)).not.toContain("SECRET_AUTHOR_ID_9");
  });
});

describe("historial /blog/[slug]/history con ambos bloques", () => {
  it("seccion 1 provenance + seccion 2 atestaciones con did_name, tipo, /10 y peso F4; 404 en draft", async () => {
    const { env, dbPath } = await envWithDb();
    const signer = makeSigner();
    const prov = await createProvenanceStore(env);
    await prov!.upsertActor({ did: signer.did, type: "human", displayName: "Autor Nodo", verification: "node_key" });
    await prov!.appendProvenanceEvent({ targetType: "publication", targetKey: "post-live", actorDid: signer.did, actorType: "human", action: "create", signer });
    prov!.db?.close?.();

    const iss = "did:apw:witness.example.com";
    insertActor(dbPath, iss, "agent", "Agente Verifier");
    insertReputation(dbPath, iss, 0.9, "agent");
    insertAttestation(dbPath, { iss, jti: "j-h1", sub: "publication:post-live", val: 4 });

    const ctx = (slug: string) => ({
      env,
      params: { slug },
      request: new Request(`https://x.test/blog/${slug}/history`),
      next: async () => new Response("next", { status: 404 }),
    }) as never;

    const ok = await historyGet(ctx("post-live"));
    expect(ok.status).toBe(200);
    const html = await ok.text();
    expect(html).toContain("prov-timeline");
    expect(html).toContain("Autor Nodo");
    // seccion 2: atestaciones con did_name, tipo agent, nota /10 y peso
    expect(html).toContain("prov-attestation");
    expect(html).toContain("Agente Verifier");
    expect(html).toContain(">agent<");
    expect(html).toContain("8.0/10");
    expect(html).toContain("w=0.9");
    expect(html).not.toContain("SECRET_AUTHOR_ID_9");
    expect(html).not.toContain("author_id");

    const draft = await historyGet(ctx("post-draft"));
    expect(draft.status).toBe(404);
  });
});

describe("badge compuesto (honesto)", () => {
  it("certified -> 'Certificada · X/10 · N DIDs'; sin umbral -> solo 'N atestaciones'; null -> vacio", () => {
    const certified = renderCertificationBadgeHtml({ certified: true, scoreOutOf10: 9.2, distinctIssuers: 5 }, { lang: "es" });
    expect(certified).toContain("Certificada · 9.2/10 · 5 DIDs");
    expect(certified).toContain("badge-certified");
    expect(certified).toContain("garantía de veracidad"); // wording honesto en title
    const notCertified = renderCertificationBadgeHtml({ certified: false, scoreOutOf10: 8, distinctIssuers: 5 }, { lang: "es" });
    expect(notCertified).toContain("5 atestaciones");
    expect(notCertified).not.toContain("Certificada");
    expect(renderCertificationBadgeHtml(null)).toBe("");
    expect(renderCertificationBadgeHtml({ certified: false, distinctIssuers: 0 })).toBe("");
    const en = renderCertificationBadgeHtml({ certified: true, scoreOutOf10: 9.2, distinctIssuers: 5 }, { lang: "en" });
    expect(en).toContain("Certified · 9.2/10 · 5 DIDs");
  });
});
