// v22 — Fase 5: economia de confianza.
//   - Ranking de /explore.json por confianza verificable (wilson ponderado F4 +
//     certification + provenance) con bloque `trust` por item, sin author_id.
//   - GET /api/trust/ledger.json: 200 abierto por defecto; con paywall activo
//     402 Payment Required sin pago y 200 con X-Payment valido o token MCP;
//     fail-closed en drafts/privados y jamas author_id.
//   - evaluateLedgerAccess (puro): open / mcp-token / payment / deny.
import Database from "better-sqlite3";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { migrateSqlite } from "../../packages/persistence-migrations/src/runner";
import { computeExploreRanking, normalizeExploreKey, wilsonLowerBound } from "../../functions/_shared/explore-ranking.js";
import {
  evaluateLedgerAccess,
  matchesMcpTokenHash,
  parsePaymentHeader,
  parseBearerToken,
  buildLedgerPayload,
  readTrustLedger,
} from "@portaless/trust-storage-adapters/trust-ledger";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";
import { onRequestGet as ledgerGet } from "../../functions/api/trust/ledger.json.js";
import { buildExploreRankingPayload } from "../../functions/explore.json.js";

const root = join(__dirname, "../..");
const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

async function envWithDb() {
  const dir = mkdtempSync(join(tmpdir(), "portaless-econ-"));
  cleanup.push(dir);
  const dbPath = join(dir, "data.sqlite");
  const boot = new Database(dbPath);
  boot.exec(readFileSync(join(root, "schema.sql"), "utf8"));
  boot.close();
  await migrateSqlite(dbPath);
  const env: any = { PORTALESS_SQLITE_PATH: dbPath };
  const pubs = await createPublicationsStore(env);
  const now = new Date().toISOString();
  await pubs!.create({ slug: "post-good", title: "Bueno", description: "", body: "x", flairs: [], status: "published", lang: "es", pubDate: now, authorId: "SECRET_AUTHOR_7", updatedAt: now, updatedBy: "SECRET_AUTHOR_7" });
  await pubs!.create({ slug: "post-slop", title: "Slop", description: "", body: "x", flairs: [], status: "published", lang: "es", pubDate: now, authorId: "SECRET_AUTHOR_7", updatedAt: now, updatedBy: "SECRET_AUTHOR_7" });
  await pubs!.create({ slug: "post-draft", title: "Draft", description: "", body: "x", flairs: [], status: "draft", lang: "es", pubDate: now, authorId: "SECRET_AUTHOR_7", updatedAt: now, updatedBy: "SECRET_AUTHOR_7" });
  pubs!.db?.close?.();
  return { env, dbPath };
}

function seed(dbPath: string, fn: (db: Database.Database) => void) {
  const db = new Database(dbPath);
  fn(db);
  db.close();
}

function setProvenance(dbPath: string, slug: string, status: string) {
  seed(dbPath, (db) => {
    db.prepare("UPDATE publications SET provenance = ?, provenance_head = ? WHERE slug = ?").run(status, "a".repeat(64), slug);
  });
}

function addAttestation(dbPath: string, iss: string, slug: string, val: number, jti: string) {
  seed(dbPath, (db) => {
    db.prepare(
      "INSERT OR IGNORE INTO community_attestations (iss, jti, site_id, sub, category, val, iat, jws, received_at) VALUES (?, ?, 'default', ?, 'content_accuracy', ?, 1700000000, 'jws', '2026-11-30')"
    ).run(iss, jti, `publication:${slug}`, val);
  });
}

function addReputation(dbPath: string, did: string, weight: number, type = "human") {
  seed(dbPath, (db) => {
    db.prepare(
      "INSERT INTO voter_reputation (did, actor_type, conduct_score, witness_count, verified_group, reputation_weight, computed_at) VALUES (?, ?, 1, 2, 0, ?, '2026-11-30') ON CONFLICT(did) DO UPDATE SET reputation_weight = excluded.reputation_weight"
    ).run(did, type, weight);
    db.prepare(
      "INSERT INTO actors (did, type, display_name, verification, created_at, updated_at) VALUES (?, ?, ?, 'verified', '2026-11-30', '2026-11-30') ON CONFLICT(did) DO NOTHING"
    ).run(did, type, did.slice(0, 12));
  });
}

