// M-13 Node Mode Hardening regression tests:
// 1. MCP HTTP server: Bearer auth BEFORE loopback rate-limiting (anti pre-auth DoS)
// 2. Plugin sandbox (node-isolated-vm + safe-sandbox-fetch): abort pendingFetchCalls
//    when script.run ends AND enforce strict 64 KiB cumulative quota on __portalessLog
// 3. DNS-pinned anti-SSRF (createNodeSsrfFetch) wired in slh-witness, applins-fetch,
//    webhooks, and ap/inbox
// 4. ActivityPub inbox: no post-strip HTML entity unescaping (prevents re-introducing <script>)

import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMcpHttpServer } from "../../packages/mcp-server/src/http";
import {
  createMcpAgentTokenStore,
  __resetMcpAgentTokenStoreFactoryForTests,
} from "../../packages/mcp-server/src/permissions/agent-token-store";
import { InMemoryPermissionStore } from "../../packages/permissions/src/permission-store";
import { InMemoryUsageLedgerStore } from "@verared/trust-layer/ledger";
import { InMemoryAuditLogStore } from "../../packages/mcp-server/src/audit/in-memory-audit-log-store";
import {
  MAX_SANDBOX_LOG_BYTES,
  NodeIsolatedVmAdapter,
  createBoundedSandboxLogger,
} from "../../packages/plugin-sandbox/src/adapters/node-isolated-vm";
import { safeSandboxFetch } from "../../packages/plugin-sandbox/src/adapters/safe-sandbox-fetch";
import { submitSealToWitness } from "../../functions/_shared/slh-witness.js";
import { fetchSafeApplinsJson, ApplinsFetchError } from "../../functions/_shared/applins-fetch.js";
import {
  createWebhooksStore,
  dispatchWebhookEvent,
  sealWebhookSecret,
} from "../../functions/_shared/webhooks.js";
import {
  readAndVerifyActivity,
  sanitizeIncomingNote,
  sanitizeIncomingText,
} from "../../functions/ap/inbox.js";

const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 1. MCP HTTP pre-auth DoS protection
// ---------------------------------------------------------------------------

