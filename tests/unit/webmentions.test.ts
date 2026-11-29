import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applySchema } from "../../scripts/setup.mjs";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";
import { onRequestPost as webmentionPost } from "../../functions/api/webmention.js";
import { onRequestGet as webmentionsPublicGet } from "../../functions/api/webmentions.js";
import { onRequestGet as blogSlugGet } from "../../functions/blog/[slug].js";
import { onRequestGet as adminWebmentionsGet } from "../../functions/admin/api/webmentions.js";
import {
  onRequestDelete as adminWebmentionDelete,
  onRequestPatch as adminWebmentionPatch,
} from "../../functions/admin/api/webmentions/[id].js";
import { onRequestPost as outgoingWebmentionsPost } from "../../functions/admin/api/publications/[slug]/webmentions.js";
import {
  discoverWebmentionEndpoint,
  verifyIncomingWebmention,
} from "../../src/lib/webmentions";

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

async function makeTempEnv() {
  const dir = mkdtempSync(join(tmpdir(), "portaless-wm-"));
  cleanup.push(dir);
  const dbPath = join(dir, "portaless.db");
  await applySchema(dbPath, { quiet: true });
  return {
    PORTALESS_DB_PATH: dbPath,
    PORTALESS_SQLITE_PATH: dbPath,
    SITE_URL: "https://ejemplo.org",
    WEBMENTION_RATE_LIMIT_MAX: "100",
  };
}

describe("webmentions: verificación entrante y anti-SSRF", () => {
  it("rechaza SSRF (http, 127.0.0.1, 169.254.169.254, redirección a IP privada)", async () => {
    const ssrfSources = [
      "http://externo.org/post",
      "https://127.0.0.1/post",
      "https://169.254.169.254/latest/meta-data",
      "https://localhost/post",
    ];
    for (const source of ssrfSources) {
      const res = await verifyIncomingWebmention({
        source,
        target: "https://ejemplo.org/blog/mi-post/",
        siteOrigin: "https://ejemplo.org",
      });
      expect(res.ok).toBe(false);
    }

    const redirectFetch = async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://127.0.0.1/internal" },
      });
    const redirRes = await verifyIncomingWebmention({
      source: "https://externo.org/post",
      target: "https://ejemplo.org/blog/mi-post/",
      siteOrigin: "https://ejemplo.org",
      fetchImpl: redirectFetch as any,
    });
    expect(redirRes.ok).toBe(false);
    if (!redirRes.ok) expect(redirRes.error).toBe("ssrf_blocked");
  });

  it("rechaza si source no enlaza a target y elimina en 410 Gone", async () => {
    const noLinkFetch = async () =>
      new Response("<html><body><a href='https://otro.org/'>Otro</a></body></html>", { status: 200 });
    const res1 = await verifyIncomingWebmention({
      source: "https://externo.org/sin-link",
      target: "https://ejemplo.org/blog/mi-post/",
      siteOrigin: "https://ejemplo.org",
      fetchImpl: noLinkFetch as any,
    });
    expect(res1.ok).toBe(false);
    if (!res1.ok) expect(res1.error).toBe("link_not_found");

    const goneFetch = async () => new Response("Gone", { status: 410 });
    const res2 = await verifyIncomingWebmention({
      source: "https://externo.org/borrado",
      target: "https://ejemplo.org/blog/mi-post/",
      siteOrigin: "https://ejemplo.org",
      fetchImpl: goneFetch as any,
    });
    expect(res2.ok).toBe(true);
    if (res2.ok) expect(res2.action).toBe("delete");
  });
});

