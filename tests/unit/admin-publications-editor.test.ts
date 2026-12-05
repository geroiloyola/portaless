import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applySchema } from "../../scripts/setup.mjs";
import {
  renderSafeMarkdown,
  sanitizeMarkdownUrl,
  slugifyTitle,
  validatePublicationInput,
} from "../../functions/_shared/publications.js";
import { SECURITY_HEADERS } from "../../functions/_shared/security-headers.js";
import * as apiList from "../../functions/admin/api/publications.js";
import * as apiItem from "../../functions/admin/api/publications/[slug].js";
import * as publicBlog from "../../functions/blog/[slug].js";
import * as publicJson from "../../functions/publications.json.js";

const root = join(__dirname, "..", "..");

describe("Publications schema validation & XSS-safe Markdown", () => {
  it("validates slug, title, flairs, status, and body limits", () => {
    expect(slugifyTitle("Guía rápida de APW & LTP!")).toBe("guia-rapida-de-apw-ltp");

    const ok = validatePublicationInput({
      title: "Mi primera publicación",
      description: "Resumen corto",
      flairs: ["APW", "Guía"],
      status: "draft",
      body: "# Hola\n\nContenido",
    });
    expect(ok.valid).toBe(true);
    if (ok.valid) {
      expect(ok.value.slug).toBe("mi-primera-publicacion");
      expect(ok.value.flairs).toEqual(["APW", "Guía"]);
    }

    expect(validatePublicationInput({ title: "" }).valid).toBe(false);
    expect(validatePublicationInput({ title: "Ok", slug: "Bad Slug!" }).valid).toBe(false);
    expect(validatePublicationInput({ title: "Ok", flairs: ["<script>"] }).valid).toBe(false);
    expect(
      validatePublicationInput({ title: "Ok", flairs: Array.from({ length: 11 }, (_, i) => `f${i}`) }).valid
    ).toBe(false);
    expect(validatePublicationInput({ title: "Ok", status: "archived" }).valid).toBe(false);
  });

  it("blocks XSS payloads in raw HTML and dangerous URLs", () => {
    expect(sanitizeMarkdownUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeMarkdownUrl("  java\tscript:alert(1)")).toBeNull();
    expect(sanitizeMarkdownUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(sanitizeMarkdownUrl("//evil.example/x")).toBeNull();
    expect(sanitizeMarkdownUrl("/images/img-123")).toBe("/images/img-123");
    expect(sanitizeMarkdownUrl("https://example.test/post")).toBe("https://example.test/post");

    const md = [
      "# Título <script>alert(1)</script>",
      "",
      "<iframe src=\"https://evil.test\"></iframe>",
      "<img src=x onerror=alert(1)>",
      "[click](javascript:alert(1))",
      "![pic](data:text/html,xss)",
      "![ok](/images/img-1)",
      "[safe](https://portaless.org)",
    ].join("\n");

    const html = renderSafeMarkdown(md);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<iframe");
    expect(html).not.toMatch(/<img[^>]*onerror=/i);
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:text/html");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    // v0.10.0 (E3): el renderer emite lazy + decoding async via media-responsive.
    expect(html).toContain('<img src="/images/img-1" alt="ok" loading="lazy" decoding="async" />');
    expect(html).toContain('<a href="https://portaless.org" target="_blank" rel="noopener noreferrer">safe</a>');
  });
});

describe("Publications CRUD API & public privacy (SQLite + D1)", () => {
  const tmp = mkdtempSync(join(tmpdir(), "portaless-publications-"));
  const dbPath = join(tmp, "portaless.db");
  const admin = { username: "admin-pub", role: "admin" };
  const viewer = { username: "viewer-pub", role: "viewer" };
  let env: Record<string, unknown>;

  function ctx(opts: {
    user?: unknown;
    body?: unknown;
    method?: string;
    params?: Record<string, string>;
    url?: string;
    customEnv?: Record<string, unknown>;
  } = {}) {
    const request = new Request(opts.url ?? "http://x.test/admin/api/publications", {
      method: opts.method ?? "GET",
      headers: opts.body !== undefined ? { "content-type": "application/json" } : {},
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    return {
      request,
      env: opts.customEnv ?? env,
      params: opts.params ?? {},
      data: opts.user !== undefined ? (opts.user ? { user: opts.user } : {}) : { user: admin },
      next: async () => new Response("static-fallback", { status: 200 }),
    } as any;
  }

  beforeAll(async () => {
    await applySchema(dbPath, { quiet: true });
    env = { PORTALESS_SQLITE_PATH: dbPath };
  });

  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("enforces auth (401/403) and full CRUD + 409 conflict on SQLite", async () => {
    expect((await apiList.onRequestGet(ctx({ user: null }))).status).toBe(401);
    expect((await apiList.onRequestPost(ctx({ user: null, method: "POST", body: {} }))).status).toBe(401);
    expect((await apiList.onRequestPost(ctx({ user: viewer, method: "POST", body: {} }))).status).toBe(403);

    const createRes = await apiList.onRequestPost(
      ctx({
        method: "POST",
        body: {
          title: "Primer Artículo",
          slug: "primer-articulo",
          description: "Borrador inicial",
          flairs: ["APW", "Guía"],
          status: "draft",
          body: "# Hola\n\n<script>alert(1)</script>",
        },
      })
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.publication.status).toBe("draft");

    // Duplicate slug -> 409 Conflict
    const dupRes = await apiList.onRequestPost(
      ctx({
        method: "POST",
        body: { title: "Otro", slug: "primer-articulo", status: "draft", body: "x" },
      })
    );
    expect(dupRes.status).toBe(409);

    // Draft MUST NOT appear on public /blog/:slug or /publications.json
    const draftPublic = await publicBlog.onRequestGet(
      ctx({ params: { slug: "primer-articulo" }, url: "http://x.test/blog/primer-articulo/" })
    );
    expect(draftPublic.status).toBe(404);

    const jsonDraft = await (await publicJson.onRequestGet(ctx())).json();
    expect(jsonDraft.publications).toHaveLength(0);

    // Viewer can GET list/item, cannot PUT/DELETE
    expect((await apiList.onRequestGet(ctx({ user: viewer }))).status).toBe(200);
    expect(
      (await apiItem.onRequestPut(ctx({ user: viewer, method: "PUT", params: { slug: "primer-articulo" }, body: { title: "x" } }))).status
    ).toBe(403);
    expect(
      (await apiItem.onRequestDelete(ctx({ user: viewer, method: "DELETE", params: { slug: "primer-articulo" } }))).status
    ).toBe(403);

    // Admin updates draft -> published
    const putRes = await apiItem.onRequestPut(
      ctx({
        method: "PUT",
        params: { slug: "primer-articulo" },
        body: { status: "published", title: "Primer Artículo Publicado" },
      })
    );
    expect(putRes.status).toBe(200);
    expect((await putRes.json()).publication.status).toBe("published");

    // Now /blog/primer-articulo returns 200 with sanitized HTML & security headers
    const pubRes = await publicBlog.onRequestGet(
      ctx({ params: { slug: "primer-articulo" }, url: "http://x.test/blog/primer-articulo/" })
    );
    expect(pubRes.status).toBe(200);
    expect(pubRes.headers.get("content-security-policy")).toBe(SECURITY_HEADERS["content-security-policy"]);
    const html = await pubRes.text();
    expect(html).toContain("Primer Artículo Publicado");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");

    // /publications.json lists the published item
    const jsonPub = await (await publicJson.onRequestGet(ctx())).json();
    expect(jsonPub.publications).toHaveLength(1);
    expect(jsonPub.publications[0].slug).toBe("primer-articulo");

    // Static .md and unknown slugs delegate cleanly to next()
    const staticMd = await publicBlog.onRequestGet(
      ctx({ params: { slug: "welcome.md" }, url: "http://x.test/blog/welcome.md" })
    );
    expect(await staticMd.text()).toBe("static-fallback");

    // Delete
    const delRes = await apiItem.onRequestDelete(
      ctx({ method: "DELETE", params: { slug: "primer-articulo" } })
    );
    expect(delRes.status).toBe(200);
    expect((await delRes.json()).removed).toBe(true);
  });

  it("works with D1 mock and returns empty 200 on unconfigured /publications.json", async () => {
    const emptyJson = await publicJson.onRequestGet(ctx({ customEnv: {} }));
    expect(emptyJson.status).toBe(200);
    expect(await emptyJson.json()).toEqual({ source: "node", publications: [], provenancePolicy: { enabled: true, displayPublic: true } });

    const rows = new Map<string, any>();
    const mockD1 = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              async run() {
                if (sql.startsWith("INSERT INTO publications")) {
                  const [slug, title, description, body, flairs_json, status, lang, pub_date, updated_at, updated_by] = args;
                  if (rows.has(slug)) throw new Error("UNIQUE constraint failed");
                  rows.set(slug, { slug, title, description, body, flairs_json, status, lang, pub_date, updated_at, updated_by });
                }
                return { meta: { changes: 1 } };
              },
              async all() {
                if (sql.includes("WHERE slug = ?")) {
                  const hit = rows.get(args[0]);
                  return { results: hit ? [hit] : [] };
                }
                if (sql.includes("WHERE status = 'published'")) {
                  return { results: Array.from(rows.values()).filter((r) => r.status === "published") };
                }
                return { results: Array.from(rows.values()) };
              },
            };
          },
        };
      },
    };

    const d1Res = await apiList.onRequestPost(
      ctx({
        method: "POST",
        customEnv: { DB: mockD1 },
        body: { title: "D1 Post", slug: "d1-post", status: "published", body: "## Hola D1" },
      })
    );
    expect(d1Res.status).toBe(201);
    const listRes = await apiList.onRequestGet(ctx({ customEnv: { DB: mockD1 } }));
    expect((await listRes.json()).publications).toHaveLength(1);
  });
});

describe("/admin/publications UI CSP & terminology", () => {
  const src = readFileSync(join(root, "src", "pages", "admin", "publications.astro"), "utf8");

  it("uses Publications terminology without Blog and satisfies strict CSP A-07", () => {
    expect(src).toContain("Publications");
    expect(src).not.toMatch(/\bBlog\b/);
    expect(src).not.toMatch(/\son[a-z]+\s*=/i);
    expect(src).not.toContain("is:inline");
  });
});