describe("M-13: MCP HTTP Bearer auth before loopback rate-limiting", () => {
  it("unauthenticated floods on loopback return 401 and never consume authenticated agents' rate-limit quota", async () => {
    __resetMcpAgentTokenStoreFactoryForTests();
    const env = {};
    const tokenStore = await createMcpAgentTokenStore(env);
    const tokenA = (await tokenStore.issue({ agentKeyId: "ed25519:m13-a", displayName: "Agent A" })).token;
    const tokenB = (await tokenStore.issue({ agentKeyId: "ed25519:m13-b", displayName: "Agent B" })).token;

    const server = await startMcpHttpServer({
      env,
      requestsPerMinute: 2,
      pageStore: { save: async (l: unknown) => l, load: async () => null } as never,
      permissionStore: new InMemoryPermissionStore(),
      pluginRegistry: { list: async () => [] } as never,
      auditLog: new InMemoryAuditLogStore(),
      usageLedger: new InMemoryUsageLedgerStore(),
    });

    const initBody = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    });

    try {
      // Flood 8 unauthenticated/bad-token requests (> requestsPerMinute=2) from loopback
      for (let i = 0; i < 8; i += 1) {
        const res = await fetch(server.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...(i % 2 === 0 ? {} : { authorization: "Bearer pless_mcp_bogus" }),
          },
          body: initBody,
        });
        expect(res.status).toBe(401);
      }

      // Legitimate authenticated agent A must still have its full quota (2 requests = 200)
      for (let i = 0; i < 2; i += 1) {
        const okRes = await fetch(server.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${tokenA}`,
          },
          body: initBody,
        });
        expect(okRes.status).toBe(200);
      }

      // Agent A's 3rd request hits 429
      const limitedRes = await fetch(server.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${tokenA}`,
        },
        body: initBody,
      });
      expect(limitedRes.status).toBe(429);

      // Agent B on the same loopback IP still has its own independent quota
      const agentBRes = await fetch(server.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${tokenB}`,
        },
        body: initBody,
      });
      expect(agentBRes.status).toBe(200);
    } finally {
      await server.close();
      __resetMcpAgentTokenStoreFactoryForTests();
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Plugin sandbox: abort pendingFetchCalls + 64 KB __portalessLog quota
// ---------------------------------------------------------------------------

describe("M-13: Plugin sandbox fetch abort and 64 KiB log quota", () => {
  it("createBoundedSandboxLogger caps cumulative UTF-8 output strictly at 64 KiB", () => {
    expect(MAX_SANDBOX_LOG_BYTES).toBe(64 * 1024);
    const lines: string[] = [];
    const logger = createBoundedSandboxLogger("noisy-plugin", MAX_SANDBOX_LOG_BYTES, (line) => {
      lines.push(line);
    });

    const chunk = "A".repeat(1024);
    for (let i = 0; i < 200; i += 1) {
      logger.log(chunk);
    }

    const totalBytes = lines.reduce((acc, line) => acc + Buffer.byteLength(line, "utf8"), 0);
    expect(logger.isTruncated()).toBe(true);
    expect(logger.getBytesUsed()).toBe(totalBytes);
    expect(totalBytes).toBeLessThanOrEqual(MAX_SANDBOX_LOG_BYTES);
    expect(totalBytes).toBeGreaterThan(0);
  });

  it("safeSandboxFetch aborts immediately when external policy.signal aborts", async () => {
    const controller = new AbortController();
    let observedSignal: AbortSignal | undefined;

    const slowFetch = (async (_url: unknown, init?: RequestInit) => {
      observedSignal = init?.signal ?? undefined;
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    }) as unknown as typeof fetch;

    const promise = safeSandboxFetch("https://api.allowed.test/stream", undefined, {
      allowedHosts: ["api.allowed.test"],
      timeoutMs: 10_000,
      fetchImpl: slowFetch,
      signal: controller.signal,
    });

    setTimeout(() => controller.abort(new Error("execution_done")), 20);
    await expect(promise).rejects.toThrow();
    expect(observedSignal?.aborted).toBe(true);
  });

  it("NodeIsolatedVmAdapter aborts dangling pendingFetchCalls on script exit and enforces 64 KiB log cap", async () => {
    const logged: string[] = [];
    let fetchAborted = false;
    let fetchStarted = false;

    const hangingFetch = (async (_url: unknown, init?: RequestInit) => {
      fetchStarted = true;
      return await new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) {
          fetchAborted = true;
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        init?.signal?.addEventListener("abort", () => {
          fetchAborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    }) as unknown as typeof fetch;

    const adapter = new NodeIsolatedVmAdapter({
      installedVersion: "7.0.1",
      timeoutMs: 2000,
      fetchTimeoutMs: 15_000,
      fetchImpl: hangingFetch,
      maxLogBytes: MAX_SANDBOX_LOG_BYTES,
      logSink: (line) => logged.push(line),
    });

    const manifest = {
      name: "m13-test-plugin",
      version: "1.0.0",
      requestedCapabilities: [
        { id: "network:fetch" as const, reason: "test", allowedHosts: ["api.allowed.test"] },
      ],
    };

    const start = Date.now();
    const res = await adapter.execute({
      manifest: manifest as never,
      granted: new Set(["network:fetch"]),
      payload: null,
      code: `
        const chunk = "Z".repeat(1024);
        for (let i = 0; i < 120; i++) console.log(chunk);
        // Fire-and-forget dangling fetch that would otherwise hang for 15s
        void fetchAllowed("https://api.allowed.test/slow");
        return { done: true };
      `,
    });
    const elapsedMs = Date.now() - start;

    expect(res.success).toBe(true);
    expect(res.output).toEqual({ done: true });
    expect(fetchStarted).toBe(true);
    expect(fetchAborted).toBe(true);
    expect(elapsedMs).toBeLessThan(3000);

    const totalLoggedBytes = logged.reduce((acc, line) => acc + Buffer.byteLength(line, "utf8"), 0);
    expect(totalLoggedBytes).toBeLessThanOrEqual(MAX_SANDBOX_LOG_BYTES);
    expect(totalLoggedBytes).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// 3. DNS-pinned anti-SSRF across slh-witness, applins-fetch, webhooks, ap/inbox
// ---------------------------------------------------------------------------

describe("M-13: createNodeSsrfFetch DNS rebinding protection across 4 Node surfaces", () => {
  it("slh-witness blocks public hostname resolving to 127.0.0.1 via DNS pinning", async () => {
    const globalFetchSpy = vi.fn(async () => new Response("should not happen", { status: 200 }));
    vi.stubGlobal("fetch", globalFetchSpy);

    const res = await submitSealToWitness({
      seal: {
        sealVersion: "apw-slh-seal/v1",
        subjectDid: "did:apw:node.example",
        contentHash: "a".repeat(64),
        gusTimestamp: "gt-2026-12-05T00:00:00Z-TCJ+0",
      },
      witnesses: [
        {
          id: "rebind-witness",
          logOrigin: "https://witness.rebind.example",
          ed25519: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        },
      ],
      env: {
        __PORTALESS_RUNTIME: "node",
        __PORTALESS_DNS_LOOKUP: async () => ["127.0.0.1"],
      },
      persist: false,
    });

    expect(res.accepted).toHaveLength(0);
    expect(res.rejected).toEqual([{ witnessId: "rebind-witness", reason: "ssrf_blocked" }]);
    expect(globalFetchSpy).not.toHaveBeenCalled();
  });

  it("applins-fetch blocks public hostname resolving to cloud metadata IP 169.254.169.254", async () => {
    const globalFetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", globalFetchSpy);

    await expect(
      fetchSafeApplinsJson("https://catalog.rebind.example/index.json", {
        env: {
          __PORTALESS_RUNTIME: "node",
          __PORTALESS_DNS_LOOKUP: async () => ["169.254.169.254"],
        },
      })
    ).rejects.toMatchObject({ name: "ApplinsFetchError", code: "ssrf_blocked" });
    expect(globalFetchSpy).not.toHaveBeenCalled();
  });

  it("webhooks blocks public webhook URL resolving to RFC1918 10.0.0.5 without retrying", async () => {
    const dir = mkdtempSync(join(tmpdir(), "portaless-m13-wh-"));
    tempDirs.push(dir);
    const sealKey = randomBytes(32).toString("hex");
    const env = {
      PORTALESS_SQLITE_PATH: join(dir, "portaless.db"),
      PORTALESS_WEBHOOK_SECRET_KEY: sealKey,
      PORTALESS_WEBHOOK_RETRY_DELAY_MS: "1",
      __PORTALESS_RUNTIME: "node",
      __PORTALESS_DNS_LOOKUP: async () => ["10.0.0.5"],
    };

    const store = await createWebhooksStore(env);
    const sealed = await sealWebhookSecret(env, randomBytes(16).toString("hex"));
    await store.create({
      id: "wh_rebind_1",
      url: "https://hooks.rebind.example/notify",
      secretEnc: sealed.secretEnc,
      secretIv: sealed.secretIv,
      events: ["publish"],
      enabled: true,
      createdBy: "tester",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const globalFetchSpy = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", globalFetchSpy);

    const res = await dispatchWebhookEvent(env, {
      event: "publish",
      payload: { slug: "hello" },
      store,
    });

    expect(res.ok).toBe(false);
    expect(res.deliveries).toHaveLength(1);
    expect(res.deliveries[0]).toMatchObject({
      webhookId: "wh_rebind_1",
      ok: false,
      attempts: 1,
      errorCode: "ssrf_blocked",
    });
    expect(globalFetchSpy).not.toHaveBeenCalled();
  });

  it("ap/inbox blocks ActivityPub actor keyId resolution when host DNS-rebinds to ::1", async () => {
    const globalFetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", globalFetchSpy);

    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const body = JSON.stringify({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://rebind-actor.example/activities/1",
      type: "Create",
      actor: "https://rebind-actor.example/users/alice",
      object: {
        id: "https://rebind-actor.example/notes/1",
        type: "Note",
        attributedTo: "https://rebind-actor.example/users/alice",
        content: "Hello",
      },
    });
    const digest = `SHA-256=${createHash("sha256").update(body).digest("base64")}`;
    const date = new Date().toUTCString();
    const signingString = [
      "(request-target): post /ap/inbox",
      "host: local.example",
      `date: ${date}`,
      `digest: ${digest}`,
    ].join("\n");
    const sig = cryptoSign("sha256", Buffer.from(signingString), privateKey).toString("base64");
    const signatureHeader = `keyId="https://rebind-actor.example/users/alice#main-key",algorithm="rsa-sha256",headers="(request-target) host date digest",signature="${sig}"`;

    const req = new Request("https://local.example/ap/inbox", {
      method: "POST",
      headers: {
        host: "local.example",
        date,
        digest,
        signature: signatureHeader,
        "content-type": "application/activity+json",
      },
      body,
    });

    const verified = await readAndVerifyActivity({
      request: req,
      env: {
        PORTALESS_PUBLIC_URL: "https://local.example",
        __PORTALESS_RUNTIME: "node",
        __PORTALESS_DNS_LOOKUP: async () => ["::1"],
      },
    });

    expect(verified.ok).toBe(false);
    expect(globalFetchSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 4. ActivityPub inbox HTML sanitization (no post-strip entity unescaping)
// ---------------------------------------------------------------------------

describe("M-13: ap/inbox HTML sanitization never unescapes entities after tag strip", () => {
  it("strips raw HTML tags and refuses to unescape &lt;script&gt; back into executable markup", () => {
    const rawTagPayload = "<p>Hello</p><script>alert(1)</script><b>world</b>";
    const cleanedRaw = sanitizeIncomingText(rawTagPayload);
    expect(cleanedRaw).not.toContain("<script>");
    expect(cleanedRaw).not.toContain("<p>");

    const encodedScript = "&lt;script&gt;alert(1)&lt;/script&gt;";
    const cleanedEncoded = sanitizeIncomingText(encodedScript);
    expect(cleanedEncoded).not.toContain("<script>");
    expect(cleanedEncoded).not.toContain("</script>");
    expect(cleanedEncoded).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");

    const nestedBypass = "<p>&lt;img src=x onerror=alert(1)&gt; &amp; &quot;hi&quot;</p>";
    const note = sanitizeIncomingNote({
      id: "https://remote.example/notes/99",
      type: "Note",
      attributedTo: "https://remote.example/users/alice",
      content: nestedBypass,
    });
    expect(note.content).not.toContain("<img");
    expect(note.content).not.toContain("<p>");
    expect(note.content).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});