describe("ranking /explore.json por confianza verificable", () => {
  it("prioriza contenido revisado + certificado por DIDs con reputacion sobre slop con votos Sybil; bloque trust por item; sin author_id", async () => {
    const { env, dbPath } = await envWithDb();
    setProvenance(dbPath, "post-good", "revisada");
    // post-good: 4 emisores con peso 0.9 y val 5 -> certificado
    for (let i = 0; i < 4; i++) {
      addReputation(dbPath, `did:apw:good${i}.example.com`, 0.9);
      addAttestation(dbPath, `did:apw:good${i}.example.com`, "post-good", 5, `jg-${i}`);
    }
    // post-slop: 5 votos Sybil (peso 0.15) val 5 -> NO certificado, pero votos brutos altos
    for (let i = 0; i < 5; i++) {
      addReputation(dbPath, `did:key:zSyb${i}`, 0.15);
      addAttestation(dbPath, `did:key:zSyb${i}`, "post-slop", 5, `js-${i}`);
      seed(dbPath, (db) => {
        db.prepare(
          "INSERT INTO content_votes (target_key, voter_did, vote, jti, issued_at, signature, updated_at) VALUES (?, ?, 1, ?, '2026-11-30', 'sig', '2026-11-30') ON CONFLICT(target_key, voter_did) DO UPDATE SET vote = 1"
        ).run(`/blog/post-slop/`, `did:key:zSyb${i}`, `jv-${i}`);
      });
    }

    const payload = await buildExploreRankingPayload(env, Date.now());
    // las atestaciones llegan con sub "publication:<slug>" y los votos con
    // "/blog/<slug>/": ambos keys deben tener bloque trust
    const goodKey = normalizeExploreKey("publication:post-good")!;
    const slopKey = normalizeExploreKey("/blog/post-slop/")!;
    expect(payload.items[goodKey]).toBeTruthy();
    expect(payload.items[slopKey]).toBeTruthy();
    // bloque trust por item
    expect(payload.items[goodKey].trust.provenanceStatus).toBe("revisada");
    expect(payload.items[goodKey].trust.certified).toBe(true);
    expect(payload.items[goodKey].trust.scoreOutOf10).toBe(10);
    expect(payload.items[goodKey].trust.distinctIssuers).toBe(4);
    expect(payload.items[slopKey].trust.certified).toBe(false);
    // el bueno queda primero en trustedOrder
    expect(payload.trustedOrder[0]).toBe(goodKey);
    expect(payload.trustedOrder.indexOf(goodKey)).toBeLessThan(payload.trustedOrder.indexOf(slopKey));
    // jamas author_id
    expect(JSON.stringify(payload)).not.toContain("author_id");
    expect(JSON.stringify(payload)).not.toContain("SECRET_AUTHOR_7");
    // draft jamas aparece
    expect(payload.items[normalizeExploreKey("/blog/post-draft/")!]).toBeUndefined();
  });

  it("computeExploreRanking sigue compatible con sort hot/new (sin trust inputs) y wilsonLowerBound sigue exportado", () => {
    const r = computeExploreRanking({ attestations: [{ iss: "did:apw:a", sub: "/pages/x/", category: "content_accuracy", val: 5, iat: 1 }], nowMs: Date.now() });
    expect(r.items["/pages/x/"].trust).toBeTruthy();
    expect(r.trustedOrder).toEqual(["/pages/x/"]);
    expect(wilsonLowerBound(1, 1)).toBeLessThan(wilsonLowerBound(20, 20));
  });
});

