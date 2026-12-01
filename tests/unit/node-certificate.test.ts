import { describe, it, expect } from "vitest";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { NODE_CERTIFICATE_SCHEMA, NODE_CERTIFICATE_DISCLAIMER, signNodeCertificate, verifyNodeCertificate, deriveNodeTrustTier } from "../../src/lib/node-certificate-core.mjs";
import { rawEd25519ToDidKey, OFFICIAL_PLUGIN_SIGNING_DIDS } from "../../src/lib/ed25519-signing-core.mjs";
import { computeExploreRanking } from "../../functions/_shared/explore-ranking.js";
import { readNodeTrust } from "../../functions/_shared/node-certificates.js";
import { onRequestPut as putConfig } from "../../functions/admin/api/node-certificates.js";
import { onRequestGet as getDid } from "../../functions/.well-known/did.json.js";
import { createSiteIdentityStore } from "@portaless/trust-storage-adapters";
import { generateApwDid } from "@verared/apw/did-apw";
import { migrateSqlite } from "@portaless/persistence-migrations/runner";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";
import { onRequestGet as getBlog } from "../../functions/blog/[slug].js";
import { onRequestGet as getLedger } from "../../functions/api/trust/ledger.json.js";

const now = Date.parse("2026-12-01T12:00:00Z");
async function issuer() {
  const keys = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  return { keys, did: rawEd25519ToDidKey(new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey))) };
}
function payload(did: string, overrides: any = {}) {
  return { schema: NODE_CERTIFICATE_SCHEMA, certId: "audit-1", subjectDid: "did:web:example.com", issuerDid: did, issuerName: "Independent auditor", tier: "certified", scope: ["key_custody", "editorial_process"], issuedAt: "2026-01-01T00:00:00Z", expiresAt: "2099-01-01T00:00:00Z", auditScopeDisclaimer: NODE_CERTIFICATE_DISCLAIMER, ...overrides };
}
describe("offline node certificates, multiple accredited issuers", () => {
  it("signs with CryptoKey or JWK and verifies canonical payloads, rejecting tamper/expiration/subject/issuer errors", async () => {
    const a = await issuer();
    const cert = await signNodeCertificate(payload(a.did), a.keys.privateKey);
    const options = { trustedCertifierDids: [a.did], subjectDid: cert.subjectDid, now };
    expect((await verifyNodeCertificate(cert, options)).valid).toBe(true);
    expect(await signNodeCertificate(payload(a.did), await crypto.subtle.exportKey("jwk", a.keys.privateKey))).toEqual(cert);
    expect((await verifyNodeCertificate({ ...cert, issuerName: "Tampered" }, options)).valid).toBe(false);
    expect((await verifyNodeCertificate({ ...cert, signature: "A".repeat(86) }, options)).valid).toBe(false);
    expect((await verifyNodeCertificate(cert, { ...options, now: Date.parse(cert.expiresAt) })).reason).toBe("expired");
    expect((await verifyNodeCertificate(cert, { ...options, now: 0 })).reason).toBe("not_yet_valid");
    expect((await verifyNodeCertificate(cert, { ...options, subjectDid: "did:web:other.test" })).reason).toBe("subject_mismatch");
    expect((await verifyNodeCertificate(cert, { ...options, trustedCertifierDids: [] })).reason).toBe("unaccredited_issuer");
    const unofficial = await signNodeCertificate(payload(a.did, { tier: "official" }), a.keys.privateKey);
    expect((await verifyNodeCertificate(unofficial, options)).reason).toBe("unofficial_issuer");
    await expect(signNodeCertificate(payload(a.did, { auditScopeDisclaimer: "Everything is true forever" }), a.keys.privateKey)).rejects.toThrow("invalid_audit_disclaimer");
    await expect(signNodeCertificate(payload(a.did), (await issuer()).keys.privateKey)).rejects.toThrow("issuer_key_mismatch");
  });

  it("coexists with two accredited certifiers and derives community/verified/certified/official without trusting raw certificates", async () => {
    const a = await issuer(), b = await issuer();
    const certificates = await Promise.all([a, b].map((i) => signNodeCertificate(payload(i.did), i.keys.privateKey)));
    const results = await Promise.all(certificates.map((cert) => verifyNodeCertificate(cert, { trustedCertifierDids: [a.did, b.did], now })));
    expect(results.every((r) => r.valid)).toBe(true);
    expect(deriveNodeTrustTier({ hasDid: true }).tier).toBe("community");
    expect(deriveNodeTrustTier({ hasDid: true, witnessCount: 3 }).tier).toBe("verified");
    expect(deriveNodeTrustTier({ hasDid: false, witnessCount: 100 }).tier).toBe("community");
    const derived = deriveNodeTrustTier({ hasDid: true, validCertificates: results });
    expect(derived.tier).toBe("certified");
    expect(derived.certificates).toHaveLength(2);
    expect(deriveNodeTrustTier({ hasDid: true, validCertificates: certificates }).tier).toBe("community");
    // Derivation consumes verifier results; no official private key is in fixtures.
    expect(deriveNodeTrustTier({ hasDid: true, validCertificates: [{ valid: true, certificate: { ...certificates[0], tier: "official", issuerDid: OFFICIAL_PLUGIN_SIGNING_DIDS[0] } }] }).tier).toBe("official");
  });

  it("caps a node audit bonus and never outranks strong community evidence with a weak certified node", () => {
    const strong = "/blog/strong/", weak = "/blog/weak/";
    const input = {
      attestations: Array.from({ length: 30 }, (_, i) => ({ sub: strong, iss: `did:web:v${i}.test`, val: 5, iat: now / 1000 })).concat([{ sub: weak, iss: "did:web:weak.test", val: 2, iat: now / 1000 }]),
      certifications: { [strong]: { certified: true, distinctIssuers: 30 } },
      provenanceByKey: { [strong]: { status: "revisada" }, [weak]: { status: "manual" } }, nowMs: now,
    };
    const baseline = computeExploreRanking(input);
    const ranked = computeExploreRanking({ ...input, nodeTrustByKey: { [strong]: { tier: "verified" }, [weak]: { tier: "certified" } } });
    expect(ranked.trustedOrder[0]).toBe(strong);
    expect(ranked.items[weak].trust.nodeTrustBonus).toBeGreaterThan(0);
    for (const key of [strong, weak]) {
      expect(ranked.items[key].trust.nodeTrustBonus).toBeLessThanOrEqual(.03);
      expect(ranked.items[key].trust.trustScore - baseline.items[key].trust.trustScore).toBeLessThanOrEqual(baseline.items[key].trust.trustScore * .03 + .0001);
    }
    expect(computeExploreRanking({ nodeTrustByKey: { [weak]: { tier: "official" } }, nowMs: now }).items).toEqual({});
  });

  for (const backend of ["sqlite", "d1"]) it(`stores accredited certificates in settings + signed site history (${backend}), rejects invalid imports and publishes only verified certificates`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "node-certificate-"));
    const db = new Database(join(dir, "node.db"));
    db.exec(readFileSync(join(__dirname, "../../schema.sql"), "utf8"));
    await migrateSqlite(join(dir, "node.db"), { skipBackup: true });
    function statement(sql: string, params: any[] = []): any {
      return { bind: (...values: any[]) => statement(sql, values), async run() { return db.prepare(sql).run(...params); }, async all() { return { results: db.prepare(sql).all(...params) }; }, async first() { return db.prepare(sql).get(...params) ?? null; } };
    }
    const d1 = { prepare: statement, async batch(statements: any[]) { return Promise.all(statements.map((s) => s.run())); } };
    const env = { ...(backend === "sqlite" ? { PORTALESS_SQLITE_PATH: join(dir, "node.db") } : { DB: d1 }), PORTALESS_SITE_IDENTITY_ENCRYPTION_KEY: Buffer.alloc(32, 8).toString("base64") };
    try {
      const store = await createSiteIdentityStore(env);
      const identity = await store.create("default", await generateApwDid("example.com"), "INTERNAL_AUTHOR_MUST_NOT_APPEAR");
      const a = await issuer(), b = await issuer();
      const config = { trustedCertifierDids: [a.did, b.did], certificates: await Promise.all([a, b].map((i) => signNodeCertificate(payload(i.did, { subjectDid: identity.did }), i.keys.privateKey))) };
      const put = (body: any, role = "admin") => putConfig({ env, data: { user: { role } }, request: new Request("https://example.com/admin/api/node-certificates", { method: "PUT", body: JSON.stringify(body) }) });
      expect((await put(config, "viewer")).status).toBe(403);
      expect((await put(config)).status).toBe(200);
      expect(db.prepare("SELECT COUNT(*) AS n FROM site_attestation_log").get().n).toBeGreaterThan(0);
      const nodeTrust = await readNodeTrust(env);
      expect(nodeTrust.tier).toBe("certified");
      expect(nodeTrust.certificates).toHaveLength(2);
      const document = await (await getDid({ env })).text();
      expect(JSON.parse(document).nodeCertificates).toHaveLength(2);
      expect(document).not.toContain("INTERNAL_AUTHOR_MUST_NOT_APPEAR");
      expect(document).toContain(NODE_CERTIFICATE_DISCLAIMER);
      const ledger = await getLedger({ env, request: new Request("https://example.com/api/trust/ledger.json") });
      expect((await ledger.json()).nodeTrust.tier).toBe("certified");
      const publications = await createPublicationsStore(env);
      for (const [slug, status, publishAt] of [["live", "published", null], ["draft", "draft", null], ["scheduled", "published", "2099-01-01T00:00:00Z"]]) {
        await publications.create({ slug, status, publishAt, title: "Certificate fixture", body: "Body", lang: "en", pubDate: "2026-01-01", updatedAt: "2026-01-01" });
      }
      publications.db?.close?.();
      const blog = (slug: string) => getBlog({ env, params: { slug }, request: new Request(`https://example.com/blog/${slug}`), next: async () => new Response("not_found", { status: 404 }) });
      const liveHtml = await (await blog("live")).text();
      expect(liveHtml).toContain('class="node-certificate-status"');
      expect(liveHtml).toContain(NODE_CERTIFICATE_DISCLAIMER);
      for (const slug of ["draft", "scheduled"]) {
        const hidden = await blog(slug);
        expect(hidden.status).toBe(404);
        expect(await hidden.text()).not.toContain("certificate-status");
      }
      expect((await put({ ...config, certificates: [{ ...config.certificates[0], subjectDid: "did:web:other.test" }] })).status).toBe(400);
      expect((await readNodeTrust(env)).certificates).toHaveLength(2);
      expect((await readNodeTrust(env, Date.parse("2100-01-01"))).tier).toBe("community");
      expect((await put({ ...config, certificates: [] })).status).toBe(200);
      const witness = db.prepare("INSERT INTO witness_observations (site_id, subject_did, witness_did, observed_seq, observed_head, anchored_ts, statement_jti, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      for (const [did, seq] of [[identity.did, 1], ["did:apw:peer1.test", 1], ["did:apw:peer1.test", 2], ["did:apw:peer2.test", 1], ["did:apw:peer3.test", 1]]) witness.run("default", identity.did, did, seq, "head", "2026-01-01", `jti-${did}-${seq}`, "2026-01-01");
      const verified = await readNodeTrust(env);
      expect(verified.tier).toBe("verified");
      expect(verified.witnessCount).toBe(3); // self and repeat observations cannot raise the tier
    } finally { if (db.open) db.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});
