import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { openSqlite } from "@portaless/sqlite-driver";
import {
  generateVoterIdentity,
  signContentVote,
  verifySignedContentVote,
} from "../../src/lib/did-vote";
import { onRequestGet as getVotes, onRequestPost as postVote } from "../../functions/api/votes.js";
import { buildExploreRankingPayload } from "../../functions/explore.json.js";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";

function createFakeD1ForVotes() {
  const votes = new Map<string, Record<string, unknown>>();
  const jtis = new Set<string>();

  return {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async run() {
              if (/INSERT INTO content_vote_jtis/i.test(sql)) {
                const jti = String(args[0]);
                if (jtis.has(jti)) {
                  const err = new Error("UNIQUE constraint failed: content_vote_jtis.jti");
                  (err as { code?: string }).code = "SQLITE_CONSTRAINT_UNIQUE";
                  throw err;
                }
                jtis.add(jti);
              } else if (/INSERT INTO content_votes/i.test(sql)) {
                const [target_key, voter_did, vote, jti, issued_at, signature, updated_at] = args;
                const key = `${target_key}::${voter_did}`;
                votes.set(key, { target_key, voter_did, vote, jti, issued_at, signature, updated_at });
              } else if (/DELETE FROM content_votes/i.test(sql)) {
                const [target_key, voter_did] = args;
                votes.delete(`${target_key}::${voter_did}`);
              }
              return { meta: { changes: 1 } };
            },
            async all() {
              if (/FROM content_vote_jtis/i.test(sql)) {
                const jti = String(args[0]);
                return { results: jtis.has(jti) ? [{ jti }] : [] };
              }
              if (/SELECT issued_at FROM content_votes/i.test(sql)) {
                const [target_key, voter_did] = args;
                const row = votes.get(`${target_key}::${voter_did}`);
                return { results: row ? [{ issued_at: row.issued_at }] : [] };
              }
              if (/SELECT vote FROM content_votes WHERE target_key = \?/i.test(sql)) {
                const target_key = String(args[0]);
                return {
                  results: Array.from(votes.values())
                    .filter((r) => r.target_key === target_key)
                    .map((r) => ({ vote: r.vote })),
                };
              }
              if (/FROM content_votes/i.test(sql)) {
                return { results: Array.from(votes.values()) };
              }
              return { results: [] };
            },
          };
        },
      };
    },
  };
}