describe("evaluateLedgerAccess (puro)", () => {
  it("paywall off -> allow open; on sin pago -> deny; con X-Payment valido -> allow; con token MCP -> allow", () => {
    expect(evaluateLedgerAccess({ paywall: { enabled: false } }).allow).toBe(true);
    const pw = { enabled: true, priceSats: 21, scheme: "portaless-pay-per-crawl/v1" };
    expect(evaluateLedgerAccess({ paywall: pw }).allow).toBe(false);
    expect(evaluateLedgerAccess({ paywall: pw, bearerTokenHash: "a".repeat(64), mcpTokenHashes: new Set(["a".repeat(64)]) }).allow).toBe(true);
    expect(
      evaluateLedgerAccess({ paywall: pw, paymentHeader: "portaless-pay-per-crawl/v1 dGVzdC1yZWNlaXB0LTEyMzQ1" }).allow
    ).toBe(false); // receipt syntax is not proof of settlement
    expect(evaluateLedgerAccess({ paywall: pw, paymentHeader: "otro-scheme dGVzdC1yZWNlaXB0LTEyMzQ1" }).allow).toBe(false);
    expect(evaluateLedgerAccess({ paywall: pw, paymentHeader: "portaless-pay-per-crawl/v1 short" }).allow).toBe(false);
    expect(parseBearerToken("Bearer tok123")).toBe("tok123");
    expect(parseBearerToken("Basic x")).toBeNull();
    expect(parsePaymentHeader("scheme receipt")).toEqual({ scheme: "scheme", receipt: "receipt" });
    expect(parsePaymentHeader("malformed")).toBeNull();
  });

  it("compares all SHA-256 hash candidates without short circuit or Set.has", () => {
    const hashes = new Set(["a".repeat(64), "b".repeat(64)]);
    hashes.has = () => { throw new Error("content-dependent lookup forbidden"); };
    const visits: string[] = [];
    function* candidates() { for (const hash of hashes) { visits.push(hash); yield hash; } }
    expect(matchesMcpTokenHash("a".repeat(64), candidates())).toBe(true);
    expect(visits).toHaveLength(2);
    expect(matchesMcpTokenHash("b".repeat(64), hashes)).toBe(true);
    expect(matchesMcpTokenHash("c".repeat(64), hashes)).toBe(false);
    expect(matchesMcpTokenHash("abc", new Set(["abc"]))).toBe(false);
  });

  it("buildLedgerPayload pagina catalog/reputation con limit/offset", () => {
    const p = buildLedgerPayload({ scope: "catalog", limit: 2, offset: 1, catalog: [{ slug: "a" }, { slug: "b" }, { slug: "c" }], reputation: [] });
    expect(p.catalog.total).toBe(3);
    expect(p.catalog.items).toEqual([{ slug: "b" }, { slug: "c" }]);
    expect(p.reputation).toBeUndefined();
  });
});

