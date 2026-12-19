#!/usr/bin/env node
// CLI entrypoint for `npm run export:public` — Portaless Priv -> Public Sanitizer Gate.
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { exportPublicProjection } from "./lib/public-projection-core.mjs";

export { exportPublicProjection };

function parseCliArgs(argv) {
  const opts = {
    sourceDir: process.cwd(),
    outDir: undefined,
    now: undefined,
    dryRun: false,
    clean: false,
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--dry-run") {
      opts.dryRun = true;
      continue;
    }
    if (arg === "--clean") {
      opts.clean = true;
      continue;
    }
    if (arg === "--json") {
      opts.json = true;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(
        [
          "Usage: node scripts/export-public-projection.mjs [options]",
          "",
          "Options:",
          "  --source <dir>   Private source repository (default: cwd)",
          "  --out <dir>      Public projection output directory (required unless --dry-run)",
          "  --now <ISO-8601> Reference timestamp for scheduled publishAt filtering",
          "  --dry-run        Validate and report without writing files",
          "  --clean          Clean --out before writing",
          "  --json           Emit structured JSON report to stdout",
        ].join("\n") + "\n"
      );
      process.exit(0);
    }

    const eqIdx = arg.indexOf("=");
    const flag = eqIdx !== -1 ? arg.slice(0, eqIdx) : arg;
    const val = eqIdx !== -1 ? arg.slice(eqIdx + 1) : argv[++i];
    if (val === undefined || val === "" || val.startsWith("--")) {
      throw new Error(`Missing value for ${flag}`);
    }

    if (flag === "--source") opts.sourceDir = val;
    else if (flag === "--out") opts.outDir = val;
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
    const report = await exportPublicProjection(opts);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      const s = report.summary;
      process.stdout.write(
        `[export:public] ok=${report.ok} dryRun=${report.dryRun} included=${s.includedFiles} ` +
          `excluded(draft=${s.excludedDrafts}, private=${s.excludedPrivate}, scheduled=${s.excludedScheduled}) ` +
          `strippedKeys=${s.strippedFrontmatterKeys} mediaCopied=${s.referencedMediaCopied} ` +
          `skippedMedia=${s.skippedUnreferencedMedia.length}\n`
      );
    }
    process.exit(0);
  } catch (err) {
    process.stderr.write(`[export:public] FAIL: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