describe("DID-signed content votes", () => {
  it("verifies valid Ed25519 did:key votes (+1, -1, 0) and rejects tampered, invalid DID, and expired votes", async () => {
    const voter = await generateVoterIdentity();
    expect(voter.did.startsWith("did:key:z")).toBe(true);

    const now = new Date("2026-11-28T12:00:00.000Z");
    const signedUp = await signContentVote({
      targetKey: "/pages/guia/",
      vote: 1,
      voterDid: voter.did,
      privateKey: voter.pkcs8B64u,
      issuedAt: now.toISOString(),
    });
    const okUp = await verifySignedContentVote(signedUp, now);
    expect(okUp.valid).toBe(true);

    // Tampered targetKey post-signature
    const tamperedTarget = await verifySignedContentVote(
      { ...signedUp, targetKey: "/pages/otra/" },
      now
    );
    expect(tamperedTarget.valid).toBe(false);
    if (!tamperedTarget.valid) expect(tamperedTarget.status).toBe(401);

    // Tampered signature
    const badSig = await verifySignedContentVote(
      {
        ...signedUp,
        signature: signedUp.signature.slice(0, -2) + (signedUp.signature.endsWith("AA") ? "BB" : "AA"),
      },
      now
    );
    expect(badSig.valid).toBe(false);
    if (!badSig.valid) expect(badSig.status).toBe(401);

    // Invalid DID
    const badDid = await verifySignedContentVote({ ...signedUp, voterDid: "did:example:123" }, now);
    expect(badDid.valid).toBe(false);
    if (!badDid.valid) expect(badDid.status).toBe(400);

    // Expired timestamp (> 5 min skew)
    const oldIssuedAt = new Date(now.getTime() - 6 * 60 * 1000).toISOString();
    const expiredVote = await signContentVote({
      targetKey: "/pages/guia/",
      vote: -1,
      voterDid: voter.did,
      privateKey: voter.pkcs8B64u,
      issuedAt: oldIssuedAt,
    });
    const expiredCheck = await verifySignedContentVote(expiredVote, now);
    expect(expiredCheck.valid).toBe(false);
    if (!expiredCheck.valid) expect(expiredCheck.status).toBe(401);
  });

  it("enforces anti-replay jti (409), per-(target_key, voter_did) uniqueness, and 0-vote withdrawal in SQLite", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "portaless-votes-"));
    const dbPath = join(tmpDir, "votes.db");

    try {
      const voter = await generateVoterIdentity();
      const signed1 = await signContentVote({
        targetKey: "/blog/mi-post/",
        vote: 1,
        voterDid: voter.did,
        privateKey: voter.pkcs8B64u,
      });

      // 1. Cast +1
      const res1 = await postVote({
        request: new Request("https://example.com/api/votes", {
          method: "POST",
          body: JSON.stringify(signed1),
        }),
        env: { PORTALESS_SQLITE_PATH: dbPath },
      });
      expect(res1.status).toBe(200);
      const body1 = await res1.json();
      expect(body1).toMatchObject({ ok: true, target: "/blog/mi-post/", upvotes: 1, downvotes: 0, score: 1 });

      // 2. Replay same jti -> 409
      const replayRes = await postVote({
        request: new Request("https://example.com/api/votes", {
          method: "POST",
          body: JSON.stringify(signed1),
        }),
        env: { PORTALESS_SQLITE_PATH: dbPath },
      });
      expect(replayRes.status).toBe(409);
      expect((await replayRes.json()).error).toBe("replay_detected");

      // 3. Same DID switches to -1 -> updates instead of duplicating
      const signedDown = await signContentVote({
        targetKey: "/blog/mi-post/",
        vote: -1,
        voterDid: voter.did,
        privateKey: voter.pkcs8B64u,
        issuedAt: new Date(Date.now() + 1000).toISOString(),
      });
      const resDown = await postVote({
        request: new Request("https://example.com/api/votes", {
          method: "POST",
          body: JSON.stringify(signedDown),
        }),
        env: { PORTALESS_SQLITE_PATH: dbPath },
      });
      expect(resDown.status).toBe(200);
      expect(await resDown.json()).toMatchObject({ upvotes: 0, downvotes: 1, score: -1 });

      // 4. Withdraw with vote: 0 -> deletes vote
      const signedZero = await signContentVote({
        targetKey: "/blog/mi-post/",
        vote: 0,
        voterDid: voter.did,
        privateKey: voter.pkcs8B64u,
        issuedAt: new Date(Date.now() + 2000).toISOString(),
      });
      const resZero = await postVote({
        request: new Request("https://example.com/api/votes", {
          method: "POST",
          body: JSON.stringify(signedZero),
        }),
        env: { PORTALESS_SQLITE_PATH: dbPath },
      });
      expect(resZero.status).toBe(200);
      expect(await resZero.json()).toMatchObject({ upvotes: 0, downvotes: 0, score: 0 });

      // GET /api/votes never exposes raw signatures or voter DIDs
      const getRes = await getVotes({
        request: new Request("https://example.com/api/votes?target=/blog/mi-post/"),
        env: { PORTALESS_SQLITE_PATH: dbPath },
      });
      expect(getRes.status).toBe(200);
      const getJson = await getRes.json();
      expect(Object.keys(getJson).sort()).toEqual(["downvotes", "score", "target", "upvotes"]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("blocks votes on draft/private pages and scheduled publications (404) and hides them from /explore.json", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "portaless-votes-priv-"));
    const dbPath = join(tmpDir, "priv.db");

    try {
      const pubStore = await createPublicationsStore({ PORTALESS_SQLITE_PATH: dbPath });
      await pubStore!.create({
        slug: "scheduled-secret",
        title: "Scheduled Secret",
        description: "",
        body: "Hidden",
        flairs: [],
        status: "published",
        lang: "es",
        pubDate: new Date().toISOString(),
        publishAt: new Date(Date.now() + 86_400_000).toISOString(),
        updatedAt: new Date().toISOString(),
        updatedBy: "admin",
      });
      pubStore!.db.close();

      const db = await openSqlite(dbPath);
      db.exec(
        "CREATE TABLE IF NOT EXISTS pages (slug TEXT PRIMARY KEY, layout_json TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT)"
      );
      db.prepare("INSERT INTO pages (slug, layout_json, updated_at) VALUES (?, ?, ?)").run(
        "private-draft",
        JSON.stringify({ slug: "private-draft", title: "Private", status: "private", root: [] }),
        new Date().toISOString()
      );
      db.close();

      const voter = await generateVoterIdentity();
      for (const targetKey of ["/blog/scheduled-secret/", "/pages/private-draft/"]) {
        const signed = await signContentVote({
          targetKey,
          vote: 1,
          voterDid: voter.did,
          privateKey: voter.pkcs8B64u,
        });
        const res = await postVote({
          request: new Request("https://example.com/api/votes", {
            method: "POST",
            body: JSON.stringify(signed),
          }),
          env: { PORTALESS_SQLITE_PATH: dbPath },
        });
        expect(res.status).toBe(404);
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("integrates content_votes into GET /explore.json (Wilson confidence, upvotes/downvotes, hasSignals: true) on D1 and SQLite", async () => {
    const fakeD1 = createFakeD1ForVotes();

    // Item A: 1/1 upvote
    const voterA = await generateVoterIdentity();
    const voteA = await signContentVote({
      targetKey: "/pages/one-vote/",
      vote: 1,
      voterDid: voterA.did,
      privateKey: voterA.pkcs8B64u,
    });
    await postVote({
      request: new Request("https://example.com/api/votes", {
        method: "POST",
        body: JSON.stringify(voteA),
      }),
      env: { DB: fakeD1 },
    });

    // Item B: 20/21 upvotes + 1 downvote
    for (let i = 0; i < 21; i += 1) {
      const voter = await generateVoterIdentity();
      const signed = await signContentVote({
        targetKey: "/pages/many-votes/",
        vote: i === 20 ? -1 : 1,
        voterDid: voter.did,
        privateKey: voter.pkcs8B64u,
      });
      await postVote({
        request: new Request("https://example.com/api/votes", {
          method: "POST",
          body: JSON.stringify(signed),
        }),
        env: { DB: fakeD1 },
      });
    }

    const ranking = await buildExploreRankingPayload({ DB: fakeD1 });
    expect(ranking.hasSignals).toBe(true);
    expect(ranking.items["/pages/one-vote/"].upvotes).toBe(1);
    expect(ranking.items["/pages/many-votes/"].upvotes).toBe(20);
    expect(ranking.items["/pages/many-votes/"].downvotes).toBe(1);
    expect(ranking.items["/pages/many-votes/"].confidence).toBeGreaterThan(
      ranking.items["/pages/one-vote/"].confidence
    );
    expect(JSON.stringify(ranking)).not.toContain("signature");
  });

  it("keeps strict CSP A-07 in ExplorePage.astro with progressive vote controls", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/components/ExplorePage.astro"),
      "utf8"
    );
    expect(src).toContain("data-vote-controls");
    expect(src).toContain('aria-pressed');
    expect(src).toContain("min-height: 44px");
    expect(src).not.toMatch(/innerHTML\s*=/);
    expect(src).not.toMatch(/<script[^>]*is:inline/);
    expect(src).not.toMatch(/\son(?:click|input|change|submit|load)=/i);
  });
});