describe("GET /api/trust/ledger.json", () => {
  const get = (env: any, query = "", headers: Record<string, string> = {}) =>
    ledgerGet({ env, request: new Request(`https://x.test/api/trust/ledger.json${query}`, { headers }) } as never);

  it("abierto por defecto: 200 con catalog (solo live, con provenance+certification) y reputation; jamas author_id ni drafts", async () => {
    const { env, dbPath } = await envWithDb();
    setProvenance(dbPath, "post-good", "revisada");
    addReputation(dbPath, "did:apw:good0.example.com", 0.9);
    addAttestation(dbPath, "did:apw:good0.example.com", "post-good", 5, "lg-0");

    const res = await get(env);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("author_id");
    expect(text).not.toContain("SECRET_AUTHOR_7");
    const body = JSON.parse(text);
    expect(body.schema).toBe("portaless-trust-ledger/v1");
    const slugs = body.catalog.items.map((c: any) => c.slug);
    expect(slugs).toContain("post-good");
    expect(slugs).toContain("post-slop");
    expect(slugs).not.toContain("post-draft"); // fail-closed
    const good = body.catalog.items.find((c: any) => c.slug === "post-good");
    expect(good.provenanceStatus).toBe("revisada");
    expect(good.provenanceHead).toMatch(/^[a-f0-9]{64}$/);
    expect(good.certification.attestationCount).toBe(1);
    expect(body.reputation.items.length).toBeGreaterThan(0);
    expect(body.reputation.items[0].reputationWeight).toBeGreaterThan(0);

    // scope + paginacion
    const repOnly = JSON.parse(await (await get(env, "?scope=reputation&limit=1&offset=0")).text());
    expect(repOnly.catalog).toBeUndefined();
    expect(repOnly.reputation.items.length).toBe(1);
    expect((await get(env, "?scope=bogus")).status).toBe(400);
  });

  it("paywall activo: 402 con cabeceras claras sin pago; 200 con X-Payment valido; 200 con token MCP autorizado", async () => {
    const { env, dbPath } = await envWithDb();
    seed(dbPath, (db) => {
      db.prepare("INSERT INTO site_settings (key, value, updated_at) VALUES ('trust_ledger_paywall', ?, '2026-11-30') ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(JSON.stringify({ enabled: true, priceSats: 21, scheme: "portaless-pay-per-crawl/v1" }));
      // token MCP autorizado (hash sha256 de "tok-mcp-valido")
    });
    const { createHash } = await import("node:crypto");
    const tokenHash = createHash("sha256").update("tok-mcp-valido").digest("hex");
    seed(dbPath, (db) => {
      db.prepare("INSERT INTO mcp_agent_tokens (token_hash, agent_key_id, display_name, created_at, revoked) VALUES (?, 'agente-1', 'Agente', '2026-11-30', 0)").run(tokenHash);
    });

    // sin pago -> 402
    const denied = await get(env);
    expect(denied.status).toBe(402);
    expect(denied.headers.get("www-authenticate")).toContain("Payment");
    expect(denied.headers.get("x-payment-required")).toBe("true");
    const deniedBody = JSON.parse(await denied.text());
    expect(deniedBody.error).toBe("payment_required");
    expect(deniedBody.scheme).toBe("portaless-pay-per-crawl/v1");
    expect(deniedBody.priceSats).toBe(21);
    expect(deniedBody.instructions.header).toBe("x-payment");
    // el 402 no filtra contenido restringido
    expect(JSON.stringify(deniedBody)).not.toContain("post-good");

    // Arbitrary receipts, including syntactically valid ones, never authorize.
    for (const receipt of ["AAAAAAAAAAAAAAAA", "portaless-pay-per-crawl/v1 AAAAAAAAAAAAAAAA", "portaless-pay-per-crawl/v1 dGVzdC1yZWNlaXB0LTEyMzQ1Njc4"]) {
      expect((await get(env, "", { "x-payment": receipt })).status).toBe(402);
    }
    // Host-configured settlement verifier: exercise the success, rejection,
    // unavailable and non-boolean cases. No request field can configure it.
    const verify = vi.fn(async () => true);
    const paidEnv = { ...env, TRUST_LEDGER_PAYMENT_VERIFIER: { verify } };
    const paid = await get(paidEnv, "", { "x-payment": "portaless-pay-per-crawl/v1 dGVzdC1yZWNlaXB0LTEyMzQ1Njc4" });
    expect(paid.status).toBe(200);
    expect(paid.headers.get("cache-control")).toBe("private, no-store");
    expect(verify).toHaveBeenCalledWith(expect.objectContaining({ priceSats: 21, scope: "all", paymentContext: { method: "GET", url: "https://x.test/api/trust/ledger.json" } }));
    expect(JSON.parse(await paid.text()).catalog.items.length).toBeGreaterThan(0);
    for (const verify of [async () => false, async () => "true", async () => { throw new Error("secret receipt"); }]) {
      const response = await get({ ...env, TRUST_LEDGER_PAYMENT_VERIFIER: { verify } }, "", { "x-payment": "portaless-pay-per-crawl/v1 AAAAAAAAAAAAAAAA" });
      expect(response.status).toBe(402);
      expect(await response.text()).not.toContain("secret receipt");
    }

    // con token MCP autorizado -> 200
    const mcp = await get(env, "", { authorization: "Bearer tok-mcp-valido" });
    expect(mcp.status).toBe(200);
    expect(mcp.headers.get("cache-control")).toBe("private, no-store");

    // X-Payment invalido -> 402
    const badPay = await get(env, "", { "x-payment": "portaless-pay-per-crawl/v1 corto" });
    expect(badPay.status).toBe(402);
  });

  it("readTrustLedger sin DB -> ledger vacio 200 (degradacion silenciosa)", async () => {
    const { access, payload } = await readTrustLedger({}, { scope: "all" });
    expect(access.allow).toBe(true);
    expect(payload.catalog.items).toEqual([]);
    expect(payload.reputation.items).toEqual([]);
  });
});
