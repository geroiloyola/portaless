import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { applySchema } from "../../scripts/setup.mjs";
import {
  formatBlueskyPostRecord,
  formatMastodonStatusPayload,
  publishToAtProto,
  publishToMastodon,
  validatePublicHttpsOrigin,
} from "../../functions/_shared/posse-client.js";
import * as posseConfigApi from "../../functions/admin/api/posse/config.js";
import * as publicationsApi from "../../functions/admin/api/publications.js";
import * as publicationsItemApi from "../../functions/admin/api/publications/[slug].js";
import {
  handleSyndicatePost,
  onRequestGet as getSyndications,
} from "../../functions/admin/api/publications/[slug]/syndicate.js";
import * as publicBlog from "../../functions/blog/[slug].js";
import * as publicJson from "../../functions/publications.json.js";

describe("POSSE anti-SSRF origin validation", () => {
  it("accepts public HTTPS origins and rejects http, loopback, private IPs, link-local, and credentials", () => {
    expect(validatePublicHttpsOrigin("https://bsky.social")).toBe("https://bsky.social");
    expect(validatePublicHttpsOrigin("https://mastodon.social/")).toBe("https://mastodon.social");

    expect(validatePublicHttpsOrigin("http://bsky.social")).toBeNull();
    expect(validatePublicHttpsOrigin("https://localhost")).toBeNull();
    expect(validatePublicHttpsOrigin("https://127.0.0.1")).toBeNull();
    expect(validatePublicHttpsOrigin("https://169.254.169.254")).toBeNull();
    expect(validatePublicHttpsOrigin("https://10.0.0.1")).toBeNull();
    expect(validatePublicHttpsOrigin("https://172.16.0.5")).toBeNull();
    expect(validatePublicHttpsOrigin("https://192.168.1.10")).toBeNull();
    expect(validatePublicHttpsOrigin("https://[::1]")).toBeNull();
    expect(validatePublicHttpsOrigin("https://[fc00::1]")).toBeNull();
    expect(validatePublicHttpsOrigin("https://user:pass@bsky.social")).toBeNull();
  });
});

