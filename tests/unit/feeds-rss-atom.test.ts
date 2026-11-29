import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  absolutizeHtmlUrls,
  buildAtomXml,
  buildRssXml,
  mergeFeedItems,
  wrapCdata,
} from "../../src/lib/feeds";
import { publishedPosts } from "../../src/lib/llms-txt";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";
import { onRequestGet as getDynamicRss } from "../../functions/rss.xml.js";
import { onRequestGet as getDynamicAtom } from "../../functions/atom.xml.js";

describe("RSS 2.0 (<content:encoded>) & Atom 1.0 feeds", () => {
  it("buildRssXml emits xmlns:content, atom:link self, categories, absolutized URLs, CDATA ]]> escape, and XSS sanitization", () => {
    const xml = buildRssXml({
      siteTitle: "Portaless Demo",
      siteDescription: "Sitio de prueba",
      siteUrl: "https://example.com",
      feedUrl: "https://example.com/rss.xml",
      lang: "es",
      items: [
        {
          slug: "guia-segura",
          title: "Guía Segura & Rápida",
          description: "Resumen con <etiqueta>",
          url: "https://example.com/blog/guia-segura/",
          flairs: ["Guides", "APW"],
          pubDate: new Date("2026-11-20T12:00:00Z"),
          bodyMarkdown: [
            "# Título",
            "",
            "Texto con ![foto](/images/hero.png) y [enlace](/pages/bio/) y ]]> cierre.",
            "",
            "<script>alert(1)</script>",
            "",
            "[malo](javascript:alert(1))",
          ].join("\n"),
        },
      ],
    });

    expect(xml).toContain('xmlns:content="http://purl.org/rss/1.0/modules/content/"');
    expect(xml).toContain('<atom:link href="https://example.com/rss.xml" rel="self" type="application/rss+xml" />');
    expect(xml).toContain("<category>Guides</category>");
    expect(xml).toContain("<category>APW</category>");
    expect(xml).toContain("<content:encoded><![CDATA[");
    expect(xml).toContain("<h1>Título</h1>");
    expect(xml).toContain('src="https://example.com/images/hero.png"');
    expect(xml).toContain('href="https://example.com/pages/bio/"');
    expect(xml).toContain("]]&gt;");
    expect(xml).not.toContain("<script>");
    expect(xml).not.toContain("javascript:");
  });

  it("buildAtomXml emits valid RFC 4287 Atom 1.0 entries and mergeFeedItems deduplicates by slug", () => {
    const merged = mergeFeedItems(
      [
        {
          slug: "post-a",
          title: "Static A",
          url: "https://example.com/blog/post-a/",
          bodyMarkdown: "Static",
          pubDate: "2026-11-01T00:00:00Z",
          updatedAt: "2026-11-01T00:00:00Z",
        },
        {
          slug: "post-b",
          title: "Static B",
          url: "https://example.com/blog/post-b/",
          bodyMarkdown: "Body B",
          pubDate: "2026-11-02T00:00:00Z",
        },
      ],
      [
        {
          slug: "post-a",
          title: "Dynamic A",
          url: "https://example.com/blog/post-a/",
          bodyMarkdown: "**Dynamic**",
          flairs: ["News"],
          pubDate: "2026-11-01T00:00:00Z",
          updatedAt: "2026-11-10T00:00:00Z",
        },
      ]
    );
    expect(merged).toHaveLength(2);
    expect(merged.find((i) => i.slug === "post-a")?.title).toBe("Dynamic A");

    const atom = buildAtomXml({
      siteTitle: "Portaless Demo",
      siteDescription: "Atom test",
      siteUrl: "https://example.com",
      feedUrl: "https://example.com/atom.xml",
      lang: "es",
      items: merged,
    });

    expect(atom).toContain('<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="es">');
    expect(atom).toContain('<link href="https://example.com/atom.xml" rel="self" type="application/atom+xml" />');
    expect(atom).toContain("<entry>");
    expect(atom).toContain("<published>2026-11-01T00:00:00.000Z</published>");
    expect(atom).toContain("<updated>2026-11-10T00:00:00.000Z</updated>");
    expect(atom).toContain('<category term="News" />');
    expect(atom).toContain('<content type="html">&lt;p&gt;&lt;strong&gt;Dynamic&lt;/strong&gt;&lt;/p&gt;</content>');
  });

  it("excludes draft and future scheduled posts fail-closed in static publishedPosts() and dynamic SQLite/D1 handlers", async () => {
    const now = new Date("2026-11-28T12:00:00Z");
    const staticFiltered = publishedPosts(
      [
        { id: "live", data: { draft: false, pubDate: new Date("2026-11-20T00:00:00Z") } },
        { id: "draft-post", data: { draft: true, pubDate: new Date("2026-11-21T00:00:00Z") } },
        {
          id: "future-post",
          data: {
            draft: false,
            pubDate: new Date("2026-11-22T00:00:00Z"),
            publishAt: new Date("2026-12-01T00:00:00Z"),
          },
        },
      ],
      now
    );
    expect(staticFiltered.map((p) => p.id)).toEqual(["live"]);

    const tmpDir = mkdtempSync(join(tmpdir(), "portaless-feeds-"));
    const dbPath = join(tmpDir, "feeds.db");

    try {
      // Without DB -> delegates to next()
      const nextRes = await getDynamicRss({
        env: {},
        request: new Request("https://example.com/rss.xml"),
        next: () => new Response("<static-rss/>", { status: 200 }),
      });
      expect(await nextRes.text()).toBe("<static-rss/>");

      const store = await createPublicationsStore({ PORTALESS_SQLITE_PATH: dbPath });
      await store!.create({
        slug: "live-db",
        title: "Live DB",
        description: "Visible",
        body: "# Live\nContenido **real**.",
        flairs: ["Research"],
        status: "published",
        lang: "es",
        pubDate: new Date(Date.now() - 60_000).toISOString(),
        publishAt: null,
        authorId: "secret-author",
        updatedAt: new Date().toISOString(),
        updatedBy: "admin",
      });
      await store!.create({
        slug: "draft-db",
        title: "Draft DB",
        description: "",
        body: "Secret draft",
        flairs: [],
        status: "draft",
        lang: "es",
        pubDate: new Date().toISOString(),
        publishAt: null,
        authorId: "secret-author",
        updatedAt: new Date().toISOString(),
        updatedBy: "admin",
      });
      await store!.create({
        slug: "scheduled-db",
        title: "Scheduled DB",
        description: "",
        body: "Secret future",
        flairs: [],
        status: "published",
        lang: "es",
        pubDate: new Date().toISOString(),
        publishAt: new Date(Date.now() + 86_400_000).toISOString(),
        authorId: "secret-author",
        updatedAt: new Date().toISOString(),
        updatedBy: "admin",
      });
      store!.db.close();

      const rssRes = await getDynamicRss({
        env: { PORTALESS_SQLITE_PATH: dbPath },
        request: new Request("https://example.com/rss.xml"),
        next: () => new Response("fallback", { status: 200 }),
      });
      expect(rssRes.status).toBe(200);
      expect(rssRes.headers.get("content-type")).toContain("application/rss+xml");
      const rssText = await rssRes.text();
      expect(rssText).toContain("Live DB");
      expect(rssText).toContain("<h1>Live</h1>");
      expect(rssText).not.toContain("Draft DB");
      expect(rssText).not.toContain("Scheduled DB");
      expect(rssText).not.toContain("secret-author");

      const atomRes = await getDynamicAtom({
        env: { PORTALESS_SQLITE_PATH: dbPath },
        request: new Request("https://example.com/atom.xml"),
        next: () => new Response("fallback", { status: 200 }),
      });
      expect(atomRes.status).toBe(200);
      expect(atomRes.headers.get("content-type")).toContain("application/atom+xml");
      const atomText = await atomRes.text();
      expect(atomText).toContain("Live DB");
      expect(atomText).not.toContain("Draft DB");
      expect(atomText).not.toContain("Scheduled DB");
      expect(atomText).not.toContain("secret-author");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("declares RSS and Atom autodiscovery links in BaseLayout.astro", () => {
    const layout = readFileSync(
      resolve(process.cwd(), "src/layouts/BaseLayout.astro"),
      "utf8"
    );
    expect(layout).toContain('type="application/rss+xml"');
    expect(layout).toContain('type="application/atom+xml"');
    expect(wrapCdata("a]]>b")).toBe("<![CDATA[a]]]]><![CDATA[>b]]>");
    expect(absolutizeHtmlUrls('<img src="/a.png" />', "https://ex.com/sub/")).toBe(
      '<img src="https://ex.com/a.png" />'
    );
  });
});
