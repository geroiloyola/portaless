import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  getPublicationDisplayStatus,
  isPublicationLive,
  validatePublicationInput,
} from "../../src/lib/publications";
import { publishedPosts } from "../../src/lib/llms-txt";
import { buildSearchIndexItems } from "../../src/lib/search-index";
import {
  parsePublicationMarkdown,
  serializePublicationMarkdown,
} from "../../src/lib/github-direct-commit";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";
import { onRequestGet as getBlogPost } from "../../functions/blog/[slug].js";
import { onRequestGet as getPublicationsJson } from "../../functions/publications.json.js";
import { handleSyndicatePost } from "../../functions/admin/api/publications/[slug]/syndicate.js";

function createFakeD1() {
  const rows = new Map<string, Record<string, unknown>>();
  return {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async run() {
              if (/INSERT INTO publications/i.test(sql)) {
                const [
                  slug,
                  title,
                  description,
                  body,
                  flairs_json,
                  status,
                  lang,
                  pub_date,
                  publish_at,
                  author_id,
                  repost_of_json,
                  access,
                  teaser,
                  offer_slug,
                  updated_at,
                  updated_by,
                ] = args;
                rows.set(String(slug), {
                  slug,
                  title,
                  description,
                  body,
                  flairs_json,
                  status,
                  lang,
                  pub_date,
                  publish_at,
                  author_id,
                  repost_of_json,
                  access,
                  teaser,
                  offer_slug,
                  updated_at,
                  updated_by,
                });
              } else if (/UPDATE publications/i.test(sql)) {
                const [
                  title,
                  description,
                  body,
                  flairs_json,
                  status,
                  lang,
                  pub_date,
                  publish_at,
                  repost_of_json,
                  access,
                  teaser,
                  offer_slug,
                  updated_at,
                  updated_by,
                  slug,
                ] = args;
                const prev = rows.get(String(slug));
                if (prev) {
                  rows.set(String(slug), {
                    ...prev,
                    title,
                    description,
                    body,
                    flairs_json,
                    status,
                    lang,
                    pub_date,
                    publish_at,
                    repost_of_json,
                    access,
                    teaser,
                    offer_slug,
                    updated_at,
                    updated_by,
                  });
                }
              } else if (/DELETE FROM publications/i.test(sql)) {
                const [slug] = args;
                const existed = rows.delete(String(slug));
                return { meta: { changes: existed ? 1 : 0 } };
              }
              return { meta: { changes: 1 } };
            },
            async all() {
              if (/WHERE slug = \?/i.test(sql)) {
                const item = rows.get(String(args[0]));
                return { results: item ? [item] : [] };
              }
              if (/WHERE status = 'published'/i.test(sql)) {
                return {
                  results: Array.from(rows.values()).filter((r) => r.status === "published"),
                };
              }
              return { results: Array.from(rows.values()) };
            },
          };
        },
      };
    },
  };
}

