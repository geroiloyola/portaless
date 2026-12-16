import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  withSecurityHeaders,
  SECURITY_HEADERS,
  ADMIN_SECURITY_HEADERS,
  isAdminPath,
  securityHeadersFor,
} from "../../functions/_shared/security-headers.js";
import { onRequest } from "../../functions/_middleware.js";
import { createSelfHostServer } from "../../server/node-runtime.mjs";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length) cleanup.pop()!(); });

describe("A-07 security headers", () => {
  it("adds the policy without overwriting endpoint headers or Set-Cookie", async () => {
    const response = withSecurityHeaders(new Response("ok", {
      headers: { "x-custom": "keep", "set-cookie": "portaless_session=abc; Path=/", "content-type": "text/plain" },
    }));
    expect(response.headers.get("x-custom")).toBe("keep");
    expect(response.headers.get("set-cookie")).toContain("portaless_session=abc");
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(response.headers.get("content-security-policy")).toBe(SECURITY_HEADERS["content-security-policy"]);
    expect(response.headers.get("strict-transport-security")).toContain("max-age=31536000");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  });

  it("wraps the global middleware response (Cloudflare path)", async () => {
    const response = await onRequest({
      request: new Request("https://site.example/"),
      env: {},
      data: {},
      next: async () => new Response("next", { status: 200 }),
    } as any);
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("the Node runtime applies headers to static responses", async () => {
    const root = mkdtempSync(join(tmpdir(), "portaless-headers-"));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const dist = join(root, "dist");
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, "index.html"), "<h1>ok</h1>");
    const server = await createSelfHostServer({
      rootDir: root,
      functionsDir: join(root, "functions"),
      staticDir: dist,
      env: {},
    });
    await new Promise<void>((ok, fail) => {
      server.once("error", fail);
      server.listen(0, "127.0.0.1", () => ok());
    });
    cleanup.push(() => server.close());
    const address = server.address();
    const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    const response = await fetch(`${base}/`);
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  });

  it("Cloudflare _headers carries the exact same CSP policy with no unsafe-inline or unsafe-eval in script-src", () => {
    const headers = readFileSync(join(process.cwd(), "public", "_headers"), "utf8");
    const cspMatch = headers.match(/^\s*Content-Security-Policy:\s*(.+)$/m);
    expect(cspMatch).toBeTruthy();
    const staticCsp = cspMatch![1].trim();
    const runtimeCsp = SECURITY_HEADERS["content-security-policy"];
    expect(staticCsp).toBe(runtimeCsp);

    const scriptSrcMatch = runtimeCsp.match(/script-src\s+([^;]+)/);
    expect(scriptSrcMatch).toBeTruthy();
    const scriptSrc = scriptSrcMatch![1];
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
    expect(scriptSrc).toContain("'self'");

    const nodeRuntimeSrc = readFileSync(join(process.cwd(), "server", "node-runtime.mjs"), "utf8");
    expect(nodeRuntimeSrc).toContain("withSecurityHeaders");
    expect(nodeRuntimeSrc).not.toContain("'unsafe-inline'");
    expect(nodeRuntimeSrc).not.toContain("'unsafe-eval'");

    expect(headers).toContain("Strict-Transport-Security:");
    expect(headers).toContain("X-Frame-Options: DENY");
  });
});

