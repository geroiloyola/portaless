import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applySchema } from "../../scripts/setup.mjs";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";
import { onRequestGet as blogSlugGet } from "../../functions/blog/[slug].js";
import { onRequestPost as outgoingWebmentionsPost } from "../../functions/admin/api/publications/[slug]/webmentions.js";
import {
  getRepostMicroformatClass,
  validatePublicationInput,
  validateRepostOf,
} from "../../src/lib/publications";
import {
  parsePublicationMarkdown,
  serializePublicationMarkdown,
} from "../../src/lib/github-direct-commit";
import { buildAtomXml, buildRssXml } from "../../src/lib/feeds";

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

async function makeTempEnv() {
  const dir = mkdtempSync(join(tmpdir(), "portaless-repost-"));
  cleanup.push(dir);
  const dbPath = join(dir, "portaless.db");
  await applySchema(dbPath, { quiet: true });
  return {
    PORTALESS_DB_PATH: dbPath,
    PORTALESS_SQLITE_PATH: dbPath,
    SITE_URL: "https://mi-nodo.example",
  };
}

describe("publications repostOf: validación y seguridad fail-closed", () => {
  it("acepta los 4 tipos, deriva origin y permite cuerpo opcional en repost", () => {
    for (const kind of ["repost", "quote", "reply", "reaction"] as const) {
      const check = validateRepostOf({
        kind,
        url: "https://verared.github.io/nota-1",
        title: "Nota original",
        author: "Verared",
        excerpt: "Extracto citado",
        did: "did:apw:verared.github.io",
      });
      expect(check.valid).toBe(true);
      if (check.valid) {
        expect(check.value?.origin).toBe("verared.github.io");
        expect(check.value?.kind).toBe(kind);
      }
    }

    expect(getRepostMicroformatClass("repost")).toBe("u-repost-of");
    expect(getRepostMicroformatClass("quote")).toBe("u-quotation-of");
    expect(getRepostMicroformatClass("reply")).toBe("u-in-reply-to");
    expect(getRepostMicroformatClass("reaction")).toBe("u-like-of");

    const pubCheck = validatePublicationInput({
      slug: "repost-verared",
      title: "Amplificando nota de Verared",
      body: "",
      status: "published",
      repostOf: {
        kind: "repost",
        url: "https://verared.github.io/nota-1",
      },
    });
    expect(pubCheck.valid).toBe(true);
  });

  it("rechaza javascript:, http://, IPs privadas/SSRF, kind inválido y DID malformado", () => {
    for (const badUrl of [
      "javascript:alert(1)",
      "http://verared.github.io/nota",
      "https://127.0.0.1/nota",
      "https://169.254.169.254/latest",
      "https://localhost/nota",
    ]) {
      expect(validateRepostOf({ kind: "repost", url: badUrl }).valid).toBe(false);
    }

    expect(validateRepostOf({ kind: "invalid-kind", url: "https://verared.github.io/nota" }).valid).toBe(false);
    expect(
      validateRepostOf({
        kind: "quote",
        url: "https://verared.github.io/nota",
        did: "not-a-did",
      }).valid,
    ).toBe(false);
  });
});

describe("publications repostOf: round-trip Markdown (GitHub Directo)", () => {
  it("serializa y parsea repostOf limpiamente y lo omite cuando es null", () => {
    const mdWithRepost = serializePublicationMarkdown({
      slug: "cita-verared",
      title: "Mi opinión sobre Verared",
      description: "POV",
      pubDate: "2026-11-28",
      status: "published",
      flairs: ["POV"],
      lang: "es",
      repostOf: {
        kind: "quote",
        url: "https://verared.github.io/protocolo",
        title: "Protocolo APW",
        author: "Verared",
        excerpt: "Texto citado",
        did: "did:apw:verared.github.io",
      },
      body: "Totalmente de acuerdo con este enfoque.",
    });
    expect(mdWithRepost).toContain("repostOf:");
    const parsed = parsePublicationMarkdown(mdWithRepost, "cita-verared");
    expect(parsed.repostOf).toMatchObject({
      kind: "quote",
      url: "https://verared.github.io/protocolo",
      title: "Protocolo APW",
      author: "Verared",
      origin: "verared.github.io",
      excerpt: "Texto citado",
      did: "did:apw:verared.github.io",
    });

    const mdNormal = serializePublicationMarkdown({
      slug: "post-normal",
      title: "Post normal",
      pubDate: "2026-11-28",
      status: "published",
      body: "Contenido normal.",
      repostOf: null,
    });
    expect(mdNormal).not.toContain("repostOf:");
    expect(parsePublicationMarkdown(mdNormal, "post-normal").repostOf).toBeUndefined();
  });
});

