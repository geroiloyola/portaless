// v22 — Fase 3: grupos (organizacion/comunidad), reputacion anti-Sybil F4.
// La migracion se verifica contra la version vigente del schema (v23 tras
// v0.8.0: public_rate_limits). Cubre:
//   - migracion v1 -> v23 (incluye v22: voter_reputation + columnas de actors),
//   - verificacion de organizacion (mock HTTP GitHub: exito, ausente, fallo
//     de red fail-closed -> pending) y de comunidad (members[] del did.json),
//   - calculo F4: 5 did:key nuevos sin testigos NO superan el umbral
//     anti-Sybil; conducta buena + testigos escalan hasta 1.0; conducta
//     negativa cae al piso,
//   - store: recomputeForDid persiste voter_reputation desde la evidencia,
//   - site_settings: parseTrustSettings con defaults seguros.
import { execFileSync } from "node:child_process";
import Database from "better-sqlite3";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { migrateSqlite } from "../../packages/persistence-migrations/src/runner";
import { schemaVersion } from "../../packages/persistence-migrations/src/index";
import {
  computeConductScore,
  computeReputationWeight,
  isAbuseConductCat,
  totalReputationWeight,
  witnessSaturation,
  NEW_DID_WEIGHT_CAP,
  REPUTATION_WEIGHT_MIN,
} from "../../src/lib/voter-reputation-core.mjs";
import {
  createOrgVerifier,
  createCommunityVerifier,
  decideOrgVerification,
  isCommunityMember,
  parseDidDocument,
  didWebDocumentUrl,
} from "../../src/lib/actor-verification-core.mjs";
import { parseTrustSettings, DEFAULT_CERTIFICATION_THRESHOLDS, DEFAULT_TRUST_PAYWALL, TRUST_SETTING_KEYS } from "../../src/lib/trust-policy-core.mjs";
import { createVoterReputationStore } from "../../functions/_shared/voter-reputation-store.js";
import { createProvenanceStore } from "../../functions/_shared/provenance-store.js";

const root = join(__dirname, "../..");
const tsx = join(root, "node_modules/tsx/dist/cli.mjs");

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

function makeDidDoc(did, githubLogin) {
  return {
    "@context": ["https://www.w3.org/ns/did/v1"],
    id: did,
    service: [
      {
        id: "#github",
        type: "GitHubAccount",
        serviceEndpoint: `https://github.com/${githubLogin}`,
      },
    ],
  };
}

describe("migracion v1 -> v23", () => {
  it("verify-upgrade migra v1->v23 y crea voter_reputation (v22) + columnas v22 de actors", () => {
    const dir = mkdtempSync(join(tmpdir(), "portaless-v22-"));
    cleanup.push(dir);
    const db = join(dir, "snap.db");
    execFileSync(process.execPath, [tsx, join(root, "scripts/make-db-snapshot.mjs"), db], { stdio: "pipe" });
    const out = execFileSync(process.execPath, [tsx, join(root, "scripts/verify-upgrade.mjs"), db], { encoding: "utf8" });
    expect(out).toContain("v1 -> v23");
    expect(out).toContain("[upgrade] OK");
    expect(schemaVersion()).toBe(23);

    const conn = new Database(db, { readonly: true });
    try {
      expect(conn.prepare("SELECT MAX(version) v FROM schema_migrations").get().v).toBe(23);
      const tables = conn
        .prepare("SELECT name FROM sqlite_master WHERE name IN ('voter_reputation','actors')")
        .all()
        .map((r: any) => r.name);
      expect(tables.sort()).toEqual(["actors", "voter_reputation"]);
      const actorCols = conn.prepare("SELECT name FROM pragma_table_info('actors')").all().map((r: any) => r.name);
      for (const c of ["org_handle", "did_doc_url", "verified_at", "verification_proof_json"]) expect(actorCols).toContain(c);
      const repCols = conn.prepare("SELECT name FROM pragma_table_info('voter_reputation')").all().map((r: any) => r.name);
      for (const c of ["did", "actor_type", "conduct_score", "witness_count", "verified_group", "reputation_weight", "computed_at"]) {
        expect(repCols).toContain(c);
      }
    } finally {
      conn.close();
    }
  });
});