describe("SEC-02: CSP estricto en rutas /admin/* (script-src 'self' sin https:)", () => {
  const scriptSrcOf = (csp: string | null) => csp?.match(/script-src\s+([^;]+)/)?.[1] ?? "";
  const connectSrcOf = (csp: string | null) => csp?.match(/connect-src\s+([^;]+)/)?.[1] ?? "";

  it("isAdminPath cubre /admin, /admin/*, subrutas y mayúsculas, sin confundir slugs", () => {
    for (const p of ["/admin", "/admin/", "/admin/editor", "/portaless/admin/", "/PORTALESS/ADMIN/editor", "/admin/api/plugins/run"]) {
      expect(isAdminPath(p), p).toBe(true);
    }
    for (const p of ["/", "/blog/guia-administracion/", "/api/votes", "/administracion", "/pages/admin-note"]) {
      expect(isAdminPath(p), p).toBe(false);
    }
  });

  it("withSecurityHeaders aplica la política estricta solo en /admin/*", () => {
    const adminRes = withSecurityHeaders(new Response("ok"), new Request("https://site.example/admin/editor"));
    const adminCsp = adminRes.headers.get("content-security-policy")!;
    expect(adminCsp).toBe(ADMIN_SECURITY_HEADERS["content-security-policy"]);
    const scriptSrc = scriptSrcOf(adminCsp);
    expect(scriptSrc).toBe("'self'");
    expect(scriptSrc).not.toContain("https:");
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
    expect(connectSrcOf(adminCsp)).toBe("'self' https://api.github.com");
    expect(adminCsp).toContain("frame-ancestors 'none'");
    expect(adminCsp).toContain("object-src 'none'");

    // Ruta pública: política por defecto con analítica (script-src 'self' https:)
    const publicRes = withSecurityHeaders(new Response("ok"), new Request("https://site.example/blog/post"));
    expect(publicRes.headers.get("content-security-policy")).toBe(SECURITY_HEADERS["content-security-policy"]);
    expect(scriptSrcOf(publicRes.headers.get("content-security-policy"))).toContain("https:");

    // Sin request (llamadas legacy de endpoints) cae a la política pública
    const noReq = withSecurityHeaders(new Response("ok"));
    expect(noReq.headers.get("content-security-policy")).toBe(SECURITY_HEADERS["content-security-policy"]);

    expect(securityHeadersFor("/admin/api/me")).toBe(ADMIN_SECURITY_HEADERS);
    expect(securityHeadersFor("/")).toBe(SECURITY_HEADERS);
  });

  it("en /admin/* el CSP estricto sobreescribe el CSP público que pudo dejar un handler interno", () => {
    // Los handlers de /admin/api/* llaman withSecurityHeaders(response) sin
    // request (dejan la política pública); el wrap del middleware con request
    // debe imponer la estricta igualmente.
    const inner = withSecurityHeaders(new Response("ok"));
    expect(scriptSrcOf(inner.headers.get("content-security-policy"))).toContain("https:");

    const wrapped = withSecurityHeaders(inner, new Request("https://site.example/admin/api/me"));
    const csp = wrapped.headers.get("content-security-policy")!;
    expect(csp).toBe(ADMIN_SECURITY_HEADERS["content-security-policy"]);
    expect(scriptSrcOf(csp)).toBe("'self'");
    expect(scriptSrcOf(csp)).not.toContain("https:");

    // En ruta pública el wrap no degrada el CSP público existente.
    const wrappedPublic = withSecurityHeaders(inner, new Request("https://site.example/blog/post"));
    expect(wrappedPublic.headers.get("content-security-policy")).toBe(SECURITY_HEADERS["content-security-policy"]);
  });

  it("el middleware global emite CSP estricto en /admin/* y público en rutas públicas", async () => {
    const adminRes = await onRequest({
      request: new Request("https://site.example/admin/api/plugins/run"),
      env: {},
      data: {},
      next: async () => new Response("next", { status: 200 }),
    } as any);
    const adminCsp = adminRes.headers.get("content-security-policy")!;
    expect(scriptSrcOf(adminCsp)).toBe("'self'");
    expect(connectSrcOf(adminCsp)).toContain("https://api.github.com");
    expect(adminCsp).toContain("frame-ancestors 'none'");

    const publicRes = await onRequest({
      request: new Request("https://site.example/api/votes"),
      env: {},
      data: {},
      next: async () => new Response("next", { status: 200 }),
    } as any);
    expect(publicRes.headers.get("content-security-policy")).toBe(SECURITY_HEADERS["content-security-policy"]);
  });

  it("AdminShell.astro emite el <meta> CSP estricto en el head del panel", () => {
    const shell = readFileSync(join(process.cwd(), "src", "components", "AdminShell.astro"), "utf8");
    const meta = shell.match(/<meta[^>]*http-equiv="Content-Security-Policy"[^>]*>/i);
    expect(meta, "AdminShell debe declarar el meta CSP").toBeTruthy();
    const content = meta![0].match(/content="([^"]+)"/i)?.[1] ?? "";
    expect(content).toContain("default-src 'self'");
    expect(scriptSrcOf(content)).toBe("'self'");
    expect(content).toContain("connect-src 'self' https://api.github.com");
    expect(content).toContain("style-src 'self' 'unsafe-inline'");
    expect(content).toContain("img-src 'self' data: blob: https:");
    expect(content).toContain("object-src 'none'");
    expect(content).toContain("base-uri 'self'");
    expect(content).toContain("form-action 'self'");
    // frame-ancestors no va en <meta> (los navegadores la ignoran con warning)
    expect(content).not.toContain("frame-ancestors");
    // El slot "head" lo marca el Fragment contenedor, y dentro va también el
    // <title>: BaseLayout usa <title> como fallback del slot, asi que sin el
    // slot el documento queda sin titulo (fallo axe document-title).
    expect(shell).toContain('slot="head"');
    const slotBlock = shell.match(/<Fragment slot="head">([\s\S]*?)<\/Fragment>/)?.[1] ?? "";
    expect(slotBlock).toContain("http-equiv=\"Content-Security-Policy\"");
    expect(slotBlock).toMatch(/<title>\{title\}<\/title>/);
  });

  it("el HTML compilado de /admin/ incluye el meta CSP estricto y el <title> (si existe dist/)", () => {
    const distAdmin = join(process.cwd(), "dist", "admin", "index.html");
    if (!existsSync(distAdmin)) return; // dist/ se genera con npm run build
    const html = readFileSync(distAdmin, "utf8");
    const meta = html.match(/<meta[^>]*http-equiv="Content-Security-Policy"[^>]*>/i);
    expect(meta, "dist/admin/index.html debe llevar el meta CSP").toBeTruthy();
    const content = meta![0].match(/content="([^"]+)"/i)?.[1] ?? "";
    expect(scriptSrcOf(content)).toBe("'self'");
    expect(content).toContain("https://api.github.com");
    // Regresión a11y: el slot "head" no debe reemplazar el <title> del documento.
    expect(html).toMatch(/<title>[^<]+<\/title>/i);
  });
});
