import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import {
  buildActorDocument,
  buildOutboxCollection,
  buildWebFinger,
  ed25519JwkToMultibase,
  parseWebFingerResource,
  resolveActorHandle,
} from "../../src/lib/activitypub";
import { onRequestGet as webfingerGet } from "../../functions/.well-known/webfinger.js";
import { onRequestGet as actorGet } from "../../functions/ap/actor.js";
import { onRequestGet as outboxGet } from "../../functions/ap/outbox.js";

function createFakeD1(rows: any[] = [], identityRow: any = null) {
  return {
    prepare(sql: string) {
      let args: any[] = [];
      const stmt = {
        bind(...b: any[]) {
          args = b;
          return stmt;
        },
        async all() {
          if (sql.includes("FROM publications")) {
            return { results: rows };
          }
          return { results: [] };
        },
        async first() {
          if (sql.includes("FROM site_identity")) {
            return identityRow;
          }
          return null;
        },
        async run() {
          return { meta: { changes: 0 } };
        },
      };
      return stmt;
    },
  };
}

describe("ActivityPub Read-Only (Phase 1)", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portaless-ap-test-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1. parseWebFingerResource & GET /.well-known/webfinger (200, 400, 404)", async () => {
    expect(parseWebFingerResource("acct:portaless@example.com", "example.com")).toEqual({
      handle: "portaless",
      domain: "example.com",
      subject: "acct:portaless@example.com",
    });
    expect(parseWebFingerResource("https://example.com/@portaless", "example.com")).toBeNull();
    expect(parseWebFingerResource("acct:portaless@evil.com", "example.com")).toBeNull();
    expect(parseWebFingerResource("acct:bad\nuser@example.com", "example.com")).toBeNull();
    expect(parseWebFingerResource("", "example.com")).toBeNull();

    const env = {
      PORTALESS_PUBLIC_URL: "https://blog.example.org",
      PORTALESS_SITE_NAME: "Mi Blog",
      PORTALESS_AP_HANDLE: "geroi",
    };

    const res400 = await webfingerGet({
      request: new Request("https://blog.example.org/.well-known/webfinger"),
      env,
    });
    expect(res400.status).toBe(400);

    const res404User = await webfingerGet({
      request: new Request("https://blog.example.org/.well-known/webfinger?resource=acct:other@blog.example.org"),
      env,
    });
    expect(res404User.status).toBe(404);

    const res404Domain = await webfingerGet({
      request: new Request("https://blog.example.org/.well-known/webfinger?resource=acct:geroi@other.org"),
      env,
    });
    expect(res404Domain.status).toBe(404);

    const res200 = await webfingerGet({
      request: new Request("https://blog.example.org/.well-known/webfinger?resource=acct:geroi@blog.example.org"),
      env,
    });
    expect(res200.status).toBe(200);
    expect(res200.headers.get("content-type")).toBe("application/jrd+json; charset=utf-8");
    expect(res200.headers.get("access-control-allow-origin")).toBe("*");
    const jrd = await res200.json();
    expect(jrd.subject).toBe("acct:geroi@blog.example.org");
    expect(jrd.links).toEqual(
      expect.arrayContaining([
        { rel: "self", type: "application/activity+json", href: "https://blog.example.org/ap/actor" },
        { rel: "http://webfinger.net/rel/profile-page", type: "text/html", href: "https://blog.example.org/" },
      ])
    );

    const resolved = resolveActorHandle({ siteName: "Mi Sitio Técnico!", siteUrl: "https://nodo.example.com" });
    expect(resolved).toEqual({ handle: "mi-sitio-tecnico", domain: "nodo.example.com" });
    const built = buildWebFinger({
      handle: resolved.handle,
      domain: resolved.domain,
      actorUrl: "https://nodo.example.com/ap/actor.json",
      profileUrl: "https://nodo.example.com/",
    });
    expect(built.subject).toBe("acct:mi-sitio-tecnico@nodo.example.com");
  });

  it("2. GET /ap/actor emits valid JSON-LD with did:apw and zero private key leakage", async () => {
    const publicJwk = {
      kty: "OKP",
      crv: "Ed25519",
      x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
      d: "MUST_NEVER_BE_EXPOSED_PRIVATE_KEY",
    };

    const multibase = ed25519JwkToMultibase(publicJwk);
    expect(multibase).toMatch(/^z[1-9A-HJ-NP-Za-km-z]+$/);

    const db = createFakeD1([], {
      site_id: "default",
      did: "did:apw:blog.example.org",
      public_key_jwk: JSON.stringify(publicJwk),
      created_at: "2026-01-01T00:00:00.000Z",
    });

    const res = await actorGet({
      request: new Request("https://blog.example.org/ap/actor"),
      env: {
        DB: db,
        PORTALESS_PUBLIC_URL: "https://blog.example.org",
        PORTALESS_SITE_NAME: "Portaless Node",
        PORTALESS_SITE_DESCRIPTION: "Sovereign node",
        PORTALESS_AP_HANDLE: "node",
      },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/activity+json; charset=utf-8");
    const rawText = await res.text();
    expect(rawText).not.toContain("MUST_NEVER_BE_EXPOSED_PRIVATE_KEY");
    expect(rawText).not.toContain('"d"');

    const actor = JSON.parse(rawText);
    expect(actor["@context"]).toEqual([
      "https://www.w3.org/ns/activitystreams",
      "https://w3id.org/security/v1",
    ]);
    expect(actor.id).toBe("https://blog.example.org/ap/actor");
    expect(actor.type).toBe("Person");
    expect(actor.preferredUsername).toBe("node");
    expect(actor.outbox).toBe("https://blog.example.org/ap/outbox");
    expect(actor.alsoKnownAs).toContain("did:apw:blog.example.org");
    expect(actor.publicKey?.publicKeyMultibase).toBe(multibase);
    expect(actor.assertionMethod?.[0]?.publicKeyMultibase).toBe(multibase);

    const pureActor = buildActorDocument({
      actorUrl: "https://blog.example.org/ap/actor",
      outboxUrl: "https://blog.example.org/ap/outbox",
      handle: "node",
      name: "Portaless Node",
      profileUrl: "https://blog.example.org/",
    });
    expect(pureActor.alsoKnownAs).toBeUndefined();
  });

  it("3. GET /ap/outbox sanitizes XSS, attributes repostOf, emits Hashtags, and excludes draft/scheduled/author_id (D1 & SQLite)", async () => {
    const now = new Date();
    const pastIso = new Date(now.getTime() - 3600_000).toISOString();
    const futureIso = new Date(now.getTime() + 86400_000).toISOString();

    const rows = [
      {
        slug: "live-post",
        title: "Live Post",
        description: "Summary here",
        body: 'Hello [bad](javascript:alert(1)) and <script>alert(2)</script> and ![img](/uploads/pic.png).',
        flairs_json: JSON.stringify(["fediverse", "apw"]),
        pub_date: pastIso,
        publish_at: null,
        status: "published",
        lang: "es",
        updated_at: pastIso,
        author_id: "user-secret-123",
        repost_of_json: JSON.stringify({
          kind: "quote",
          url: "https://remote.example/posts/42",
          title: "Remote Article <script>x</script>",
          author: "Alice",
          excerpt: "Interesting point",
        }),
      },
      {
        slug: "draft-post",
        title: "Secret Draft",
        description: "Should never appear",
        body: "Secret draft body",
        flairs_json: "[]",
        pub_date: pastIso,
        publish_at: null,
        status: "draft",
        lang: "es",
        updated_at: pastIso,
        author_id: "user-secret-123",
        repost_of_json: null,
      },
      {
        slug: "scheduled-post",
        title: "Future Scheduled",
        description: "Should never appear yet",
        body: "Future body",
        flairs_json: "[]",
        pub_date: pastIso,
        publish_at: futureIso,
        status: "published",
        lang: "es",
        updated_at: pastIso,
        author_id: "user-secret-123",
        repost_of_json: null,
      },
    ];

    // A) D1 mock
    const d1Res = await outboxGet({
      request: new Request("https://blog.example.org/ap/outbox"),
      env: {
        DB: createFakeD1(rows.filter((r) => r.status === "published")),
        PORTALESS_PUBLIC_URL: "https://blog.example.org",
      },
    });
    expect(d1Res.status).toBe(200);
    expect(d1Res.headers.get("content-type")).toBe("application/activity+json; charset=utf-8");
    const d1Text = await d1Res.text();
    expect(d1Text).not.toContain("user-secret-123");
    expect(d1Text).not.toContain("author_id");
    expect(d1Text).not.toContain("draft-post");
    expect(d1Text).not.toContain("scheduled-post");
    expect(d1Text).not.toContain("<script>");
    expect(d1Text).not.toContain("javascript:");

    const d1Outbox = JSON.parse(d1Text);
    expect(d1Outbox.type).toBe("OrderedCollection");
    expect(d1Outbox.totalItems).toBe(1);
    const activity = d1Outbox.orderedItems[0];
    expect(activity.type).toBe("Create");
    expect(activity.to).toEqual(["https://www.w3.org/ns/activitystreams#Public"]);
    expect(activity.object.type).toBe("Article");
    expect(activity.object.content).toContain("https://blog.example.org/uploads/pic.png");
    expect(activity.object.content).toContain("https://remote.example/posts/42");
    expect(activity.object.content).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(activity.object.tag).toEqual([
      {
        type: "Hashtag",
        href: "https://blog.example.org/explore/?flair=fediverse",
        name: "#fediverse",
      },
      {
        type: "Hashtag",
        href: "https://blog.example.org/explore/?flair=apw",
        name: "#apw",
      },
    ]);

    // B) Real SQLite
    const dbPath = path.join(tmpDir, "portaless.db");
    const sqlite = new Database(dbPath);
    sqlite.exec(`
      CREATE TABLE publications (
        slug TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT DEFAULT '',
        body TEXT NOT NULL,
        flairs_json TEXT DEFAULT '[]',
        pub_date TEXT NOT NULL,
        publish_at TEXT,
        status TEXT NOT NULL DEFAULT 'draft',
        lang TEXT NOT NULL DEFAULT 'es',
        updated_at TEXT NOT NULL,
        updated_by TEXT,
        author_id TEXT,
        repost_of_json TEXT
      );
    `);
    const insert = sqlite.prepare(`
      INSERT INTO publications (slug, title, description, body, flairs_json, pub_date, publish_at, status, lang, updated_at, updated_by, author_id, repost_of_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of rows) {
      insert.run(
        r.slug,
        r.title,
        r.description,
        r.body,
        r.flairs_json,
        r.pub_date,
        r.publish_at,
        r.status,
        r.lang,
        r.updated_at,
        null,
        r.author_id,
        r.repost_of_json
      );
    }
    sqlite.close();

    const sqliteRes = await outboxGet({
      request: new Request("https://blog.example.org/ap/outbox"),
      env: {
        PORTALESS_SQLITE_PATH: dbPath,
        PORTALESS_PUBLIC_URL: "https://blog.example.org",
      },
    });
    expect(sqliteRes.status).toBe(200);
    const sqliteOutbox = await sqliteRes.json();
    expect(sqliteOutbox.totalItems).toBe(1);
    expect(sqliteOutbox.orderedItems[0].object.id).toBe("https://blog.example.org/blog/live-post/");

    // C) Pure builder respects max 50 & reply inReplyTo
    const pureOutbox = buildOutboxCollection({
      outboxUrl: "https://blog.example.org/ap/outbox",
      actorUrl: "https://blog.example.org/ap/actor",
      siteUrl: "https://blog.example.org",
      items: [
        {
          slug: "reply-post",
          title: "My Reply",
          url: "https://blog.example.org/blog/reply-post/",
          bodyMarkdown: "Agreed!",
          pubDate: pastIso,
          repostOf: { kind: "reply", url: "https://remote.example/notes/9" },
        },
      ],
    });
    expect(pureOutbox.orderedItems[0].object.inReplyTo).toBe("https://remote.example/notes/9");
  });

  it("4. BaseLayout.astro declares ActivityPub autodiscovery link and static endpoints exist", () => {
    const baseLayout = fs.readFileSync(
      path.resolve(process.cwd(), "src/layouts/BaseLayout.astro"),
      "utf8"
    );
    expect(baseLayout).toContain('<link rel="alternate" type="application/activity+json" href={`${base}/ap/actor.json`} />');
    expect(fs.existsSync(path.resolve(process.cwd(), "src/pages/ap/actor.json.ts"))).toBe(true);
    expect(fs.existsSync(path.resolve(process.cwd(), "src/pages/ap/outbox.json.ts"))).toBe(true);
    expect(fs.existsSync(path.resolve(process.cwd(), "src/pages/.well-known/webfinger.ts"))).toBe(true);
  });

  it("5. Static ActivityPub actor and webfinger read siteTitle, siteHandle and siteSummary from header.json", async () => {
    const { normalizeHeaderConfig, cleanSiteHandle } = await import("../../src/lib/header-config");
    expect(cleanSiteHandle("@Geroi_Loyola")).toBe("geroi_loyola");
    expect(cleanSiteHandle("bad handle!")).toBe("");
    const cfg = normalizeHeaderConfig({
      siteTitle: "Geroi Loyola",
      siteHandle: "@geroi",
      siteSummary: "Notas y proyectos",
    });
    expect(cfg.siteHandle).toBe("geroi");
    expect(cfg.siteSummary).toBe("Notas y proyectos");

    const actorTs = fs.readFileSync(path.resolve(process.cwd(), "src/pages/ap/actor.json.ts"), "utf8");
    const wfTs = fs.readFileSync(path.resolve(process.cwd(), "src/pages/.well-known/webfinger.ts"), "utf8");
    expect(actorTs).toContain("headerConfig.siteHandle");
    expect(actorTs).toContain("headerConfig.siteSummary");
    expect(wfTs).toContain("headerConfig.siteHandle");
  });
});