describe("verificacion de organizacion (GitHub org, fail-closed)", () => {
  const did = "did:web:org.example.com";

  it("miembro publico de la org + did.json vinculado -> verified", async () => {
    const fetchImpl = async (url: string) => {
      if (url.includes("/.well-known/did.json")) {
        return new Response(JSON.stringify(makeDidDoc(did, "octo-org")), { status: 200 });
      }
      if (url.includes("/orgs/acme-org/public_members/octo-org")) {
        return new Response(null, { status: 204 });
      }
      return new Response("", { status: 404 });
    };
    const res = await createOrgVerifier({ fetchImpl }).verifyOrgActor({ did, orgHandle: "acme-org" });
    expect(res.status).toBe("verified");
    expect(res.org).toBe("acme-org");
    expect(res.proof?.githubOrgPublicMember).toBe("acme-org/octo-org");
  });

  it("cuenta github presente pero no miembro de la org -> rejected", async () => {
    const fetchImpl = async (url: string) => {
      if (url.includes("/.well-known/did.json")) return new Response(JSON.stringify(makeDidDoc(did, "octo")), { status: 200 });
      return new Response("", { status: 404 });
    };
    const res = await createOrgVerifier({ fetchImpl }).verifyOrgActor({ did, orgHandle: "acme-org" });
    expect(res.status).toBe("rejected");
    expect(res.reason).toBe("not_a_github_org_member");
  });

  it("fallo de red (fetch tira o 5xx) -> pending, NUNCA verified (fail-closed)", async () => {
    const fetchImpl = async () => {
      throw new Error("network down");
    };
    const res = await createOrgVerifier({ fetchImpl }).verifyOrgActor({ did, orgHandle: "acme-org" });
    expect(res.status).toBe("pending");

    const fetch5xx = async (url: string) => {
      if (url.includes("/.well-known/did.json")) return new Response(JSON.stringify(makeDidDoc(did, "octo")), { status: 200 });
      return new Response("", { status: 503 });
    };
    const res2 = await createOrgVerifier({ fetchImpl: fetch5xx }).verifyOrgActor({ did, orgHandle: "acme-org" });
    expect(res2.status).toBe("pending");
  });

  it("did.json inalcanzable -> pending; sin cuenta github en did.json -> rejected", async () => {
    const noDoc = async () => new Response("", { status: 404 });
    expect((await createOrgVerifier({ fetchImpl: noDoc }).verifyOrgActor({ did, orgHandle: "acme" })).status).toBe("pending");

    const docNoGithub = async (url: string) => {
      if (url.includes("/.well-known/did.json")) return new Response(JSON.stringify({ id: did }), { status: 200 });
      return new Response("", { status: 404 });
    };
    expect((await createOrgVerifier({ fetchImpl: docNoGithub }).verifyOrgActor({ did, orgHandle: "acme" })).status).toBe("rejected");
  });

  it("decideOrgVerification: unknown -> pending, not_member -> rejected, member -> verified", () => {
    expect(decideOrgVerification({ didDoc: null, orgHandle: "acme", membership: "unknown" }).status).toBe("pending");
    expect(decideOrgVerification({ didDoc: null, orgHandle: "acme", membership: "not_member" }).status).toBe("rejected");
    expect(decideOrgVerification({ didDoc: null, orgHandle: "acme", membership: "member" }).status).toBe("verified");
    expect(decideOrgVerification({ didDoc: null, orgHandle: "", membership: "member" }).status).toBe("rejected");
  });
});

describe("verificacion de comunidad (members[] del did.json)", () => {
  it("isCommunityMember matchea dids exactos (case-insensitive)", () => {
    const members = ["did:key:zAAA", { did: "did:web:member.example.com" }];
    expect(isCommunityMember(members, "did:key:zaaa")).toBe(true);
    expect(isCommunityMember(members, "did:web:member.example.com")).toBe(true);
    expect(isCommunityMember(members, "did:key:zBBB")).toBe(false);
    expect(isCommunityMember(null, "did:key:zAAA")).toBe(false);
  });

  it("parseDidDocument extrae id, members y logins de github; didWebDocumentUrl solo acepta did:web", () => {
    const doc = parseDidDocument(JSON.stringify(makeDidDoc("did:web:x.com", "Octo")));
    expect(doc?.id).toBe("did:web:x.com");
    expect(doc?.githubLogins).toEqual(["octo"]);
    expect(didWebDocumentUrl("did:web:example.com")).toBe("https://example.com/.well-known/did.json");
    expect(didWebDocumentUrl("did:key:zAAA")).toBeNull();
  });

  it("verifier de comunidad: miembro en members_json -> verified; ajeno -> rejected; did.json caido -> pending", async () => {
    const communityDid = "did:web:community.example.com";
    const v = createCommunityVerifier({ fetchImpl: async () => new Response("", { status: 500 }) });
    const ok = await v.verifyCommunityMember({
      communityDid,
      actorDid: "did:key:zMember",
      membersJson: JSON.stringify(["did:key:zMember", "did:key:zOther"]),
    });
    expect(ok.status).toBe("verified");
    const no = await v.verifyCommunityMember({
      communityDid,
      actorDid: "did:key:zAttacker",
      membersJson: JSON.stringify(["did:key:zMember"]),
    });
    expect(no.status).toBe("rejected");
    // sin members_json y did.json inalcanzable -> pending (fail-closed)
    const pending = await v.verifyCommunityMember({ communityDid, actorDid: "did:key:zMember" });
    expect(pending.status).toBe("pending");
  });
});

