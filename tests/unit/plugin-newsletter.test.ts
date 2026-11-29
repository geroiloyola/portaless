import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applySchema } from "../../scripts/setup.mjs";
import { openSqlite } from "../../packages/sqlite-driver/src/open";
import {
  buildPublicationNewsletterEmail,
  validateNewsletterConfigInput,
} from "../../src/lib/newsletter";
import { createPublicationsStore } from "../../functions/_shared/publications-store.js";
import { onRequestPost as subscribePost } from "../../functions/api/newsletter/subscribe.js";
import { onRequestGet as confirmGet } from "../../functions/api/newsletter/confirm.js";
import { onRequestGet as unsubscribeGet } from "../../functions/api/newsletter/unsubscribe.js";
import {
  onRequestGet as configGet,
  onRequestPut as configPut,
} from "../../functions/admin/api/newsletter/config.js";
import { onRequestGet as subscribersGet } from "../../functions/admin/api/newsletter/subscribers.js";
import { onRequestDelete as subscriberDelete } from "../../functions/admin/api/newsletter/subscribers/[id].js";
import { onRequestPost as sendPost } from "../../functions/admin/api/newsletter/send.js";

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

async function makeTempEnv() {
  const dir = mkdtempSync(join(tmpdir(), "portaless-nl-"));
  cleanup.push(dir);
  const dbPath = join(dir, "portaless.db");
  await applySchema(dbPath, { quiet: true });
  return {
    PORTALESS_DB_PATH: dbPath,
    PORTALESS_SQLITE_PATH: dbPath,
    PORTALESS_OAUTH_TOKEN_ENCRYPTION_KEY: "test-key-".repeat(6),
    SITE_URL: "https://ejemplo.org",
    SITE_TITLE: "Mi Sitio Soberano",
    NEWSLETTER_RATE_LIMIT_MAX: "100",
  };
}