describe("webmentions: flujo completo entrante, moderación fail-closed, RBAC y envío saliente", () => {
  it("cubre pending->approved, XSS escape, draft/scheduled 404/409, RBAC y discovery Link/<link>", async () => {
    const env = await makeTempEnv();
    const pubStore = (await createPublicationsStore(env))!;

    await pubStore.create({
      slug: "post-draft",
      title: "Draft",
      description: "",
      body: "Borrador",
      flairs: [],
      status: "draft",
      lang: "es",
      pubDate: "2026-11-28",
      updatedAt: new Date().toISOString(),
      updatedBy: "admin",
      authorId: "admin",
    });

    await pubStore.create({
      slug: "post-futuro",
      title: "Futuro",
      description: "",
      body: "Futuro",
      flairs: [],
      status: "published",
      lang: "es",
      pubDate: "2026-11-28",
      publishAt: new Date(Date.now() + 86_400_000).toISOString(),
      updatedAt: new Date().toISOString(),
      updatedBy: "admin",
      authorId: "admin",
    });

    await pubStore.create({
      slug: "post-vivo",
      title: "Post Vivo",
      description: "Desc",
      body: "Lee [esto](https://destino-header.org/articulo) y [aquello](https://destino-html.org/nota).",
      flairs: ["webmention"],
      status: "published",
      lang: "es",
      pubDate: "2026-11-28",
      updatedAt: new Date().toISOString(),
      updatedBy: "admin",
      authorId: "admin",
    });

    const sentOut: Array<{ url: string; body: string }> = [];
    const mockFetch = async (url: string, init?: any) => {
      if (url === "https://externo.org/respuesta-xss") {
        return new Response(
          `<html><head><title>Blog Externo</title></head><body>
            <article class="h-entry">
              <span class="p-author">Ana &lt;script&gt;alert(1)&lt;/script&gt;</span>
              <a class="u-in-reply-to" href="https://ejemplo.org/blog/post-vivo/">Enlace</a>
              <div class="e-content"><script>evil()</script>Excelente artículo!</div>
            </article>
          </body></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (url === "https://destino-header.org/articulo") {
        return new Response("<html></html>", {
          status: 200,
          headers: { link: '<https://destino-header.org/wm>; rel="webmention"' },
        });
      }
      if (url === "https://destino-html.org/nota") {
        return new Response(
          '<html><head><link rel="webmention" href="/webmention-endpoint" /></head></html>',
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (
        url === "https://destino-header.org/wm" ||
        url === "https://destino-html.org/webmention-endpoint"
      ) {
        sentOut.push({ url, body: String(init?.body || "") });
        return new Response("Accepted", { status: 202 });
      }
      return new Response("Not found", { status: 404 });
    };
    const runtimeEnv = { ...env, __webmentionFetch: mockFetch };

    // 1. Draft y scheduled devuelven 404 en POST /api/webmention
    for (const slug of ["post-draft", "post-futuro"]) {
      const r = await webmentionPost({
        request: new Request("https://ejemplo.org/api/webmention", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            source: "https://externo.org/respuesta-xss",
            target: `https://ejemplo.org/blog/${slug}/`,
          }).toString(),
        }),
        env: runtimeEnv,
      });
      expect(r.status).toBe(404);
    }

    // 2. Entrante válido -> 202 pending, NO visible en público todavía
    const inRes = await webmentionPost({
      request: new Request("https://ejemplo.org/api/webmention", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          source: "https://externo.org/respuesta-xss",
          target: "https://ejemplo.org/blog/post-vivo/",
        }).toString(),
      }),
      env: runtimeEnv,
    });
    expect(inRes.status).toBe(202);
    const inJson = await inRes.json();
    expect(inJson.status).toBe("pending");
    const mentionId = inJson.id;

    const pubBefore = await webmentionsPublicGet({
      request: new Request("https://ejemplo.org/api/webmentions?target=/blog/post-vivo/"),
      env: runtimeEnv,
    });
    expect(pubBefore.status).toBe(200);
    expect((await pubBefore.json()).items).toEqual([]);

    // 3. RBAC en moderación: author/viewer 403; editor aprueba 200
    const authorMod = await adminWebmentionPatch({
      params: { id: mentionId },
      request: new Request(`https://ejemplo.org/admin/api/webmentions/${mentionId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "approved" }),
      }),
      data: { user: { username: "au", role: "author" } },
      env: runtimeEnv,
    });
    expect(authorMod.status).toBe(403);

    const editorList = await adminWebmentionsGet({
      request: new Request("https://ejemplo.org/admin/api/webmentions?status=pending"),
      data: { user: { username: "ed", role: "editor" } },
      env: runtimeEnv,
    });
    expect(editorList.status).toBe(200);
    expect((await editorList.json()).counts.pending).toBe(1);

    const editorApprove = await adminWebmentionPatch({
      params: { id: mentionId },
      request: new Request(`https://ejemplo.org/admin/api/webmentions/${mentionId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "approved" }),
      }),
      data: { user: { username: "ed", role: "editor" } },
      env: runtimeEnv,
    });
    expect(editorApprove.status).toBe(200);

    // 4. Visible en GET /api/webmentions y GET /blog/post-vivo sin <script>
    const pubAfter = await webmentionsPublicGet({
      request: new Request("https://ejemplo.org/api/webmentions?target=/blog/post-vivo/"),
      env: runtimeEnv,
    });
    const pubAfterJson = await pubAfter.json();
    expect(pubAfterJson.items).toHaveLength(1);
    expect(pubAfterJson.items[0].mentionType).toBe("reply");
    expect(pubAfterJson.items[0].excerpt).not.toContain("<script>");

    const blogHtmlRes = await blogSlugGet({
      params: { slug: "post-vivo" },
      request: new Request("https://ejemplo.org/blog/post-vivo/"),
      env: runtimeEnv,
      next: () => new Response("next", { status: 404 }),
    });
    expect(blogHtmlRes.status).toBe(200);
    const blogHtml = await blogHtmlRes.text();
    expect(blogHtml).toContain("Menciones y respuestas");
    expect(blogHtml).toContain('rel="ugc nofollow noopener noreferrer"');
    expect(blogHtml).not.toContain("<script>evil()");

    // 5. Envío saliente: draft/scheduled -> 409; live -> descubre Link y <link> y envía
    const draftOut = await outgoingWebmentionsPost({
      params: { slug: "post-draft" },
      request: new Request("https://ejemplo.org/admin/api/publications/post-draft/webmentions", { method: "POST" }),
      data: { user: { username: "ed", role: "editor" } },
      env: runtimeEnv,
    });
    expect(draftOut.status).toBe(409);

    const liveOut = await outgoingWebmentionsPost({
      params: { slug: "post-vivo" },
      request: new Request("https://ejemplo.org/admin/api/publications/post-vivo/webmentions", { method: "POST" }),
      data: { user: { username: "ed", role: "editor" } },
      env: runtimeEnv,
    });
    expect(liveOut.status).toBe(200);
    const outJson = await liveOut.json();
    expect(outJson.sent).toHaveLength(2);
    expect(sentOut.map((s) => s.url)).toEqual([
      "https://destino-header.org/wm",
      "https://destino-html.org/webmention-endpoint",
    ]);

    // 6. Discovery unit check
    expect(await discoverWebmentionEndpoint("https://destino-header.org/articulo", mockFetch as any)).toBe(
      "https://destino-header.org/wm",
    );

    // 7. DELETE solo admin: editor 403, admin 200
    const editorDel = await adminWebmentionDelete({
      params: { id: mentionId },
      data: { user: { username: "ed", role: "editor" } },
      env: runtimeEnv,
    });
    expect(editorDel.status).toBe(403);

    const adminDel = await adminWebmentionDelete({
      params: { id: mentionId },
      data: { user: { username: "admin", role: "admin" } },
      env: runtimeEnv,
    });
    expect(adminDel.status).toBe(200);
  });
});
