import { afterEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  syncPublicToApi,
  validateTargetApiUrl,
  verifyPublicBridgeWebhook,
} from "../../scripts/lib/public-sync-api-core.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CLI_SCRIPT = resolve(ROOT, "scripts/sync-public-api.mjs");
const WORKFLOW_PATH = resolve(ROOT, ".github/workflows/sync-public-projection.yml");
const FIXED_NOW = "2026-12-19T12:00:00Z";

function syntheticApiKey(suffix = "test1234567890") {
  return ["pk_", "live_", suffix].join("");
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFixtureFile(root: string, relPath: string, content: string): void {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function createSamplePrivRepo(root: string): void {
  writeFixtureFile(
    root,
    "src/content/posts/public-article.md",
    [
      "---",
      "title: Public Article",
      "description: Safe public summary",
      "lang: en",
      "pubDate: 2026-12-01",
      "flairs: [news]",
      "internalNotes: DO_NOT_DISPATCH",
      "reviewerEmail: internal@corp.local",
      "---",
      "",
      "Published markdown body.",
      "",
    ].join("\n")
  );
  writeFixtureFile(
    root,
    "src/content/posts/secret-draft.md",
    [
      "---",
      "title: Secret Draft",
      "pubDate: 2026-12-01",
      "draft: true",
      "---",
      "Should never leave Priv.",
    ].join("\n")
  );
  writeFixtureFile(
    root,
    "src/content/posts/private-note.md",
    [
      "---",
      "title: Private Note",
      "pubDate: 2026-12-01",
      "private: true",
      "---",
      "Private only.",
    ].join("\n")
  );
  writeFixtureFile(
    root,
    "src/content/posts/future-post.md",
    [
      "---",
      "title: Scheduled Future Post",
      "pubDate: 2026-12-25",
      "publishAt: 2026-12-25T00:00:00Z",
      "---",
      "Future content.",
    ].join("\n")
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Mode 2 API Bridge (syncPublicToApi)", () => {
  it("dispatches ONLY sanitized published documents and never leaks drafts, private, scheduled, or stripped keys", async () => {
    const src = makeTempDir("portaless-api-src-");
    createSamplePrivRepo(src);

    const requests: Array<{ url: string; method: string; headers: Record<string, string>; body: any }> = [];
    const apiKey = syntheticApiKey();

    const report = await syncPublicToApi({
      sourceDir: src,
      targetUrl: "https://public.example.org/",
      now: FIXED_NOW,
      env: { PORTALESS_PUBLIC_API_KEY: apiKey },
      fetchImpl: async (url, init) => {
        const method = init?.method ?? "GET";
        if (method === "GET" && String(url).includes("/api/v1/content")) {
          return new Response(JSON.stringify({ items: [], nextCursor: null, hasMore: false }), { status: 200 });
        }
        requests.push({
          url: String(url),
          method,
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return new Response(JSON.stringify({ slug: "public-article" }), { status: 201 });
      },
    });

    expect(report.ok).toBe(true);
    expect(report.counts.planned).toBe(1);
    expect(report.counts.created).toBe(1);
    expect(requests).toHaveLength(1);

    const req = requests[0];
    expect(req.url).toBe("https://public.example.org/api/v1/content");
    expect(req.method).toBe("POST");
    expect(req.headers.authorization).toBe(`Bearer ${apiKey}`);
    expect(req.body.slug).toBe("public-article");
    expect(req.body.title).toBe("Public Article");
    expect(req.body.status).toBe("published");
    expect(req.body.lang).toBe("en");

    const serializedReq = JSON.stringify(requests);
    expect(serializedReq).not.toContain("DO_NOT_DISPATCH");
    expect(serializedReq).not.toContain("internal@corp.local");
    expect(serializedReq).not.toContain("Secret Draft");
    expect(serializedReq).not.toContain("Private Note");
    expect(serializedReq).not.toContain("Scheduled Future Post");
  });

  it("aborts pre-flight with 0 HTTP requests if Sanitizer Gate detects a secret in a published post", async () => {
    const src = makeTempDir("portaless-api-secret-");
    writeFixtureFile(
      src,
      "src/content/posts/leaked.md",
      `---\ntitle: Leak\npubDate: 2026-12-01\n---\n\n${["ghp_", "AbCdEf1234567890Secret"].join("")}\n`
    );

    let calls = 0;
    await expect(
      syncPublicToApi({
        sourceDir: src,
        targetUrl: "https://public.example.org",
        now: FIXED_NOW,
        env: { PORTALESS_PUBLIC_API_KEY: syntheticApiKey() },
        fetchImpl: async () => {
          calls += 1;
          return new Response("{}", { status: 201 });
        },
      })
    ).rejects.toThrow(/Leak scanner blocked/i);
    expect(calls).toBe(0);
  });

  it("--dry-run executes full gate and issues 0 HTTP requests", async () => {
    const src = makeTempDir("portaless-api-dry-");
    createSamplePrivRepo(src);

    let calls = 0;
    const report = await syncPublicToApi({
      sourceDir: src,
      targetUrl: "https://public.example.org",
      dryRun: true,
      now: FIXED_NOW,
      env: { PORTALESS_PUBLIC_API_KEY: syntheticApiKey() },
      fetchImpl: async () => {
        calls += 1;
        return new Response("{}", { status: 201 });
      },
    });

    expect(report.ok).toBe(true);
    expect(report.dryRun).toBe(true);
    expect(report.counts.planned).toBe(1);
    expect(calls).toBe(0);
  });

  it("enforces strict anti-SSRF on targetUrl while allowing loopback only with allowLocalHttp", () => {
    const rejected = [
      "http://public.example.org",
      "https://user:pass@public.example.org",
      "https://169.254.169.254",
      "https://10.0.0.1",
      "https://[::1]",
      "https://[64:ff9b::127.0.0.1]",
      "https://localhost",
      "https://internal.local",
    ];
    for (const url of rejected) {
      expect(() => validateTargetApiUrl(url), `Expected SSRF block: ${url}`).toThrow(
        /Invalid target URL/i
      );
    }

    expect(() => validateTargetApiUrl("http://127.0.0.1:3000")).toThrow(/insecure_scheme/i);
    expect(validateTargetApiUrl("http://127.0.0.1:3000/", { allowLocalHttp: true })).toBe(
      "http://127.0.0.1:3000"
    );
    expect(validateTargetApiUrl("https://public.example.org/")).toBe("https://public.example.org");
  });

  it("rejects missing or non-pk_live_ API key and never leaks API key in HTTP/network errors or CLI stderr", async () => {
    const src = makeTempDir("portaless-api-key-");
    createSamplePrivRepo(src);

    await expect(
      syncPublicToApi({
        sourceDir: src,
        targetUrl: "https://public.example.org",
        now: FIXED_NOW,
        env: {},
        fetchImpl: async () => new Response("{}", { status: 201 }),
      })
    ).rejects.toThrow(/Missing PORTALESS_PUBLIC_API_KEY/i);

    await expect(
      syncPublicToApi({
        sourceDir: src,
        targetUrl: "https://public.example.org",
        now: FIXED_NOW,
        env: { PORTALESS_PUBLIC_API_KEY: "bad_prefix_123456" },
        fetchImpl: async () => new Response("{}", { status: 201 }),
      })
    ).rejects.toThrow(/Invalid PORTALESS_PUBLIC_API_KEY/i);

    const apiKey = syntheticApiKey("secretvalue987654");

    // 401/403 must fail immediately without retry and without leaking key
    let authCalls = 0;
    let caught401: Error | null = null;
    try {
      await syncPublicToApi({
        sourceDir: src,
        targetUrl: "https://public.example.org",
        now: FIXED_NOW,
        retryDelayMs: 0,
        env: { PORTALESS_PUBLIC_API_KEY: apiKey },
        fetchImpl: async () => {
          authCalls += 1;
          return new Response("unauthorized", { status: 401 });
        },
      });
    } catch (err) {
      caught401 = err as Error;
    }
    expect(authCalls).toBe(1);
    expect(caught401).not.toBeNull();
    expect(caught401!.message).not.toContain(apiKey);

    // Network error that echoes the token must be redacted
    let caughtNet: Error | null = null;
    try {
      await syncPublicToApi({
        sourceDir: src,
        targetUrl: "https://public.example.org",
        now: FIXED_NOW,
        maxRetries: 0,
        env: { PORTALESS_PUBLIC_API_KEY: apiKey },
        fetchImpl: async () => {
          throw new Error(`connect failed using ${apiKey}`);
        },
      });
    } catch (err) {
      caughtNet = err as Error;
    }
    expect(caughtNet).not.toBeNull();
    expect(caughtNet!.message).not.toContain(apiKey);
    expect(caughtNet!.message).toContain("[REDACTED_API_KEY]");

    // CLI refuses passing secret via flag
    let cliFail = false;
    try {
      execFileSync(
        process.execPath,
        [CLI_SCRIPT, "--target-url", "https://public.example.org", "--api-key", apiKey],
        { encoding: "utf8", stdio: "pipe" }
      );
    } catch (err: any) {
      cliFail = true;
      expect(String(err.stderr)).not.toContain(apiKey);
    }
    expect(cliFail).toBe(true);
  });

  it("retries boundedly on 503 -> 200 and falls back POST 409 -> PUT", async () => {
    const src = makeTempDir("portaless-api-retry-");
    createSamplePrivRepo(src);
    const apiKey = syntheticApiKey();

    let callSeq = 0;
    const methods: string[] = [];
    const report = await syncPublicToApi({
      sourceDir: src,
      targetUrl: "https://public.example.org",
      now: FIXED_NOW,
      retryDelayMs: 0,
      env: { PORTALESS_PUBLIC_API_KEY: apiKey },
      fetchImpl: async (url, init) => {
        const method = init?.method ?? "GET";
        if (method === "GET" && String(url).includes("/api/v1/content")) {
          return new Response(JSON.stringify({ items: [], nextCursor: null, hasMore: false }), { status: 200 });
        }
        callSeq += 1;
        methods.push(method);
        if (callSeq === 1) return new Response("conflict", { status: 409 }); // POST -> 409
        if (callSeq === 2) return new Response("unavailable", { status: 503 }); // PUT attempt 1 -> 503
        return new Response(JSON.stringify({ slug: "public-article" }), { status: 200 }); // PUT retry -> 200
      },
    });

    expect(report.ok).toBe(true);
    expect(report.counts.updated).toBe(1);
    expect(methods).toEqual(["POST", "PUT", "PUT"]);
  });
});

describe("Public -> Priv return webhook verifier (verifyPublicBridgeWebhook)", () => {
  const secret = "whsec_bridge_return_test_secret_32bytes";
  const rawBody = JSON.stringify({ event: "webmention", slug: "public-article" });
  const nowMs = Date.parse("2026-12-19T12:00:00Z");
  const nowSec = Math.floor(nowMs / 1000);

  function signHeaders(ts: number, body: string, delivery = "deliv-001") {
    const sig = createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
    return {
      "x-portaless-signature-256": `sha256=${sig}`,
      "x-portaless-timestamp": String(ts),
      "x-portaless-delivery": delivery,
      "x-portaless-event": "webmention",
    };
  }

  it("accepts valid HMAC-SHA256 within 300s window and rejects replays", () => {
    const replayStore = new Set<string>();
    const headers = signHeaders(nowSec - 10, rawBody, "deliv-100");

    const ok = verifyPublicBridgeWebhook({
      secret,
      headers,
      rawBody,
      now: nowMs,
      replayStore,
    });
    expect(ok.ok).toBe(true);
    expect(ok.deliveryId).toBe("deliv-100");

    const replay = verifyPublicBridgeWebhook({
      secret,
      headers,
      rawBody,
      now: nowMs,
      replayStore,
    });
    expect(replay.ok).toBe(false);
    expect(replay.reason).toBe("REPLAY_DETECTED");
  });

  it("rejects tampered body, tampered signature, and expired/future timestamps (> 300s)", () => {
    const headers = signHeaders(nowSec, rawBody, "deliv-101");

    expect(
      verifyPublicBridgeWebhook({
        secret,
        headers,
        rawBody: '{"event":"tampered"}',
        now: nowMs,
      })
    ).toMatchObject({ ok: false, reason: "INVALID_SIGNATURE" });

    expect(
      verifyPublicBridgeWebhook({
        secret,
        headers: {
          ...headers,
          "x-portaless-signature-256": `sha256=${"0".repeat(64)}`,
        },
        rawBody,
        now: nowMs,
      })
    ).toMatchObject({ ok: false, reason: "INVALID_SIGNATURE" });

    // Expired (> 300s)
    expect(
      verifyPublicBridgeWebhook({
        secret,
        headers: signHeaders(nowSec - 301, rawBody, "deliv-102"),
        rawBody,
        now: nowMs,
      })
    ).toMatchObject({ ok: false, reason: "TIMESTAMP_OUT_OF_WINDOW" });

    // Future (> 300s)
    expect(
      verifyPublicBridgeWebhook({
        secret,
        headers: signHeaders(nowSec + 301, rawBody, "deliv-103"),
        rawBody,
        now: nowMs,
      })
    ).toMatchObject({ ok: false, reason: "TIMESTAMP_OUT_OF_WINDOW" });
  });
});

describe("Mode 1 workflow security invariants (.github/workflows/sync-public-projection.yml)", () => {
  it("enforces least-privilege permissions, zero script injection, export:public gate, and self-sync guard", () => {
    const yml = readFileSync(WORKFLOW_PATH, "utf8");

    // 1. Top-level least privilege contents: read
    expect(yml).toMatch(/^permissions:\s*\n\s+contents:\s*read/m);

    // 2. Invokes Sanitizer Gate directly via node (fail-closed if script missing, clean JSON stdout)
    expect(yml).toContain("if [ ! -f scripts/export-public-projection.mjs ]; then");
    expect(yml).toContain("node scripts/export-public-projection.mjs --source . --out /tmp/portaless-public-projection --clean --json");
    expect(yml).not.toMatch(/npm run\s+export:public/);

    // 3. Self-sync guard target_repo != GITHUB_REPOSITORY
    expect(yml).toContain("SOURCE_REPO: ${{ github.repository }}");
    expect(yml).toContain('${TARGET_REPO,,}" = "${SOURCE_REPO,,}"');

    // 4. Zero direct ${{ inputs.* }} interpolation inside run: blocks
    const lines = yml.split(/\r?\n/);
    let inRunBlock = false;
    let runIndent = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const runMatch = line.match(/^(\s*)run:\s*(.*)$/);
      if (runMatch) {
        const inlineCmd = runMatch[2].trim();
        if (inlineCmd && !inlineCmd.startsWith("|") && !inlineCmd.startsWith(">")) {
          expect(inlineCmd, `Line ${i + 1} interpolates inputs in run`).not.toContain("${{ inputs.");
          inRunBlock = false;
        } else {
          inRunBlock = true;
          runIndent = runMatch[1].length;
        }
        continue;
      }
      if (inRunBlock) {
        if (line.trim() === "") continue;
        const currentIndent = line.match(/^(\s*)/)?.[1].length ?? 0;
        if (currentIndent <= runIndent) {
          inRunBlock = false;
        } else {
          expect(line, `Line ${i + 1} interpolates inputs inside run block`).not.toContain(
            "${{ inputs."
          );
        }
      }
    }
  });
});

describe("v2.2.1 P2 hardening (review F-1/F-2/F-3/F-5)", () => {
  const secret = "whsec_bridge_v221_review_secret_32bytes";
  const rawBody = JSON.stringify({ event: "webmention", slug: "hardening" });
  const nowMs = Date.parse("2026-12-19T12:00:00Z");
  const nowSec = Math.floor(nowMs / 1000);

  function headersFor(ts: number, delivery: string, timestampHeader?: string) {
    const sig = createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex");
    return {
      "x-portaless-signature-256": `sha256=${sig}`,
      "x-portaless-timestamp": timestampHeader ?? String(ts),
      "x-portaless-delivery": delivery,
    };
  }

  function makeReplayStore() {
    const seen = new Set<string>();
    return {
      seen,
      has: (id: string) => seen.has(id),
      mark: (id: string) => seen.add(id),
    };
  }

  function extractWorkflowBlock(firstLineMatcher: (line: string) => boolean, endMarker: string): string {
    const lines = readFileSync(WORKFLOW_PATH, "utf8").split(/\r?\n/);
    const start = lines.findIndex(firstLineMatcher);
    expect(start, "block not found in workflow").toBeGreaterThan(-1);
    const block: string[] = [];
    for (let i = start; i < lines.length; i += 1) {
      block.push(lines[i].replace(/^ {10}/, ""));
      if (lines[i].trim() === endMarker) break;
    }
    return block.join("\n");
  }

  function runShell(script: string, cwd?: string): number {
    try {
      execFileSync("bash", ["-c", script], { cwd, stdio: "pipe" });
      return 0;
    } catch (err) {
      return typeof (err as { status?: number }).status === "number"
        ? ((err as { status?: number }).status as number)
        : 1;
    }
  }

  it("F-5: rejects X-Portaless-Timestamp with surrounding whitespace and never marks the replay store", () => {
    for (const rawTimestamp of [` ${nowSec} `, `\t${nowSec}`, `${nowSec} `, ` ${nowSec}`]) {
      const store = makeReplayStore();
      const result = verifyPublicBridgeWebhook({
        secret,
        headers: headersFor(nowSec, "deliv-whitespace", rawTimestamp),
        rawBody,
        now: nowMs,
        replayStore: store,
      });
      expect(result, `timestamp header ${JSON.stringify(rawTimestamp)}`).toMatchObject({
        ok: false,
        reason: "INVALID_TIMESTAMP",
      });
      expect(store.seen.size).toBe(0);
    }
  });

  it("F-5: rejects X-Portaless-Delivery over 128 chars, padded with whitespace, or containing control chars", () => {
    const invalidDeliveries = [
      "d".repeat(129),
      " deliv-201",
      "deliv-201 ",
      "deliv\n201",
      "deliv\u007f201",
      "deliv\u0000201",
    ];
    for (const delivery of invalidDeliveries) {
      const store = makeReplayStore();
      const result = verifyPublicBridgeWebhook({
        secret,
        headers: headersFor(nowSec, delivery),
        rawBody,
        now: nowMs,
        replayStore: store,
      });
      expect(result, `delivery ${JSON.stringify(delivery)}`).toMatchObject({
        ok: false,
        reason: "INVALID_DELIVERY_ID",
      });
      expect(store.seen.size).toBe(0);
    }

    // Boundary: exactly 128 chars is accepted and marked only after a valid signature.
    const store = makeReplayStore();
    const boundaryId = "d".repeat(128);
    const accepted = verifyPublicBridgeWebhook({
      secret,
      headers: headersFor(nowSec, boundaryId),
      rawBody,
      now: nowMs,
      replayStore: store,
    });
    expect(accepted).toMatchObject({ ok: true, deliveryId: boundaryId });
    expect(store.seen.has(boundaryId)).toBe(true);
  });

  it("F-1: target_repo guard rejects '..' segments and leading '-' (behavioral, extracted from the workflow)", () => {
    const yml = readFileSync(WORKFLOW_PATH, "utf8");
    const guard = extractWorkflowBlock((line) => line.includes('case "$TARGET_REPO" in'), "esac");

    for (const valid of ["alice/alice.github.io", "acme-org/site_2"]) {
      expect(runShell(`set -euo pipefail\nTARGET_REPO=${JSON.stringify(valid)}\n${guard}`), valid).toBe(0);
    }
    for (const invalid of ["foo/../bar", "a..b/repo", "-x/repo", "../escape"]) {
      expect(runShell(`set -euo pipefail\nTARGET_REPO=${JSON.stringify(invalid)}\n${guard}`), invalid).toBe(1);
    }
  });

  it("F-2: generated GIT_ASKPASS script starts with '#!/bin/sh' at byte 0 and stays 0700", () => {
    const yml = readFileSync(WORKFLOW_PATH, "utf8");
    // The old heredoc left indented lines before the shebang; that must be gone.
    expect(yml).not.toMatch(/^\s+#!\//m);

    const printfLine = yml
      .split(/\r?\n/)
      .find((line) => line.trim().startsWith("printf '#!/bin/sh"));
    expect(printfLine, "askpass printf generator not found").toBeTruthy();

    const dir = makeTempDir("portaless-askpass-probe-");
    const askpassPath = join(dir, "askpass.sh");
    const script = [
      "set -euo pipefail",
      `ASKPASS_SCRIPT=${JSON.stringify(askpassPath)}`,
      ': > "$ASKPASS_SCRIPT"',
      'chmod 0700 "$ASKPASS_SCRIPT"',
      (printfLine as string).trim(),
    ].join("\n");
    expect(runShell(script)).toBe(0);

    const generated = readFileSync(askpassPath, "utf8");
    expect(generated.startsWith("#!/bin/sh\n")).toBe(true);
    expect(statSync(askpassPath).mode & 0o777).toBe(0o700);
    // The token is read from the environment at invocation time, never embedded in the file.
    expect(generated).toContain('"$PUBLIC_SYNC_TOKEN"');
  });

  it("F-3: git add iterates managed pathspecs so a missing path never aborts staging", () => {
    const yml = readFileSync(WORKFLOW_PATH, "utf8");
    expect(yml).toContain("for managed_path in");
    expect(yml).toContain('git ls-files --error-unmatch -- "$managed_path"');
    expect(yml).toContain('git add -A -- "$managed_path"');
    expect(yml).not.toMatch(/git add -A -- src\/content .*\|\| true/);

    const loop = extractWorkflowBlock((line) => line.includes("for managed_path in"), "done");

    const repo = makeTempDir("portaless-git-add-loop-");
    expect(runShell(["set -euo pipefail", "git init -q", 'git config user.email "probe@example.org"', 'git config user.name "probe"'].join("\n"), repo)).toBe(0);
    writeFixtureFile(repo, "src/content/posts/a.md", "---\ntitle: A\n---\nold\n");
    writeFixtureFile(repo, "public/images/i.png", "png");
    expect(runShell("git add -A && git commit -qm base", repo)).toBe(0);

    // Target repo without CNAME / src/styles/custom.css: the monolithic git add would abort.
    writeFixtureFile(repo, "src/content/posts/a.md", "---\ntitle: A\n---\nnew\n");
    writeFixtureFile(repo, "public/images/new.png", "png2");
    expect(runShell(`set -euo pipefail\n${loop}`, repo)).toBe(0);

    const staged = execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: repo, encoding: "utf8" });
    expect(staged).toContain("src/content/posts/a.md");
    expect(staged).toContain("public/images/new.png");
  });

  it("v2.3.1: Run Sanitizer Gate step does not use unsilenced npm run and emits pure JSON parseable by JSON.parse", () => {
    const yml = readFileSync(WORKFLOW_PATH, "utf8");
    const stepIdx = yml.indexOf("- name: Run Sanitizer Gate (fail-closed)");
    expect(stepIdx).toBeGreaterThan(-1);
    const nextStepIdx = yml.indexOf("- name: Sync sanitized projection", stepIdx);
    expect(nextStepIdx).toBeGreaterThan(stepIdx);
    const stepBlock = yml.slice(stepIdx, nextStepIdx);

    expect(stepBlock).not.toMatch(/\bnpm\s+run\b/);
    const cmdMatch = stepBlock.match(/node\s+scripts\/export-public-projection\.mjs[^\n>]+/);
    expect(cmdMatch, "direct node export-public-projection.mjs command not found").toBeTruthy();

    const src = makeTempDir("portaless-gate-stdout-src-");
    const out = makeTempDir("portaless-gate-stdout-out-");
    createSamplePrivRepo(src);

    const rawStdout = execFileSync(
      process.execPath,
      [
        resolve(ROOT, "scripts/export-public-projection.mjs"),
        "--source",
        src,
        "--out",
        out,
        "--now",
        FIXED_NOW,
        "--clean",
        "--json",
      ],
      { encoding: "utf8" }
    );
    expect(rawStdout.trimStart().startsWith("{")).toBe(true);
    const parsed = JSON.parse(rawStdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.summary.includedFiles).toBe(1);
    expect(parsed.summary.excludedDrafts).toBe(1);
    expect(parsed.summary.excludedPrivate).toBe(1);
    expect(parsed.summary.excludedScheduled).toBe(1);
  });

  it("M-13 Mode 1: sync-public-projection.yml manages site-profiles/ and cleanly deletes reverted draft posts/pages", async () => {
    const yml = readFileSync(WORKFLOW_PATH, "utf8");
    expect(yml).toContain('"site-profiles"');
    expect(yml).toContain("site-profiles \\");

    const { exportPublicProjection } = await import("../../scripts/lib/public-projection-core.mjs");
    const privRepo = makeTempDir("portaless-m13-m1-priv-");
    const pubRepo = makeTempDir("portaless-m13-m1-pub-");
    const proj1 = makeTempDir("portaless-m13-m1-proj1-");
    const proj2 = makeTempDir("portaless-m13-m1-proj2-");

    // Initialize public git target repo
    expect(
      runShell(
        'set -euo pipefail\ngit init -q\ngit config user.email "probe@example.org"\ngit config user.name "probe"',
        pubRepo
      )
    ).toBe(0);
    writeFixtureFile(pubRepo, "README.md", "# public\n");
    expect(runShell("git add -A && git commit -qm init", pubRepo)).toBe(0);

    // Step 1: published post + page in site-profiles/starter/
    writeFixtureFile(
      privRepo,
      "site-profiles/starter/home.json",
      JSON.stringify({ version: "0.1", slug: "home", title: "Home", root: [] })
    );
    writeFixtureFile(
      privRepo,
      "site-profiles/starter/pages/promo.json",
      JSON.stringify({ version: "0.1", slug: "promo", title: "Promo", root: [] })
    );
    writeFixtureFile(
      privRepo,
      "site-profiles/starter/posts/launch.md",
      "---\ntitle: Launch\npubDate: 2026-12-01\n---\nLive launch!\n"
    );

    await exportPublicProjection({ sourceDir: privRepo, outDir: proj1, clean: true, now: FIXED_NOW });

    const loop = extractWorkflowBlock((line) => line.includes("for managed_path in"), "done");
    const applyProjection = (projDir: string) => {
      for (const relDir of ["src/content", "site-profiles", "public/images", "public/uploads"]) {
        const dst = join(pubRepo, relDir);
        const src = join(projDir, relDir);
        rmSync(dst, { recursive: true, force: true });
        if (existsSync(src)) {
          mkdirSync(dirname(dst), { recursive: true });
          execFileSync("cp", ["-R", src, dst]);
        }
      }
      expect(runShell(`set -euo pipefail\n${loop}`, pubRepo)).toBe(0);
      expect(runShell('git commit -qm "sync"', pubRepo)).toBe(0);
    };

    applyProjection(proj1);
    expect(existsSync(join(pubRepo, "site-profiles/starter/posts/launch.md"))).toBe(true);
    expect(existsSync(join(pubRepo, "site-profiles/starter/pages/promo.json"))).toBe(true);

    // Step 2: revert both post and page to draft: true -> Mode 1 must delete both cleanly
    writeFixtureFile(
      privRepo,
      "site-profiles/starter/pages/promo.json",
      JSON.stringify({ version: "0.1", slug: "promo", title: "Promo", draft: true, root: [] })
    );
    writeFixtureFile(
      privRepo,
      "site-profiles/starter/posts/launch.md",
      "---\ntitle: Launch\npubDate: 2026-12-01\ndraft: true\n---\nBack to draft!\n"
    );

    await exportPublicProjection({ sourceDir: privRepo, outDir: proj2, clean: true, now: FIXED_NOW });
    applyProjection(proj2);

    expect(existsSync(join(pubRepo, "site-profiles/starter/home.json"))).toBe(true);
    expect(existsSync(join(pubRepo, "site-profiles/starter/posts/launch.md"))).toBe(false);
    expect(existsSync(join(pubRepo, "site-profiles/starter/pages/promo.json"))).toBe(false);

    const tracked = execFileSync("git", ["ls-files", "site-profiles"], { cwd: pubRepo, encoding: "utf8" });
    expect(tracked).toContain("site-profiles/starter/home.json");
    expect(tracked).not.toContain("launch.md");
    expect(tracked).not.toContain("promo.json");
  });

  it("M-13 Mode 2: syncPublicToApi publishes site-profiles posts and cleanly unpublishes reverted drafts", async () => {
    const src = makeTempDir("portaless-m13-m2-src-");
    const apiKey = syntheticApiKey("m13mode2secret99");

    // In-memory remote Content API store simulating a public Portaless node
    const remoteStore = new Map<string, any>();

    const mockFetch: typeof fetch = async (url, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const parsed = new URL(String(url));
      if (method === "GET" && parsed.pathname === "/api/v1/content") {
        const items = [...remoteStore.values()].filter((it) => it.status === "published");
        return new Response(JSON.stringify({ items, nextCursor: null, hasMore: false }), { status: 200 });
      }
      if (method === "POST" && parsed.pathname === "/api/v1/content") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (remoteStore.has(body.slug)) {
          return new Response(JSON.stringify({ error: "duplicate_slug" }), { status: 409 });
        }
        remoteStore.set(body.slug, body);
        return new Response(JSON.stringify(body), { status: 201 });
      }
      if (method === "PUT" && parsed.pathname.startsWith("/api/v1/content/")) {
        const slug = decodeURIComponent(parsed.pathname.slice("/api/v1/content/".length));
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (!remoteStore.has(slug)) {
          return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
        }
        remoteStore.set(slug, { ...remoteStore.get(slug), ...body, slug });
        return new Response(JSON.stringify(remoteStore.get(slug)), { status: 200 });
      }
      return new Response("unexpected", { status: 500 });
    };

    // Sync 1: publish 2 posts (one in site-profiles/starter/posts/, one in src/content/posts/) + 1 never-published draft
    writeFixtureFile(
      src,
      "site-profiles/starter/posts/profile-hello.md",
      "---\ntitle: Profile Hello\nlang: en\npubDate: 2026-12-01\n---\nHello from starter profile.\n"
    );
    writeFixtureFile(
      src,
      "src/content/posts/keep-live.md",
      "---\ntitle: Keep Live\nlang: es\npubDate: 2026-12-01\n---\nStill live.\n"
    );
    writeFixtureFile(
      src,
      "site-profiles/starter/posts/never-published-secret.md",
      "---\ntitle: Never Published\npubDate: 2026-12-01\ndraft: true\n---\nPrivate.\n"
    );

    const sync1 = await syncPublicToApi({
      sourceDir: src,
      targetUrl: "https://public.example.org",
      now: FIXED_NOW,
      env: { PORTALESS_PUBLIC_API_KEY: apiKey },
      fetchImpl: mockFetch,
    });
    expect(sync1.ok).toBe(true);
    expect(sync1.counts.created).toBe(2);
    expect(sync1.counts.unpublished).toBe(0);
    expect(remoteStore.get("profile-hello")?.status).toBe("published");
    expect(remoteStore.get("keep-live")?.status).toBe("published");
    expect(remoteStore.has("never-published-secret")).toBe(false);

    // Sync 2: revert site-profiles/starter/posts/profile-hello.md to draft: true
    writeFixtureFile(
      src,
      "site-profiles/starter/posts/profile-hello.md",
      "---\ntitle: Profile Hello\nlang: en\npubDate: 2026-12-01\ndraft: true\n---\nRetracted body.\n"
    );

    const sync2 = await syncPublicToApi({
      sourceDir: src,
      targetUrl: "https://public.example.org",
      now: FIXED_NOW,
      env: { PORTALESS_PUBLIC_API_KEY: apiKey },
      fetchImpl: mockFetch,
    });
    expect(sync2.ok).toBe(true);
    expect(sync2.counts.updated).toBe(1);
    expect(sync2.counts.unpublished).toBe(1);
    expect(sync2.unpublished.map((u: any) => u.slug)).toEqual(["profile-hello"]);
    expect(remoteStore.get("profile-hello")?.status).toBe("draft");
    expect(remoteStore.get("profile-hello")?.body).toBe("");
    expect(remoteStore.get("keep-live")?.status).toBe("published");
    expect(remoteStore.has("never-published-secret")).toBe(false);
  });
});