describe("motor anti-Sybil F4 (voter-reputation-core)", () => {
  it("5 did:key nuevos sin testigos ni historial quedan en el tope 0.15 y no alcanzan minReputationWeight", () => {
    const weights: Record<string, number> = {};
    for (let i = 0; i < 5; i++) {
      const did = `did:key:zSybil${i}`;
      weights[did] = computeReputationWeight({
        actorType: "human",
        conductScore: computeConductScore({ totalJtiCount: 0, abuseJtiCount: 0 }),
        conductHistoryEmpty: true,
        witnessCount: 0,
        verifiedGroup: 0,
        hasNodeKey: 0,
      });
      expect(weights[did]).toBeLessThanOrEqual(NEW_DID_WEIGHT_CAP);
    }
    const total = totalReputationWeight(weights, Object.keys(weights));
    expect(total).toBeLessThanOrEqual(5 * NEW_DID_WEIGHT_CAP);
    expect(total).toBeLessThan(DEFAULT_CERTIFICATION_THRESHOLDS.minReputationWeight);
  });

  it("buena conducta + testigos distintos + grupo verificado escalan hasta 1.0", () => {
    const w = computeReputationWeight({
      actorType: "org",
      conductScore: computeConductScore({ totalJtiCount: 10, abuseJtiCount: 0 }),
      conductHistoryEmpty: false,
      witnessCount: 8,
      verifiedGroup: 1,
      hasNodeKey: 1,
    });
    expect(w).toBeGreaterThan(0.9);
    expect(w).toBeLessThanOrEqual(1.0);
    expect(witnessSaturation(0)).toBe(0);
    expect(witnessSaturation(3)).toBeGreaterThan(0.6);
    expect(witnessSaturation(50)).toBeLessThanOrEqual(1);
  });

  it("conducta negativa degrada el peso (abuso severo -> piso 0.05)", () => {
    expect(computeConductScore({ totalJtiCount: 5, abuseJtiCount: 1 })).toBe(0.75);
    expect(computeConductScore({ totalJtiCount: 5, abuseJtiCount: 4 })).toBe(0);
    const w = computeReputationWeight({
      actorType: "human",
      conductScore: 0,
      conductHistoryEmpty: false,
      witnessCount: 0,
      verifiedGroup: 0,
      hasNodeKey: 0,
    });
    expect(w).toBe(REPUTATION_WEIGHT_MIN);
    expect(isAbuseConductCat("spam")).toBe(true);
    expect(isAbuseConductCat("page_view")).toBe(false);
  });

  it("los agentes nunca pesan mas que el tope de agente (0.6)", () => {
    const w = computeReputationWeight({
      actorType: "agent",
      conductScore: 1,
      conductHistoryEmpty: false,
      witnessCount: 20,
      verifiedGroup: 1,
      hasNodeKey: 1,
    });
    expect(w).toBeLessThanOrEqual(0.6);
  });
});

