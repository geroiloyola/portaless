import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { parsePublicationMarkdown, serializePublicationMarkdown } from "../../src/lib/github-direct-commit";
import { validateProvenanceFrontmatter } from "../../src/lib/publications";
import { displayProvenance, provenancePolicy } from "../../src/lib/provenance-policy-core.mjs";
import { readProvenancePolicy, savePublicationProvenance } from "../../functions/_shared/provenance-policy.js";
import { createSiteSettingsStore } from "../../functions/_shared/site-settings.js";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";
import { createProvenanceStore } from "../../functions/_shared/provenance-store.js";
import { onRequestGet as api } from "../../functions/api/provenance.js";
import { onRequestGet as llms } from "../../functions/llms.txt.js";
import { onRequestGet as did } from "../../functions/.well-known/did.json.js";
import { createSiteIdentityStore } from "@portaless/trust-storage-adapters";
import { generateApwDid } from "@verared/apw/did-apw";
import { rawEd25519ToDidKey } from "../../src/lib/ed25519-signing-core.mjs";
import { signProvenanceEvent } from "../../src/lib/provenance-core.mjs";

const runtime = "urn:apw:agent:openai:opencode:model:high";
const generatedAt = "2026-12-01T12:00:00Z";
describe("explicit provenance metadata and opt-out", () => {
  it("withholds legacy internal-account metadata without pretending that a redacted payload is verifiable offline", async () => {
    const dir = mkdtempSync(join(tmpdir(), "legacy-provenance-"));
    const env = { PORTALESS_SQLITE_PATH: join(dir, "node.db") };
    const db = new Database(env.PORTALESS_SQLITE_PATH);
    try {
      const pubs = await createPublicationsStore(env);
      await pubs.create({ slug: "legacy", title: "Legacy", body: "Text", status: "published", lang: "en", pubDate: generatedAt, updatedAt: generatedAt });
      pubs.db.close();
      const store = await createProvenanceStore(env);
      const keys = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
      const signer = { did: rawEd25519ToDidKey(new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey))), signBytes: (bytes: Uint8Array) => crypto.subtle.sign("Ed25519", keys.privateKey, bytes) };
      await store.upsertActor({ did: signer.did, type: "human", displayName: "Node" });
      const event = await signProvenanceEvent({ targetType: "publication", targetKey: "legacy", actorDid: signer.did, actorType: "human", action: "create", metadata: { by: "PRIVATE_ACCOUNT_ID" } }, signer);
      // Simulates an existing immutable v0.4 event, before writers stripped IDs.
      db.prepare("INSERT INTO provenance_events (event_id, target_type, target_key, actor_did, actor_type, action, prev_hash, event_hash, signature, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(event.event_id, event.target_type, event.target_key, event.actor_did, event.actor_type, event.action, event.prev_hash, event.event_hash, event.signature, JSON.stringify(event.metadata), event.created_at);
      store.db.close();
      const response = await api({ env, request: new Request("https://site.test/api/provenance?target=publication:legacy") });
      const text = await response.text();
      expect(text).not.toContain("PRIVATE_ACCOUNT_ID");
      const result = JSON.parse(text);
      expect(result.chainValid).toBeNull();
      expect(result.offlineVerifiable).toBe(false);
      expect(result.events[0].metadataRedacted).toBe(true);
    } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
  });
  it("round-trips runtime, UTC timestamp and display:false without folding them into a DID", () => {
    const provenance = { type: "auto" as const, dids: ["did:key:zExample"], agentName: "Agent", reviewedBy: "Editor", agentRuntime: runtime, generatedAt, display: false };
    const markdown = serializePublicationMarkdown({ slug: "example", title: "Example", body: "Body", status: "published", provenance });
    expect(parsePublicationMarkdown(markdown, "example").provenance).toEqual(provenance);
    for (const bad of ["did:key:zExample:runtime", "urn:BAD:value", "urn:x:<script>", "not-a-urn"]) expect(validateProvenanceFrontmatter({ ...provenance, agentRuntime: bad }).valid).toBe(false);
    for (const bad of ["yesterday", "2026-12-01", "2026-02-30T12:00:00Z", "2026-12-01T12:00:00+01:00"]) expect(validateProvenanceFrontmatter({ ...provenance, generatedAt: bad }).valid).toBe(false);
    expect(validateProvenanceFrontmatter({ ...provenance, dids: ["did:key:zExample:urn:apw:agent:provider"] }).valid).toBe(false);
    expect(displayProvenance(provenancePolicy(), provenance)).toBe(false);
    expect(displayProvenance({ enabled: false, displayPublic: true }, {})).toBe(true);
  });

  for (const backend of ["sqlite", "d1"]) it(`persists an explicit node opt-out with ${backend}, stops all writers and exposes claims without hiding history`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "provenance-policy-"));
    const db = new Database(join(dir, "node.db"));
    db.exec(readFileSync(join(__dirname, "../../schema.sql"), "utf8"));
    const d1 = { async batch(statements: any[]) { return Promise.all(statements.map((s) => s.run())); }, prepare(sql: string) { return {
      async all() { return { results: db.prepare(sql).all() }; },
      async run() { return db.prepare(sql).run(); },
      async first() { return db.prepare(sql).get() ?? null; },
      bind(...params: unknown[]) { return {
      async run() { return db.prepare(sql).run(...params); },
      async all() { return { results: db.prepare(sql).all(...params) }; },
      async first() { return db.prepare(sql).get(...params) ?? null; },
    }; } }; } };
    const env = backend === "sqlite" ? { PORTALESS_SQLITE_PATH: join(dir, "node.db"), PORTALESS_SITE_IDENTITY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") } : { DB: d1, PORTALESS_SITE_IDENTITY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") };
    try {
      const settings = await createSiteSettingsStore(env);
      expect(await readProvenancePolicy(env)).toEqual({ enabled: true, displayPublic: true });
      await settings.set("provenance_enabled", "false");
      await settings.set("provenance_display_public", "false");
      settings.db?.close?.();
      const store = await createPublicationsStore(env);
      await store.create({ slug: "example", title: "Example", body: "Body", status: "published", lang: "en", pubDate: generatedAt, updatedAt: generatedAt });
      await store.create({ slug: "secret", title: "Secret", body: "Body", status: "draft", lang: "en", pubDate: generatedAt, updatedAt: generatedAt });
      store.db?.close?.();
      await savePublicationProvenance(env, "example", { type: "auto", dids: [], agentRuntime: runtime, generatedAt, display: false });
      const provenance = await createProvenanceStore(env);
      expect(await provenance.appendProvenanceEvent({ targetType: "publication", targetKey: "example" })).toBeNull();
      expect(await provenance.countEvents("publication", "example")).toBe(0);
      provenance.db?.close?.();
      const publicApi = await api({ env, request: new Request("https://site.test/api/provenance?target=publication:example") });
      const payload = await publicApi.json();
      expect(payload.provenancePolicy).toEqual({ enabled: false, displayPublic: false });
      expect(payload.provenance.agentRuntime).toBe(runtime);
      expect(publicApi.status).toBe(200);
      expect((await api({ env, request: new Request("https://site.test/api/provenance?target=publication:secret") })).status).toBe(404);
      // Empty DB page list must not suppress explicit opt-out claims.
      const llmsResponse = await llms({ env, request: new Request("https://site.test/llms.txt"), next: async () => new Response("# Site\n") });
      expect(await llmsResponse.text()).toContain("enabled=false; displayPublic=false");
      const identityStore = await createSiteIdentityStore(env);
      await identityStore.create("default", await generateApwDid("site.test"), "private-account-id");
      const document = await did({ env });
      const text = await document.text();
      expect(JSON.parse(text).portalessClaims.provenancePolicy).toEqual({ enabled: false, displayPublic: false });
      expect(text).not.toContain("private-account-id");
    } finally { if (db.open) db.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});