describe("scheduled publications (publishAt)", () => {
  const now = new Date("2026-11-28T12:00:00.000Z");
  const past = "2026-11-28T10:00:00.000Z";
  const future = "2026-12-01T12:00:00.000Z";

  it("evaluates isPublicationLive, getPublicationDisplayStatus, and validatePublicationInput", () => {
    expect(isPublicationLive({ status: "draft", publishAt: past }, now)).toBe(false);
    expect(isPublicationLive({ status: "published", publishAt: null }, now)).toBe(true);
    expect(isPublicationLive({ status: "published", publishAt: past }, now)).toBe(true);
    expect(isPublicationLive({ status: "published", publishAt: future }, now)).toBe(false);
    expect(isPublicationLive({ status: "published", publishAt: "not-a-date" }, now)).toBe(false);

    expect(getPublicationDisplayStatus({ status: "draft", publishAt: future }, now)).toBe("draft");
    expect(getPublicationDisplayStatus({ status: "published", publishAt: future }, now)).toBe("scheduled");
    expect(getPublicationDisplayStatus({ status: "published", publishAt: past }, now)).toBe("published");
    expect(getPublicationDisplayStatus({ status: "published", publishAt: null }, now)).toBe("published");

    const ok = validatePublicationInput({
      title: "Programada",
      status: "published",
      publishAt: "2026-12-01T12:00:00Z",
    });
    expect(ok.valid).toBe(true);
    if (ok.valid) {
      expect(ok.value.publishAt).toBe("2026-12-01T12:00:00.000Z");
    }

    const cleared = validatePublicationInput({ publishAt: null }, { partial: true, fixedSlug: "test" });
    expect(cleared.valid).toBe(true);
    if (cleared.valid) {
      expect(cleared.value.publishAt).toBeNull();
    }

    const invalid = validatePublicationInput({
      title: "Bad date",
      publishAt: "invalid-date-value",
    });
    expect(invalid.valid).toBe(false);
  });

  it("filters future publishAt posts in publishedPosts and buildSearchIndexItems fail-closed", () => {
    const posts = [
      {
        id: "live-no-schedule",
        body: "Visible ya",
        data: {
          title: "Live sin programación",
          pubDate: new Date("2026-11-27T00:00:00Z"),
          draft: false,
        },
      },
      {
        id: "live-past-schedule",
        body: "Visible tras fecha",
        data: {
          title: "Live ya cumplida",
          pubDate: new Date("2026-11-28T00:00:00Z"),
          publishAt: new Date(past),
          draft: false,
        },
      },
      {
        id: "future-scheduled",
        body: "No debe filtrarse",
        data: {
          title: "Programada a futuro",
          pubDate: new Date("2026-11-28T00:00:00Z"),
          publishAt: new Date(future),
          draft: false,
        },
      },
    ];

    const beforeIds = publishedPosts(posts, now).map((p) => p.id);
    expect(beforeIds).toEqual(["live-past-schedule", "live-no-schedule"]);

    const searchBefore = buildSearchIndexItems({ pages: [], posts, now });
    expect(searchBefore.map((e) => e.id)).toEqual([
      "publication:live-past-schedule",
      "publication:live-no-schedule",
    ]);

    const afterDate = new Date("2026-12-02T00:00:00.000Z");
    const afterIds = publishedPosts(posts, afterDate).map((p) => p.id);
    expect(afterIds).toContain("future-scheduled");

    const searchAfter = buildSearchIndexItems({ pages: [], posts, now: afterDate });
    expect(searchAfter.some((e) => e.id === "publication:future-scheduled")).toBe(true);
  });

  it("enforces D1 + SQLite parity, 404 before publishAt, 200 after, /publications.json filtering, and 409 POSSE guard", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "portaless-sched-"));
    const dbPath = join(tmpDir, "test.db");

    try {
      // 1. SQLite CRUD + endpoints
      const sqliteStore = await createPublicationsStore({ PORTALESS_SQLITE_PATH: dbPath });
      expect(sqliteStore).toBeTruthy();

      const futureIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      const created = await sqliteStore!.create({
        slug: "articulo-futuro",
        title: "Artículo Futuro",
        description: "No debe salir todavía",
        body: "Contenido programado",
        flairs: ["Guides"],
        status: "published",
        lang: "es",
        pubDate: new Date().toISOString(),
        publishAt: futureIso,
        updatedAt: new Date().toISOString(),
        updatedBy: "admin",
      });
      expect(created?.publishAt).toBe(futureIso);

      // listPublished() hides future post
      expect((await sqliteStore!.listPublished()).map((p) => p.slug)).not.toContain("articulo-futuro");
      // listAll() keeps it for admin
      expect((await sqliteStore!.listAll()).map((p) => p.slug)).toContain("articulo-futuro");
      sqliteStore!.db.close();

      // GET /blog/:slug -> 404 before publishAt
      const res404 = await getBlogPost({
        params: { slug: "articulo-futuro" },
        env: { PORTALESS_SQLITE_PATH: dbPath },
        request: new Request("https://example.com/blog/articulo-futuro"),
        next: () => new Response("next", { status: 200 }),
      });
      expect(res404.status).toBe(404);

      // GET /publications.json -> excludes future post
      const listResBefore = await getPublicationsJson({
        env: { PORTALESS_SQLITE_PATH: dbPath },
      });
      const listJsonBefore = await listResBefore.json();
      expect(listJsonBefore.publications).toHaveLength(0);

      // POST /admin/api/publications/:slug/syndicate -> 409 publication_scheduled
      const synRes = await handleSyndicatePost({
        request: new Request("https://example.com/admin/api/publications/articulo-futuro/syndicate", {
          method: "POST",
          body: JSON.stringify({ providers: ["atproto"] }),
        }),
        data: { user: { username: "admin", role: "admin" } },
        env: { PORTALESS_SQLITE_PATH: dbPath },
        params: { slug: "articulo-futuro" },
      });
      expect(synRes.status).toBe(409);
      const synBody = await synRes.json();
      expect(synBody.error).toBe("publication_scheduled");

      // Update publishAt to past (or clear with null) -> becomes 200 OK
      const store2 = await createPublicationsStore({ PORTALESS_SQLITE_PATH: dbPath });
      const pastIso = new Date(Date.now() - 60_000).toISOString();
      await store2!.update("articulo-futuro", { publishAt: pastIso });
      expect((await store2!.listPublished()).map((p) => p.slug)).toContain("articulo-futuro");
      await store2!.update("articulo-futuro", { publishAt: null });
      const clearedRow = await store2!.getBySlug("articulo-futuro");
      expect(clearedRow?.publishAt).toBeNull();
      store2!.db.close();

      const res200 = await getBlogPost({
        params: { slug: "articulo-futuro" },
        env: { PORTALESS_SQLITE_PATH: dbPath },
        request: new Request("https://example.com/blog/articulo-futuro"),
        next: () => new Response("next", { status: 200 }),
      });
      expect(res200.status).toBe(200);

      const listResAfter = await getPublicationsJson({
        env: { PORTALESS_SQLITE_PATH: dbPath },
      });
      const listJsonAfter = await listResAfter.json();
      expect(listJsonAfter.publications.map((p: { slug: string }) => p.slug)).toEqual([
        "articulo-futuro",
      ]);

      // 2. D1 adapter parity
      const d1Store = await createPublicationsStore({ DB: createFakeD1() });
      await d1Store!.create({
        slug: "d1-futuro",
        title: "D1 Futuro",
        description: "",
        body: "Texto",
        flairs: [],
        status: "published",
        lang: "es",
        pubDate: new Date().toISOString(),
        publishAt: futureIso,
        updatedAt: new Date().toISOString(),
        updatedBy: "admin",
      });
      expect(await d1Store!.listPublished()).toHaveLength(0);
      await d1Store!.update("d1-futuro", { publishAt: null });
      expect((await d1Store!.listPublished()).map((p) => p.slug)).toEqual(["d1-futuro"]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("round-trips publishAt in GitHub Direct markdown and keeps CSP A-07 intact in admin/publications.astro", () => {
    const mdWithSchedule = serializePublicationMarkdown({
      slug: "guia-programada",
      title: "Guía Programada",
      description: "Con fecha futura",
      pubDate: "2026-11-28T00:00:00.000Z",
      publishAt: "2026-12-05T15:30:00.000Z",
      status: "published",
      flairs: ["Guides"],
      lang: "es",
      body: "# Hola",
    });
    expect(mdWithSchedule).toContain('publishAt: "2026-12-05T15:30:00.000Z"');

    const parsed = parsePublicationMarkdown(mdWithSchedule, "guia-programada");
    expect(parsed.publishAt).toBe("2026-12-05T15:30:00.000Z");

    const mdWithoutSchedule = serializePublicationMarkdown({
      slug: "sin-programacion",
      title: "Sin Programación",
      status: "published",
      body: "Normal",
    });
    expect(mdWithoutSchedule).not.toContain("publishAt:");

    const adminAstro = readFileSync(
      resolve(process.cwd(), "src/pages/admin/publications.astro"),
      "utf8"
    );
    expect(adminAstro).toContain('id="pub-publish-at"');
    expect(adminAstro).toContain('type="datetime-local"');
    expect(adminAstro).not.toMatch(/<script[^>]*is:inline/);
    expect(adminAstro).not.toMatch(/\son(?:click|input|change|submit|load)=/i);
  });
});
