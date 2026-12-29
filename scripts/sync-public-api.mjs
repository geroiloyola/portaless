#!/usr/bin/env node
// CLI entrypoint for `npm run sync:public:api` — Mode 2 (Node Mode) Dual-Repo API Bridge.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { redactSecrets, syncPublicToApi } from "./lib/public-sync-api-core.mjs";

export { syncPublicToApi };

function parseCliArgs(argv) {
  const opts = {
    sourceDir: process.cwd(),
    targetUrl: undefined,
    now: undefined,
    dryRun: false,
    allowLocalHttp: false,
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--dry-run") {
      opts.dryRun = true;
      continue;
    }
    if (arg === "--allow-local-http") {
      opts.allowLocalHttp = true;
      continue;
    }
    if (arg === "--json") {
      opts.json = true;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(
        [
          "Usage: node scripts/sync-public-api.mjs [options]",
          "",
          "Environment:",
          "  PORTALESS_PUBLIC_API_KEY   Required pk_live_* Content API key (content:write)",
          "  PORTALESS_PUBLIC_API_URL   Optional default for --target-url",
          "",
          "Options:",
          "  --source <dir>             Private source repository (default: cwd)",
          "  --target-url <url>         Public Portaless node URL (https:// required)",
          "  --now <ISO-8601>           Reference timestamp for scheduled filtering",
          "  --dry-run                  Run Sanitizer Gate without making HTTP requests",
          "  --allow-local-http         Allow http://localhost or http://127.0.0.1 for local dev/tests",
          "  --json                     Emit structured JSON report to stdout",
        ].join("\n") + "\n"
      );
      process.exit(0);
    }

    const eqIdx = arg.indexOf("=");
    const flag = eqIdx !== -1 ? arg.slice(0, eqIdx) : arg;
    const val = eqIdx !== -1 ? arg.slice(eqIdx + 1) : argv[++i];
    if (flag === "--api-key" || flag === "--token") {
      throw new Error(`Refusing secret via CLI flag (${flag}); set PORTALESS_PUBLIC_API_KEY in env instead`);
    }
    if (val === undefined || val === "" || val.startsWith("--")) {
      throw new Error(`Missing value for ${flag}`);
    }

    if (flag === "--source") opts.sourceDir = val;
    else if (flag === "--target-url") opts.targetUrl = val;
    else if (flag === "--now") opts.now = val;
    else throw new Error(`Unknown option: ${flag}`);
  }

  return opts;
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const report = await syncPublicToApi(opts);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      const c = report.counts;
      process.stdout.write(
        `[sync:public:api] ok=${report.ok} dryRun=${report.dryRun} target=${report.targetUrl} ` +
          `planned=${c.planned} created=${c.created} updated=${c.updated} unpublished=${c.unpublished ?? 0} failed=${c.failed}\n`
      );
    }
    process.exit(0);
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = redactSecrets(rawMsg, process.env.PORTALESS_PUBLIC_API_KEY ?? "");
    process.stderr.write(`[sync:public:api] FAIL: ${safeMsg}\n`);
    process.exit(1);
  }
}
