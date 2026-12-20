#!/usr/bin/env node
// CLI entrypoint for `npm run setup:dual-repo` — 1-command Portaless Priv <-> Public onboarding.
// Rejects secrets on CLI flags; reads PUBLIC_SYNC_TOKEN strictly from env or hidden stdin prompt.

import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import {
  DEFAULT_CORE_TAG,
  PUBLIC_SYNC_SECRET_NAME,
  assertNoForbiddenSecretFlags,
  redactSecret,
  runIsolationSmokeTest,
  runSetupDualRepo,
} from "./lib/setup-dual-repo-core.mjs";

const VALUE_FLAGS = new Set([
  "--priv-repo",
  "--public-repo",
  "--branch",
  "--delivery-mode",
  "--core-tag",
  "--work-dir",
]);

function printHelp() {
  process.stdout.write(
    [
      "Usage: npm run setup:dual-repo -- [options]",
      "",
      "Options:",
      "  --priv-repo <owner/repo>     Private authoring repository",
      "  --public-repo <owner/repo>   Public GitHub Pages repository",
      "  --branch <branch>            Target branch on public repo (default: main)",
      "  --delivery-mode <pr|direct>  Delivery mode (default: pr)",
      `  --core-tag <vX.Y.Z>          Reusable workflow tag (default: ${DEFAULT_CORE_TAG})`,
      "  --work-dir <dir>             Directory to write workflow + config (default: cwd)",
      "  --dry-run                    Validate, show plan, and run isolation smoke test without calling gh or writing files",
      "  --smoke-only                 Run only the Sanitizer Gate isolation smoke test in os.tmpdir()",
      "  --skip-secret                Skip setting PUBLIC_SYNC_TOKEN in GitHub Secrets",
      "  --json                       Output structured JSON",
      "  --help                       Show this help message",
      "",
      `Security: Provide ${PUBLIC_SYNC_SECRET_NAME} via environment variable or hidden prompt (never CLI flags).`,
      "",
    ].join("\n")
  );
}

function parseCliArgs(argv) {
  assertNoForbiddenSecretFlags(argv);
  const parsed = {
    privRepo: undefined,
    publicRepo: undefined,
    targetBranch: "main",
    deliveryMode: "pr",
    coreTag: DEFAULT_CORE_TAG,
    workDir: process.cwd(),
    dryRun: false,
    smokeOnly: false,
    skipSecret: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
    } else if (arg === "--dry-run") {
      parsed.dryRun = true;
    } else if (arg === "--smoke-only") {
      parsed.smokeOnly = true;
    } else if (arg === "--skip-secret") {
      parsed.skipSecret = true;
    } else if (arg === "--json") {
      parsed.json = true;
    } else if (VALUE_FLAGS.has(arg)) {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error(`Missing value for ${arg}`);
      }
      i += 1;
      if (arg === "--priv-repo") parsed.privRepo = next;
      else if (arg === "--public-repo") parsed.publicRepo = next;
      else if (arg === "--branch") parsed.targetBranch = next;
      else if (arg === "--delivery-mode") parsed.deliveryMode = next;
      else if (arg === "--core-tag") parsed.coreTag = next;
      else if (arg === "--work-dir") parsed.workDir = next;
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }

  return parsed;
}

function readHiddenStdinPrompt(promptLabel) {
  return new Promise((resolvePrompt) => {
    if (!process.stdin.isTTY) {
      let data = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => {
        data += chunk;
      });
      process.stdin.on("end", () => resolvePrompt(data.trim()));
      return;
    }

    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const origWrite = rl._writeToOutput;
    let muted = false;
    rl._writeToOutput = function writeToOutput(stringToWrite) {
      if (muted) return;
      origWrite.call(this, stringToWrite);
    };
    process.stdout.write(promptLabel);
    muted = true;
    rl.question("", (answer) => {
      muted = false;
      process.stdout.write("\n");
      rl.close();
      resolvePrompt(answer.trim());
    });
  });
}

async function main() {
  const rawArgv = process.argv.slice(2);
  let envToken = process.env[PUBLIC_SYNC_SECRET_NAME] ?? "";
  try {
    const args = parseCliArgs(rawArgv);
    if (args.help) {
      printHelp();
      return;
    }

    if (args.smokeOnly) {
      const smoke = await runIsolationSmokeTest();
      if (args.json) {
        process.stdout.write(`${JSON.stringify({ ok: true, mode: "smoke-only", smokeTest: smoke }, null, 2)}\n`);
      } else {
        process.stdout.write(
          `Isolation smoke test PASS (included=${smoke.summary.includedFiles}, excludedDrafts=${smoke.summary.excludedDrafts}, excludedPrivate=${smoke.summary.excludedPrivate}, strippedKeys=${smoke.summary.strippedFrontmatterKeys}).\n`
        );
      }
      return;
    }

    let token = envToken;
    if (!args.dryRun && !args.skipSecret && !token) {
      token = await readHiddenStdinPrompt(`Enter ${PUBLIC_SYNC_SECRET_NAME} (input hidden): `);
      envToken = token;
    }

    const result = await runSetupDualRepo({
      privRepo: args.privRepo,
      publicRepo: args.publicRepo,
      targetBranch: args.targetBranch,
      deliveryMode: args.deliveryMode,
      coreTag: args.coreTag,
      workDir: args.workDir,
      dryRun: args.dryRun,
      skipSecret: args.skipSecret,
      token,
      rawArgv,
    });

    if (args.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        result.dryRun
          ? `Dual-Repo dry-run OK (${result.options.privRepo} -> ${result.options.publicRepo}@${result.options.targetBranch}, mode=${result.options.deliveryMode}). Isolation smoke test PASS.\n`
          : `Dual-Repo setup complete (${result.options.privRepo} -> ${result.options.publicRepo}@${result.options.targetBranch}). Isolation smoke test PASS.\n`
      );
    }
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : String(err);
    const safeMessage = redactSecret(rawMessage, envToken);
    process.stderr.write(`setup:dual-repo error: ${safeMessage}\n`);
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  void main();
}