describe("publications repostOf: DB, render HTML anti-XSS, feeds RSS/Atom y Webmentions", () => {
  it("persiste en SQLite, renderiza Microformats2 escapado, incluye blockquote en feeds y envía Webmention a repostOf.url", async () => {
    const env = await makeTempEnv();
    const store = (await createPublicationsStore(env))!;

    await store.create({
      slug: "respuesta-apw",
      title: "Respuesta sobre APW",
      description: "Mi POV",
      body: "Excelente punto.",
      flairs: ["APW"],
      status: "published",
      lang: "es",
      pubDate: "2026-11-28",
      repostOf: {
        kind: "reply",
        url: "https://externo.example/apw-post",
        title: 'Post <script>alert(1)</script>',
        author: "Autora",
        origin: "externo.example",
        excerpt: 'Extracto <img src=x onerror=alert(2)>',
      },
      updatedAt: new Date().toISOString(),
      updatedBy: "admin",
      authorId: "admin",
    });

    const fetched = await store.getBySlug("respuesta-apw");
    expect(fetched?.repostOf?.kind).toBe("reply");

    const htmlRes = await blogSlugGet({
      params: { slug: "respuesta-apw" },
      request: new Request("https://mi-nodo.example/blog/respuesta-apw/"),
      env,
      next: () => new Response("next", { status: 404 }),
    });
    const html = await htmlRes.text();
    expect(html).toContain("u-in-reply-to");
    expect(html).toContain("externo.example");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img src=x");

    const feedInput = {
      siteTitle: "Mi Sitio",
      siteUrl: "https://mi-nodo.example",
      feedUrl: "https://mi-nodo.example/rss.xml",
      items: [
        {
          slug: "respuesta-apw",
          title: "Respuesta sobre APW",
          url: "https://mi-nodo.example/blog/respuesta-apw/",
          bodyMarkdown: "Excelente punto.",
          pubDate: "2026-11-28T00:00:00.000Z",
          repostOf: fetched?.repostOf,
        },
      ],
    };
    const rss = buildRssXml(feedInput);
    const atom = buildAtomXml({ ...feedInput, feedUrl: "https://mi-nodo.example/atom.xml" });
    expect(rss).toContain("<blockquote>");
    expect(rss).toContain("https://externo.example/apw-post");
    expect(atom).toContain("&lt;blockquote&gt;");
    expect(atom).toContain("https://externo.example/apw-post");

    // Webmention saliente automática hacia repostOf.url
    const sentTo: string[] = [];
    const mockFetch = async (url: string) => {
      if (url === "https://externo.example/apw-post") {
        return new Response("<html></html>", {
          status: 200,
          headers: { link: '<https://externo.example/wm>; rel="webmention"' },
        });
      }
      if (url === "https://externo.example/wm") {
        sentTo.push(url);
        return new Response("Accepted", { status: 202 });
      }
      return new Response("Not found", { status: 404 });
    };

    const wmRes = await outgoingWebmentionsPost({
      params: { slug: "respuesta-apw" },
      request: new Request("https://mi-nodo.example/admin/api/publications/respuesta-apw/webmentions", {
        method: "POST",
      }),
      data: { user: { username: "ed", role: "editor" } },
      env: { ...env, __webmentionFetch: mockFetch },
    });
    expect(wmRes.status).toBe(200);
    expect(sentTo).toEqual(["https://externo.example/wm"]);
  });
});
