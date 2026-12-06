// v1.0.1 — Verifies that node configuration errors preserve their machine
// `error` code, include actionable English `message` + `hint` guidance, and
// never leak environment secret values.

import { describe, expect, it } from "vitest";
import { CONFIG_ERROR_GUIDANCE, configErrorPayload } from "../../functions/_shared/config-errors.js";
import { onRequestPost as createWebhook, onRequestGet as listWebhooks } from "../../functions/admin/api/webhooks.js";
import { onRequestGet as getBackupCodes, onRequestPost as createBackupCodes } from "../../functions/admin/api/2fa/backup-codes.js";
import { onRequestGet as listApiKeys } from "../../functions/admin/api/api-keys.js";

const adminContext = (env = {}, method = "GET") => ({
  request: new Request("https://site.example/admin/api/test", {
    method,
    headers: { "content-type": "application/json" },
    body: method === "POST" ? JSON.stringify({ url: "https://hooks.example/ev", events: ["publish"] }) : undefined,
  }),
  env,
  data: { user: { username: "admin", role: "admin" } },
});

describe("Portaless config error guidance: actionable hints without secret leakage", () => {
  it("configErrorPayload preserves the machine error code and explains where to set the variable", () => {
    for (const [code, expected] of Object.entries(CONFIG_ERROR_GUIDANCE)) {
      const payload = configErrorPayload(code);
      expect(payload.error).toBe(code);
      expect(payload.message).toBe(expected.message);
      expect(payload.hint).toBe(expected.hint);
      expect(payload.hint).toMatch(/\.env|Cloudflare Pages/i);
    }
  });

  it("POST /admin/api/webhooks without PORTALESS_WEBHOOK_SECRET_KEY names the variable, where to set it, and how to generate it without leaking short values", async () => {
    const shortInput = ["short", "test", "value"].join("-");
    const res = await createWebhook(adminContext({ PORTALESS_WEBHOOK_SECRET_KEY: shortInput }, "POST"));
    expect(res.status).toBe(501);
    const body = await res.json();
    expect(body.error).toBe("webhook_secret_key_not_configured");
    expect(body.message).toBeTruthy();
    expect(body.hint).toContain("PORTALESS_WEBHOOK_SECRET_KEY");
    expect(body.hint).toContain(".env");
    expect(body.hint).toContain("Cloudflare Pages");
    expect(body.hint).toContain("randomBytes(32)");
    expect(JSON.stringify(body)).not.toContain(shortInput);
  });

  it("GET /admin/api/webhooks, /admin/api/2fa/backup-codes, and /admin/api/api-keys without DB return 501 not_configured with an actionable hint", async () => {
    for (const handler of [listWebhooks, getBackupCodes, createBackupCodes, listApiKeys]) {
      const res = await handler(adminContext({}, "GET"));
      expect(res.status).toBe(501);
      const body = await res.json();
      expect(body.error).toBe("not_configured");
      expect(body.message).toBeTruthy();
      expect(body.hint).toContain("PORTALESS_SQLITE_PATH");
      expect(body.hint).toContain(".env");
      expect(body.hint).toContain("Cloudflare Pages");
    }
  });
});