describe("store voter_reputation (SQLite migrada a v22)", () => {
  async function envMigrated() {
    const dir = mkdtempSync(join(tmpdir(), "portaless-f4-"));
    cleanup.push(dir);
    const dbPath = join(dir, "data.sqlite");
    // Orden real de arranque: schema.sql crea la forma completa y el runner
    // registra el ledger (migrateSqlite sobre archivo nuevo no hace nada).
    const boot = new Database(dbPath);
    boot.exec(readFileSync(join(root, "schema.sql"), "utf8"));
    boot.close();
    await migrateSqlite(dbPath);
    return { PORTALESS_SQLITE_PATH: dbPath } as any;
  }

  it("recomputeForDid lee actores + conducta + testigos y persiste el peso F4", async () => {
    const env = await envMigrated();
    const prov = await createProvenanceStore(env);
    await prov!.upsertActor({ did: "did:key:zVoter1", type: "human", displayName: "Votante 1", verification: null });
    await prov!.upsertActor({ did: "did:key:zOrg1", type: "org", displayName: "Org 1", verification: "verified" });
    prov!.db?.close?.();

    const db = new Database(env.PORTALESS_SQLITE_PATH);
    // conducta: 6 jti, 1 de abuso -> conduct 0.75
    for (let i = 0; i < 5; i++) {
      db.prepare("INSERT OR IGNORE INTO reader_conduct_jti (site_id, jti, period, cat, reader_did, created_at) VALUES ('default', ?, '2026-11', 'page_view', 'did:key:zVoter1', '2026-11-01')").run(`jti-v1-${i}`);
    }
    db.prepare("INSERT OR IGNORE INTO reader_conduct_jti (site_id, jti, period, cat, reader_did, created_at) VALUES ('default', 'jti-abuse', '2026-11', 'spam', 'did:key:zVoter1', '2026-11-02')").run();
    // 3 testigos distintos observaron a zVoter1
    for (let i = 0; i < 3; i++) {
      db.prepare("INSERT OR REPLACE INTO witness_observations (site_id, subject_did, witness_did, observed_seq, observed_head, anchored_ts, statement_jti, updated_at) VALUES ('default', 'did:key:zVoter1', ?, 1, 'h', '2026-11-03', ?, '2026-11-03')").run(`did:key:zWitness${i}`, `jti-w${i}`);
    }
    db.close();

    const store = await createVoterReputationStore(env);
    const rep = await store!.recomputeForDid("did:key:zVoter1");
    expect(rep).not.toBeNull();
    expect(rep!.witnessCount).toBe(3);
    expect(rep!.conductScore).toBe(0.75);
    expect(rep!.reputationWeight).toBeGreaterThan(NEW_DID_WEIGHT_CAP); // hay historial + testigos
    const persisted = await store!.getReputation("did:key:zVoter1");
    expect(persisted!.reputationWeight).toBe(rep!.reputationWeight);

    // org verificada sin testigos ni conducta: verificado le da peso pero sin historial queda <= cap? no: verifiedGroup=1 -> no aplica el cap anti-Sybil
    const repOrg = await store!.recomputeForDid("did:key:zOrg1");
    expect(repOrg!.verifiedGroup).toBe(true);
    expect(repOrg!.reputationWeight).toBeGreaterThan(NEW_DID_WEIGHT_CAP);

    // did nuevo sin nada -> tope anti-Sybil
    const prov2 = await createProvenanceStore(env);
    await prov2!.upsertActor({ did: "did:key:zNew", type: "human", displayName: "Nuevo", verification: null });
    prov2!.db?.close?.();
    const repNew = await store!.recomputeForDid("did:key:zNew");
    expect(repNew!.reputationWeight).toBeLessThanOrEqual(NEW_DID_WEIGHT_CAP);
    store!.db?.close?.();
  });

  it("setActorVerification persiste org_handle/verified_at/proof en actors", async () => {
    const env = await envMigrated();
    const prov = await createProvenanceStore(env);
    await prov!.upsertActor({ did: "did:web:org.example.com", type: "org", displayName: "Org", verification: null });
    prov!.db?.close?.();
    const store = await createVoterReputationStore(env);
    await store!.setActorVerification("did:web:org.example.com", {
      verification: "verified",
      orgHandle: "acme-org",
      didDocUrl: "https://org.example.com/.well-known/did.json",
      verifiedAt: "2026-11-30T00:00:00.000Z",
      proof: { githubOrgPublicMember: "acme-org/octo" },
    });
    const actor = await store!.getActorRow("did:web:org.example.com");
    expect(actor.verification).toBe("verified");
    expect(actor.org_handle).toBe("acme-org");
    expect(actor.verified_at).toBe("2026-11-30T00:00:00.000Z");
    expect(JSON.parse(actor.verification_proof_json).githubOrgPublicMember).toBe("acme-org/octo");
    store!.db?.close?.();
  });
});

describe("trust-policy-core: site_settings con defaults seguros", () => {
  it("sin filas -> defaults (paywall DESACTIVADO, umbrales por defecto)", () => {
    const p = parseTrustSettings([]);
    expect(p.certificationThresholds).toEqual({ ...DEFAULT_CERTIFICATION_THRESHOLDS });
    expect(p.paywall).toEqual({ ...DEFAULT_TRUST_PAYWALL });
    expect(p.paywall.enabled).toBe(false);
  });

  it("override valido y JSON invalido (cae en default)", () => {
    const p = parseTrustSettings([
      { key: TRUST_SETTING_KEYS.certificationThresholds, value: JSON.stringify({ minDistinctIssuers: 6, minAverageVal: 4.8, minWilsonScore: 0.9, minReputationWeight: 3 }) },
      { key: TRUST_SETTING_KEYS.ledgerPaywall, value: JSON.stringify({ enabled: true, priceSats: 21, scheme: "portaless-pay-per-crawl/v1" }) },
    ]);
    expect(p.certificationThresholds.minDistinctIssuers).toBe(6);
    expect(p.paywall).toEqual({ enabled: true, priceSats: 21, scheme: "portaless-pay-per-crawl/v1" });

    const bad = parseTrustSettings([{ key: TRUST_SETTING_KEYS.certificationThresholds, value: "{no-json" }]);
    expect(bad.certificationThresholds).toEqual({ ...DEFAULT_CERTIFICATION_THRESHOLDS });
  });
});