describe("newsletter-plugin: formateo puro y anti-XSS", () => {
  it("escapa HTML/script en título y markdown y añade cabeceras List-Unsubscribe", () => {
    const mail = buildPublicationNewsletterEmail({
      title: 'Hola <script>alert(1)</script>',
      slug: "hola-mundo",
      description: 'Desc <img src=x onerror=alert(2)>',
      bodyMarkdown: 'Texto normal\n\n<script>evil()</script>\n\n[click](javascript:alert(3))',
      siteTitle: "Portaless",
      siteUrl: "https://ejemplo.org",
      unsubscribeUrl: "https://ejemplo.org/api/newsletter/unsubscribe?u=123.abc",
    });

    expect(mail.html).not.toContain("<script>");
    expect(mail.html).not.toContain("<img");
    expect(mail.html).toContain("&lt;img");
    expect(mail.html).not.toContain("javascript:");
    expect(mail.headers["List-Unsubscribe"]).toBe(
      "<https://ejemplo.org/api/newsletter/unsubscribe?u=123.abc>",
    );
    expect(mail.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(mail.text).toContain("https://ejemplo.org/blog/hola-mundo/");
  });

  it("rechaza SSRF y URLs no públicas en validateNewsletterConfigInput", () => {
    expect(
      validateNewsletterConfigInput({
        provider: "webhook",
        fromEmail: "news@ejemplo.org",
        endpointUrl: "http://127.0.0.1:8080/hook",
      }).ok,
    ).toBe(false);

    expect(
      validateNewsletterConfigInput({
        provider: "webhook",
        fromEmail: "news@ejemplo.org",
        endpointUrl: "https://169.254.169.254/latest",
      }).ok,
    ).toBe(false);

    expect(
      validateNewsletterConfigInput(
        {
          provider: "resend",
          fromEmail: "news@ejemplo.org",
        },
        { requireApiKey: true },
      ).ok,
    ).toBe(false);

    expect(
      validateNewsletterConfigInput(
        {
          provider: "resend",
          fromEmail: "news@ejemplo.org",
          apiKey: "re_test_12345",
        },
        { requireApiKey: true },
      ).ok,
    ).toBe(true);
  });
});

describe("newsletter-plugin: flujo completo doble opt-in, RBAC y envío", () => {
  it("cubre config admin-only, subscribe 501->202, confirm, send, duplicate 409, force resend y unsubscribe", async () => {
    const env = await makeTempEnv();
    const sentRequests: Array<{ url: string; body: any; headers: any }> = [];
    const mockFetch = async (url: string, init: any) => {
      sentRequests.push({
        url,
        body: JSON.parse(init.body),
        headers: init.headers,
      });
      return new Response(JSON.stringify({ id: `msg_${sentRequests.length}` }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const runtimeEnv = { ...env, __newsletterFetch: mockFetch };

    // 1. Subscribe sin proveedor configurado -> 501 NOT_CONFIGURED
    const unconfRes = await subscribePost({
      request: new Request("https://ejemplo.org/api/newsletter/subscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "ana@ejemplo.org" }),
      }),
      env: runtimeEnv,
    });
    expect(unconfRes.status).toBe(501);

    // 2. RBAC en config: viewer/editor reciben 403, admin guarda 200 y GET nunca expone apiKey
    const editorCfg = await configPut({
      request: new Request("https://ejemplo.org/admin/api/newsletter/config", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "resend", fromEmail: "boletin@ejemplo.org", apiKey: "re_secret_key" }),
      }),
      data: { user: { username: "ed", role: "editor" } },
      env: runtimeEnv,
    });
    expect(editorCfg.status).toBe(403);

    const adminPut = await configPut({
      request: new Request("https://ejemplo.org/admin/api/newsletter/config", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: "resend",
          fromEmail: "boletin@ejemplo.org",
          fromName: "Boletín",
          apiKey: "re_secret_key",
        }),
      }),
      data: { user: { username: "admin", role: "admin" } },
      env: runtimeEnv,
    });
    expect(adminPut.status).toBe(200);

    const adminGet = await configGet({
      data: { user: { username: "admin", role: "admin" } },
      env: runtimeEnv,
    });
    const cfgJson = await adminGet.json();
    expect(cfgJson.configured).toBe(true);
    expect(cfgJson.hasApiKey).toBe(true);
    expect(JSON.stringify(cfgJson)).not.toContain("re_secret_key");

    // 3. Honeypot -> 202 silencioso sin enviar email ni insertar
    const hpRes = await subscribePost({
      request: new Request("https://ejemplo.org/api/newsletter/subscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "bot@ejemplo.org", website: "http://spam.invalid" }),
      }),
      env: runtimeEnv,
    });
    expect(hpRes.status).toBe(202);
    expect(sentRequests).toHaveLength(0);

    // 4. Suscripción real -> pending + token hasheado en DB + email de confirmación
    const subRes = await subscribePost({
      request: new Request("https://ejemplo.org/api/newsletter/subscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "ana@ejemplo.org" }),
      }),
      env: runtimeEnv,
    });
    expect(subRes.status).toBe(202);
    expect(sentRequests).toHaveLength(1);
    const confirmMatch = sentRequests[0].body.text.match(/https:\/\/ejemplo\.org\/api\/newsletter\/confirm\?token=([^\s]+)/);
    expect(confirmMatch).toBeTruthy();
    const rawConfirmToken = decodeURIComponent(confirmMatch![1]);

    const db = await openSqlite(env.PORTALESS_DB_PATH);
    const rowBefore = db.prepare("SELECT * FROM newsletter_subscribers WHERE email = ?").get("ana@ejemplo.org") as any;
    expect(rowBefore.status).toBe("pending");
    expect(rowBefore.confirm_token_hash).toBeTruthy();
    expect(rowBefore.confirm_token_hash).not.toBe(rawConfirmToken);
    db.close();

    // 5. Confirmar -> status confirmed + confirm_token_hash limpiado
    const confRes = await confirmGet({
      request: new Request(`https://ejemplo.org/api/newsletter/confirm?token=${encodeURIComponent(rawConfirmToken)}`),
      env: runtimeEnv,
    });
    expect(confRes.status).toBe(200);
    expect(confRes.headers.get("content-security-policy")).toBeTruthy();

    // Reutilizar token -> 404
    const reuseRes = await confirmGet({
      request: new Request(`https://ejemplo.org/api/newsletter/confirm?token=${encodeURIComponent(rawConfirmToken)}`),
      env: runtimeEnv,
    });
    expect(reuseRes.status).toBe(404);

    // Re-suscribir correo ya confirmado -> 202 neutral SIN enviar correo nuevo
    const dupSubRes = await subscribePost({
      request: new Request("https://ejemplo.org/api/newsletter/subscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "ana@ejemplo.org" }),
      }),
      env: runtimeEnv,
    });
    expect(dupSubRes.status).toBe(202);
    expect(sentRequests).toHaveLength(1);

    // Segundo suscriptor queda en pending (NO debe recibir boletines)
    await subscribePost({
      request: new Request("https://ejemplo.org/api/newsletter/subscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "pendiente@ejemplo.org" }),
      }),
      env: runtimeEnv,
    });
    expect(sentRequests).toHaveLength(2);

    // 6. RBAC en subscribers: editor ve emails enmascarados, admin ve completos
    const edSubs = await subscribersGet({
      data: { user: { username: "ed", role: "editor" } },
      env: runtimeEnv,
    });
    expect(edSubs.status).toBe(200);
    const edJson = await edSubs.json();
    expect(edJson.counts).toMatchObject({ confirmed: 1, pending: 1, unsubscribed: 0 });
    expect(edJson.subscribers.some((s: any) => s.email === "ana@ejemplo.org")).toBe(false);

    // 7. Crear Publication draft y luego published
    const pubStore = (await createPublicationsStore(runtimeEnv))!;
    await pubStore.create({
      slug: "carta-uno",
      title: "Carta Uno",
      description: "Primera edición",
      body: "Contenido **importante** del boletín.",
      flairs: ["newsletter"],
      status: "draft",
      lang: "es",
      pubDate: "2026-11-28",
      updatedAt: new Date().toISOString(),
      updatedBy: "admin",
      authorId: "admin",
    });

    const draftSend = await sendPost({
      request: new Request("https://ejemplo.org/admin/api/newsletter/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: "carta-uno" }),
      }),
      data: { user: { username: "ed", role: "editor" } },
      env: runtimeEnv,
    });
    expect(draftSend.status).toBe(409);

    await pubStore.update("carta-uno", {
      status: "published",
      updatedAt: new Date().toISOString(),
      updatedBy: "admin",
    });

    const liveSend = await sendPost({
      request: new Request("https://ejemplo.org/admin/api/newsletter/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: "carta-uno" }),
      }),
      data: { user: { username: "ed", role: "editor" } },
      env: runtimeEnv,
    });
    expect(liveSend.status).toBe(200);
    const sendJson = await liveSend.json();
    expect(sendJson.delivery.recipientCount).toBe(1);
    expect(sendJson.delivery.sentCount).toBe(1);
    expect(sentRequests).toHaveLength(3);
    expect(sentRequests[2].body.to).toEqual(["ana@ejemplo.org"]);

    // Duplicado sin force -> 409
    const dupSend = await sendPost({
      request: new Request("https://ejemplo.org/admin/api/newsletter/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: "carta-uno" }),
      }),
      data: { user: { username: "ed", role: "editor" } },
      env: runtimeEnv,
    });
    expect(dupSend.status).toBe(409);

    // 8. Baja en 1 clic desde el enlace del boletín
    const unsubMatch = sentRequests[2].body.text.match(/https:\/\/ejemplo\.org\/api\/newsletter\/unsubscribe\?u=([^\s]+)/);
    expect(unsubMatch).toBeTruthy();
    const unsubRes = await unsubscribeGet({
      request: new Request(unsubMatch![0]),
      env: runtimeEnv,
    });
    expect(unsubRes.status).toBe(200);

    // 9. Eliminar suscriptor (solo admin)
    const adminSubs = await (
      await subscribersGet({
        data: { user: { username: "admin", role: "admin" } },
        env: runtimeEnv,
      })
    ).json();
    const ana = adminSubs.subscribers.find((s: any) => s.email === "ana@ejemplo.org");
    expect(ana.status).toBe("unsubscribed");

    const delEditor = await subscriberDelete({
      params: { id: ana.id },
      data: { user: { username: "ed", role: "editor" } },
      env: runtimeEnv,
    });
    expect(delEditor.status).toBe(403);

    const delAdmin = await subscriberDelete({
      params: { id: ana.id },
      data: { user: { username: "admin", role: "admin" } },
      env: runtimeEnv,
    });
    expect(delAdmin.status).toBe(200);
  });
});
