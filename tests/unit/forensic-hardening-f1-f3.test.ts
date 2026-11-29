import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  onRequestPost as votePost,
  resetVoteRateLimitForTests,
} from "../../functions/api/votes.js";
import {
  createNodeSsrfFetch,
  isBlockedResolvedIp,
} from "../../server/node-runtime.mjs";
import {
  generateNonExtractableVoterKeyPair,
  signContentVote,
  verifySignedContentVote,
} from "../../src/lib/did-vote";
import { safeFetchPublicHttps } from "../../src/lib/webmentions";

describe("Forensic Hardening F1-F3", () => {
  beforeEach(() => {
    resetVoteRateLimitForTests();
  });

  it("F1: POST /api/votes enforces per-IP rate limit with 429 and Retry-After", async () => {
    const env = { VOTES_RATE_LIMIT_MAX: "2" };
    const makeReq = () =>
      new Request("https://node.example/api/votes", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": "203.0.113.77",
        },
        body: JSON.stringify({}),
      });

    // First 2 requests pass rate limit (fail later at payload validation -> 400)
    const r1 = await votePost({ request: makeReq(), env });
    expect(r1.status).toBe(400);
    const r2 = await votePost({ request: makeReq(), env });
    expect(r2.status).toBe(400);

    // 3rd request from same IP -> 429 Too Many Requests with Retry-After
    const r3 = await votePost({ request: makeReq(), env });
    expect(r3.status).toBe(429);
    expect(Number(r3.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    const body = await r3.json();
    expect(body.error).toBe("rate_limited");

    // Different IP is unaffected
    const otherIpReq = new Request("https://node.example/api/votes", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": "203.0.113.88",
      },
      body: JSON.stringify({}),
    });
    expect((await votePost({ request: otherIpReq, env })).status).toBe(400);
  });

  it("F2: createNodeSsrfFetch blocks private/loopback/link-local post-DNS IPs and pins public IPs", async () => {
    const blockedIps = [
      "127.0.0.1",
      "10.0.0.1",
      "172.16.0.5",
      "192.168.1.10",
      "169.254.169.254",
      "::1",
      "::ffff:127.0.0.1",
      "fc00::1",
      "fe80::1",
    ];
    for (const ip of blockedIps) {
      expect(isBlockedResolvedIp(ip)).toBe(true);
      const ssrfFetch = createNodeSsrfFetch(
        async () => [ip],
        async () => new Response("should-not-reach", { status: 200 })
      );
      await expect(ssrfFetch("https://rebind.example/hook")).rejects.toThrow(/ssrf_blocked_ip/);

      const webmentionRes = await safeFetchPublicHttps("https://rebind.example/hook", {}, ssrfFetch);
      expect(webmentionRes.ok).toBe(false);
    }

    // Public IP is allowed and pinned
    let pinnedCalledWith = "";
    const publicFetch = createNodeSsrfFetch(
      async () => ["93.184.216.34"],
      async (_url, _init, addr) => {
        pinnedCalledWith = addr;
        return new Response("ok", { status: 200 });
      }
    );
    const okRes = await publicFetch("https://example.org/hook", { method: "GET" });
    expect(okRes.status).toBe(200);
    expect(pinnedCalledWith).toBe("93.184.216.34");
  });

  it("F3: voter identity uses extractable=false CryptoKey in IndexedDB and never persists PKCS8 in localStorage", async () => {
    const identity = await generateNonExtractableVoterKeyPair();
    expect(identity.did).toMatch(/^did:key:z/);
    expect(identity.privateKey.extractable).toBe(false);

    // Attempting to export private key bytes must fail
    await expect(crypto.subtle.exportKey("pkcs8", identity.privateKey)).rejects.toThrow();

    // Signing and verifying still work end-to-end
    const signed = await signContentVote({
      targetKey: "/blog/welcome/",
      vote: 1,
      voterDid: identity.did,
      privateKey: identity.privateKey,
    });
    const verified = await verifySignedContentVote(signed);
    expect(verified.valid).toBe(true);

    // ExplorePage.astro uses IndexedDB + non-extractable key and removes legacy localStorage key
    const exploreAstro = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/ExplorePage.astro"),
      "utf8"
    );
    expect(exploreAstro).toContain("generateNonExtractableVoterKeyPair");
    expect(exploreAstro).toContain("portaless-voter-id");
    expect(exploreAstro).toContain("indexedDB.open");
    expect(exploreAstro).toContain("clearLegacyLocalStorageVoter");
    expect(exploreAstro).not.toContain("pkcs8B64u");
    expect(exploreAstro).not.toMatch(/<script[^>]*is:inline/i);
    expect(exploreAstro).not.toMatch(/\son[a-z]+\s*=/i);
    expect(exploreAstro).not.toContain("innerHTML");
  });
});