describe("POSSE AT Protocol & Mastodon clients (mocked fetch)", () => {
  it("publishes to AT Protocol (createSession -> createRecord) with UTF-8 facets and bsky.app URL", async () => {
    const calls: Array<{ url: string; body: any; auth?: string | null }> = [];
    const mockFetch = (async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}"));
      const auth = (init?.headers as Record<string, string>)?.authorization ?? null;
      calls.push({ url, body, auth });

      if (url === "https://bsky.social/xrpc/com.atproto.server.createSession") {
        return new Response(
          JSON.stringify({ accessJwt: "jwt-123", did: "did:plc:abc123", handle: "alice.bsky.social" }),
          { status: 200 }
        );
      }
      if (url === "https://bsky.social/xrpc/com.atproto.repo.createRecord") {
        return new Response(
          JSON.stringify({ uri: "at://did:plc:abc123/app.bsky.feed.post/3kxyz", cid: "bafy" }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const post = {
      title: "Crónica de España 🚀",
      description: "Texto con acentos y ñ.",
      flairs: ["APW", "Guía"],
    };
    const canonicalUrl = "https://example.test/blog/cronica/";

    const res = await publishToAtProto({
      pdsUrl: "https://bsky.social",
      identifier: "alice.bsky.social",
      appPassword: "app-password-secret",
      post,
      canonicalUrl,
      fetchImpl: mockFetch,
    });

    expect(res.remoteUri).toBe("at://did:plc:abc123/app.bsky.feed.post/3kxyz");
    expect(res.remoteUrl).toBe("https://bsky.app/profile/alice.bsky.social/post/3kxyz");
    expect(calls).toHaveLength(2);
    expect(calls[1].auth).toBe("Bearer jwt-123");

    const record = formatBlueskyPostRecord(post, canonicalUrl);
    const facet = record.facets[0];
    const sliced = new TextDecoder().decode(
      new TextEncoder().encode(record.text).subarray(facet.index.byteStart, facet.index.byteEnd)
    );
    expect(sliced).toBe(canonicalUrl);
  });

  it("publishes to Mastodon with Idempotency-Key and hashtags", async () => {
    let capturedIdempotency = "";
    let capturedBody: any = null;
    const mockFetch = (async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      capturedIdempotency = headers["idempotency-key"] || "";
      capturedBody = JSON.parse(String(init?.body || "{}"));
      return new Response(
        JSON.stringify({
          uri: "https://mastodon.social/users/alice/statuses/999",
          url: "https://mastodon.social/@alice/999",
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const payload = formatMastodonStatusPayload(
      { title: "Hola", description: "Desc", flairs: ["APW", "Guía"] },
      "https://example.test/blog/hola/"
    );
    expect(payload.status).toContain("#APW #Guia #portaless");

    const res = await publishToMastodon({
      instanceUrl: "https://mastodon.social",
      accessToken: "masto-secret",
      post: { title: "Hola", description: "Desc", flairs: ["APW"] },
      canonicalUrl: "https://example.test/blog/hola/",
      idempotencyKey: "portaless-hola-mastodon",
      fetchImpl: mockFetch,
    });

    expect(capturedIdempotency).toBe("portaless-hola-mastodon");
    expect(capturedBody.visibility).toBe("public");
    expect(res.remoteUrl).toBe("https://mastodon.social/@alice/999");
  });
});

describe("POSSE config + syndicate endpoints + rel=syndication public HTML", () => {
  const tmp = mkdtempSync(join(tmpdir(), "portaless-posse-live-"));
  const dbPath = join(tmp, "portaless.db");
  const encKey = randomBytes(32).toString("base64");
  const admin = { username: "admin-posse", role: "admin" };
  const viewer = { username: "viewer-posse", role: "viewer" };
  let env: Record<string, unknown>;

  function ctx(opts: {
    user?: unknown;
    body?: unknown;
    method?: string;
    params?: Record<string, string>;
    url?: string;
    customEnv?: Record<string, unknown>;
  } = {}) {
    const request = new Request(opts.url ?? "http://example.test/admin/api/posse/config", {
      method: opts.method ?? "GET",
      headers: opts.body !== undefined ? { "content-type": "application/json" } : {},
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    return {
      request,
      env: opts.customEnv ?? env,
      params: opts.params ?? {},
      data: opts.user !== undefined ? (opts.user ? { user: opts.user } : {}) : { user: admin },
      next: async () => new Response("not-found", { status: 404 }),
    } as any;
  }

  beforeAll(async () => {
    await applySchema(dbPath, { quiet: true });
    env = {
      PORTALESS_SQLITE_PATH: dbPath,
      PORTALESS_OAUTH_TOKEN_ENCRYPTION_KEY: encKey,
      PORTALESS_PUBLIC_URL: "https://example.test",
    };
  });

  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("enforces RBAC, rejects SSRF URLs, and never leaks secrets in GET /admin/api/posse/config", async () => {
    expect((await posseConfigApi.onRequestGet(ctx({ user: null }))).status).toBe(401);
    expect((await posseConfigApi.onRequestPut(ctx({ user: viewer, method: "PUT", body: {} }))).status).toBe(403);

    const ssrfRes = await posseConfigApi.onRequestPut(
      ctx({
        method: "PUT",
        body: {
          atproto: { pdsUrl: "http://127.0.0.1:8080", identifier: "a", appPassword: "secret" },
        },
      })
    );
    expect(ssrfRes.status).toBe(400);

    const saveRes = await posseConfigApi.onRequestPut(
      ctx({
        method: "PUT",
        body: {
          atproto: { pdsUrl: "https://bsky.social", identifier: "alice.bsky.social", appPassword: "super-secret-bsky-pw" },
          mastodon: { instanceUrl: "https://mastodon.social", accessToken: "super-secret-masto-tok" },
        },
      })
    );
    expect(saveRes.status).toBe(200);
    const saveText = await saveRes.text();
    expect(saveText).not.toContain("super-secret-bsky-pw");
    expect(saveText).not.toContain("super-secret-masto-tok");

    const getRes = await posseConfigApi.onRequestGet(ctx({ user: viewer }));
    expect(getRes.status).toBe(200);
    const getText = await getRes.text();
    expect(getText).not.toContain("super-secret-bsky-pw");
    expect(getText).not.toContain("super-secret-masto-tok");
    const cfg = JSON.parse(getText);
    expect(cfg.atproto).toEqual({ configured: true, pdsUrl: "https://bsky.social", identifier: "alice.bsky.social" });
    expect(cfg.mastodon).toEqual({ configured: true, instanceUrl: "https://mastodon.social" });
  });

  it("rejects draft syndication, is idempotent, handles upstream failure gracefully, and emits rel=syndication", async () => {
    // Create draft
    await publicationsApi.onRequestPost(
      ctx({
        method: "POST",
        url: "http://example.test/admin/api/publications",
        body: { title: "Artículo POSSE", slug: "articulo-posse", status: "draft", body: "Hola mundo" },
      })
    );

    const draftSyn = await handleSyndicatePost(
      ctx({ method: "POST", params: { slug: "articulo-posse" }, body: { providers: ["atproto"] } })
    );
    expect(draftSyn.status).toBe(409);

    // Publish
    await publicationsItemApi.onRequestPut(
      ctx({
        method: "PUT",
        params: { slug: "articulo-posse" },
        url: "http://example.test/admin/api/publications/articulo-posse",
        body: { status: "published" },
      })
    );

    // First syndicate call: Bluesky succeeds, Mastodon fails upstream -> 200 OK non-blocking
    let atCalls = 0;
    const mixedFetch = (async (url: string) => {
      if (url.includes("createSession")) {
        atCalls += 1;
        return new Response(JSON.stringify({ accessJwt: "jwt", did: "did:plc:1", handle: "alice.bsky.social" }), { status: 200 });
      }
      if (url.includes("createRecord")) {
        return new Response(JSON.stringify({ uri: "at://did:plc:1/app.bsky.feed.post/post1" }), { status: 200 });
      }
      if (url.includes("/api/v1/statuses")) {
        return new Response(JSON.stringify({ error: "rate limit" }), { status: 503 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const firstRes = await handleSyndicatePost(
      ctx({ method: "POST", params: { slug: "articulo-posse" }, body: { providers: ["atproto", "mastodon"] } }),
      { fetchImpl: mixedFetch }
    );
    expect(firstRes.status).toBe(200);
    const firstData = await firstRes.json();
    expect(firstData.results.atproto.status).toBe("synced");
    expect(firstData.results.atproto.deduplicated).toBe(false);
    expect(firstData.results.mastodon.status).toBe("failed");
    expect(firstData.results.mastodon.code).toBe("UPSTREAM_ERROR");
    expect(atCalls).toBe(1);

    // Second syndicate call: Bluesky is deduplicated (no extra network call), Mastodon retries and succeeds
    const retryFetch = (async (url: string) => {
      if (url.includes("createSession")) {
        atCalls += 1;
        return new Response("should not be called", { status: 500 });
      }
      if (url.includes("/api/v1/statuses")) {
        return new Response(
          JSON.stringify({ uri: "https://mastodon.social/users/a/statuses/1", url: "https://mastodon.social/@a/1" }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const secondRes = await handleSyndicatePost(
      ctx({ method: "POST", params: { slug: "articulo-posse" }, body: { providers: ["atproto", "mastodon"] } }),
      { fetchImpl: retryFetch }
    );
    const secondData = await secondRes.json();
    expect(secondData.results.atproto.deduplicated).toBe(true);
    expect(secondData.results.mastodon.status).toBe("synced");
    expect(atCalls).toBe(1);

    // GET /admin/api/publications/:slug/syndicate returns both synced mirrors
    const listSyn = await getSyndications(ctx({ params: { slug: "articulo-posse" } }));
    expect((await listSyn.json()).syndications).toHaveLength(2);

    // Public /blog/articulo-posse/ renders rel="syndication" links
    const publicHtmlRes = await publicBlog.onRequestGet(
      ctx({ params: { slug: "articulo-posse" }, url: "https://example.test/blog/articulo-posse/" })
    );
    expect(publicHtmlRes.status).toBe(200);
    const html = await publicHtmlRes.text();
    expect(html).toContain('rel="syndication noopener noreferrer"');
    expect(html).toContain("https://bsky.app/profile/alice.bsky.social/post/post1");
    expect(html).toContain("https://mastodon.social/@a/1");
    expect(html).toContain('data-at-uri="at://did:plc:1/app.bsky.feed.post/post1"');

    // Public /publications.json includes syndications
    const jsonRes = await publicJson.onRequestGet(ctx());
    const jsonBody = await jsonRes.json();
    expect(jsonBody.publications[0].syndications).toHaveLength(2);
  });
});
