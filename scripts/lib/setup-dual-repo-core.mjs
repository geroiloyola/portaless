// Pure fail-closed core for `npm run setup:dual-repo` (Portaless Priv <-> Public 1-command onboarding).
// Zero external dependencies. Uses execFileSync (never execSync / shell interpolation),
// passes secrets strictly via stdin, redacts secrets from all errors, and runs a real
// Sanitizer Gate isolation smoke test in os.tmpdir().

import { execFileSync as nodeExecFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { exportPublicProjection } from "./public-projection-core.mjs";

export const DEFAULT_CORE_TAG = "v2.3.1";
export const PUBLIC_SYNC_CONFIG_SCHEMA = "portaless-public-sync/v1";
export const PUBLIC_SYNC_SECRET_NAME = "PUBLIC_SYNC_TOKEN";

const OWNER_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
const CORE_TAG_RE = /^v\d+\.\d+\.\d+$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const FORBIDDEN_SECRET_FLAGS = new Set(["--token", "--pat", "--secret", "--api-key"]);

export function isValidOwnerRepo(raw) {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!OWNER_REPO_RE.test(trimmed) || trimmed.includes("..") || CONTROL_CHAR_RE.test(trimmed)) {
    return false;
  }
  const [owner, repo] = trimmed.split("/");
  if (!owner || !repo || owner.startsWith("-") || repo.startsWith("-")) {
    return false;
  }
  return true;
}

export function isValidBranch(raw) {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.startsWith("-") ||
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    trimmed.includes("..") ||
    trimmed.includes("\\") ||
    CONTROL_CHAR_RE.test(trimmed) ||
    !BRANCH_RE.test(trimmed)
  ) {
    return false;
  }
  return true;
}

export function isValidCoreTag(raw) {
  if (typeof raw !== "string") return false;
  return CORE_TAG_RE.test(raw.trim());
}

export function assertNoForbiddenSecretFlags(argv) {
  if (!Array.isArray(argv)) return;
  for (const arg of argv) {
    if (typeof arg !== "string") continue;
    const eqIdx = arg.indexOf("=");
    const flag = (eqIdx === -1 ? arg : arg.slice(0, eqIdx)).trim().toLowerCase();
    if (FORBIDDEN_SECRET_FLAGS.has(flag)) {
      throw new Error(
        `FORBIDDEN_CLI_SECRET: passing secrets via '${flag}' is forbidden. Provide ${PUBLIC_SYNC_SECRET_NAME} via environment variable or hidden stdin prompt.`
      );
    }
  }
}

export function validateSetupDualRepoOptions(input = {}) {
  if (Array.isArray(input.rawArgv)) {
    assertNoForbiddenSecretFlags(input.rawArgv);
  }

  const privRepo = typeof input.privRepo === "string" ? input.privRepo.trim() : "";
  if (!isValidOwnerRepo(privRepo)) {
    return {
      ok: false,
      code: "invalid_priv_repo",
      error: "Invalid --priv-repo: expected owner/repo without '..' or leading '-'.",
    };
  }

  const publicRepo = typeof input.publicRepo === "string" ? input.publicRepo.trim() : "";
  if (!isValidOwnerRepo(publicRepo)) {
    return {
      ok: false,
      code: "invalid_public_repo",
      error: "Invalid --public-repo: expected owner/repo without '..' or leading '-'.",
    };
  }

  if (privRepo.toLowerCase() === publicRepo.toLowerCase()) {
    return {
      ok: false,
      code: "self_sync_forbidden",
      error: "Private repository and public repository cannot be the same (self_sync_forbidden).",
    };
  }

  const targetBranch =
    input.targetBranch === undefined ? "main" : typeof input.targetBranch === "string" ? input.targetBranch.trim() : "";
  if (!isValidBranch(targetBranch)) {
    return {
      ok: false,
      code: "invalid_target_branch",
      error: "Invalid --branch: contains disallowed characters or leading '-'.",
    };
  }

  const deliveryMode = input.deliveryMode === undefined ? "pr" : input.deliveryMode;
  if (deliveryMode !== "pr" && deliveryMode !== "direct") {
    return {
      ok: false,
      code: "invalid_delivery_mode",
      error: "Invalid --delivery-mode: must be 'pr' or 'direct'.",
    };
  }

  const coreTag = input.coreTag === undefined ? DEFAULT_CORE_TAG : String(input.coreTag).trim();
  if (!isValidCoreTag(coreTag)) {
    return {
      ok: false,
      code: "invalid_core_tag",
      error: "Invalid --core-tag: expected immutable semver tag like 'v2.3.1'.",
    };
  }

  return {
    ok: true,
    options: {
      privRepo,
      publicRepo,
      targetBranch,
      deliveryMode,
      coreTag,
    },
  };
}

export function renderPublishToPublicWorkflow({ targetRepo, targetBranch = "main", coreTag = DEFAULT_CORE_TAG }) {
  if (!isValidOwnerRepo(targetRepo)) {
    throw new Error("Invalid targetRepo for workflow template.");
  }
  if (!isValidBranch(targetBranch)) {
    throw new Error("Invalid targetBranch for workflow template.");
  }
  if (!isValidCoreTag(coreTag)) {
    throw new Error("Invalid coreTag for workflow template.");
  }

  const safeTarget = targetRepo.trim();
  const safeBranch = targetBranch.trim();
  const safeTag = coreTag.trim();

  return [
    "name: Publish to Portaless Public",
    "",
    "on:",
    "  workflow_dispatch:",
    "    inputs:",
    "      delivery_mode:",
    "        description: Delivery mode (pr or direct)",
    "        required: false",
    "        default: pr",
    "        type: choice",
    "        options:",
    "          - pr",
    "          - direct",
    "      dry_run:",
    "        description: Run sanitizer gate without pushing (true by default for safe first run)",
    "        required: false",
    "        default: true",
    "        type: boolean",
    "",
    "permissions:",
    "  contents: read",
    "",
    "jobs:",
    "  sync:",
    `    uses: geroiloyola/portaless/.github/workflows/sync-public-projection.yml@${safeTag}`,
    "    with:",
    `      target_repo: ${safeTarget}`,
    `      target_branch: ${safeBranch}`,
    "      delivery_mode: ${{ inputs.delivery_mode || 'pr' }}",
    "      dry_run: ${{ inputs.dry_run }}",
    "    secrets:",
    `      PUBLIC_SYNC_TOKEN: \${{ secrets.${PUBLIC_SYNC_SECRET_NAME} }}`,
    "",
  ].join("\n");
}

export function renderPublicSyncConfig({ targetRepo, targetBranch = "main", deliveryMode = "pr" }) {
  if (!isValidOwnerRepo(targetRepo)) {
    throw new Error("Invalid targetRepo for public-sync config.");
  }
  if (!isValidBranch(targetBranch)) {
    throw new Error("Invalid targetBranch for public-sync config.");
  }
  if (deliveryMode !== "pr" && deliveryMode !== "direct") {
    throw new Error("Invalid deliveryMode for public-sync config.");
  }

  const clean = {
    schema: PUBLIC_SYNC_CONFIG_SCHEMA,
    targetRepo: targetRepo.trim(),
    targetBranch: targetBranch.trim(),
    deliveryMode,
  };
  return `${JSON.stringify(clean, null, 2)}\n`;
}

export function assertNoSymlinkPath(baseDir, segments) {
  let current = resolve(baseDir);
  for (const segment of segments) {
    current = join(current, segment);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) {
        throw new Error(`SYMLINK_TARGET_FORBIDDEN: refusing to write through symlink at '${current}'.`);
      }
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
        continue;
      }
      throw err;
    }
  }
}

export function redactSecret(text, secret) {
  const str = String(text ?? "");
  if (typeof secret !== "string" || secret.length === 0) return str;
  return str.split(secret).join("[REDACTED]");
}

export function validateSecretToken(token) {
  if (typeof token !== "string" || token.length === 0) {
    return { ok: false, error: `${PUBLIC_SYNC_SECRET_NAME} is empty.` };
  }
  if (token !== token.trim() || /[\r\n]/.test(token) || CONTROL_CHAR_RE.test(token)) {
    return { ok: false, error: `${PUBLIC_SYNC_SECRET_NAME} must not contain peripheral whitespace or newlines.` };
  }
  return { ok: true, token };
}

export function setPublicSyncSecret({ privRepo, token, execFileSyncImpl = nodeExecFileSync }) {
  if (!isValidOwnerRepo(privRepo)) {
    throw new Error("Invalid privRepo for secret upload.");
  }
  const tokenCheck = validateSecretToken(token);
  if (!tokenCheck.ok) {
    throw new Error(tokenCheck.error);
  }

  try {
    execFileSyncImpl(
      "gh",
      ["secret", "set", PUBLIC_SYNC_SECRET_NAME, "--repo", privRepo.trim()],
      {
        input: `${tokenCheck.token}\n`,
        stdio: ["pipe", "pipe", "pipe"],
        encoding: "utf8",
      }
    );
    return { ok: true, secretName: PUBLIC_SYNC_SECRET_NAME, repo: privRepo.trim() };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const rawStderr =
      err && typeof err === "object" && "stderr" in err && err.stderr ? String(err.stderr) : "";
    const safeMsg = redactSecret(rawStderr || rawMsg, tokenCheck.token);
    throw new Error(`Failed to set ${PUBLIC_SYNC_SECRET_NAME} on ${privRepo.trim()}: ${safeMsg}`);
  }
}

export async function runIsolationSmokeTest({ now = "2026-12-20T12:00:00Z" } = {}) {
  const tmpDir = mkdtempSync(join(tmpdir(), "portaless-dual-repo-smoke-"));
  let report;
  try {
    const postsDir = join(tmpDir, "src", "content", "posts");
    mkdirSync(postsDir, { recursive: true });

    writeFileSync(
      join(postsDir, "_smoke-draft.md"),
      [
        "---",
        'title: "Smoke Draft"',
        "draft: true",
        "---",
        "This draft must never leave the private repository.",
        "",
      ].join("\n"),
      "utf8"
    );

    writeFileSync(
      join(postsDir, "_smoke-private.md"),
      [
        "---",
        'title: "Smoke Private"',
        "private: true",
        "---",
        "This private note must never leave the private repository.",
        "",
      ].join("\n"),
      "utf8"
    );

    writeFileSync(
      join(postsDir, "smoke-public.md"),
      [
        "---",
        'title: "Smoke Public"',
        "draft: false",
        'internalNotes: "SMOKE_INTERNAL_ONLY"',
        "---",
        "Published smoke article.",
        "",
      ].join("\n"),
      "utf8"
    );

    report = await exportPublicProjection({
      sourceDir: tmpDir,
      dryRun: true,
      now,
    });

    const paths = report.files.map((f) => f.path);
    const leaked = paths.some((p) => p.includes("_smoke-draft") || p.includes("_smoke-private"));
    const passed =
      report.ok === true &&
      report.summary.excludedDrafts === 1 &&
      report.summary.excludedPrivate === 1 &&
      report.summary.includedFiles === 1 &&
      report.summary.strippedFrontmatterKeys >= 1 &&
      !leaked;

    if (!passed) {
      throw new Error(
        `Isolation smoke test failed invariants: ${JSON.stringify(report.summary)} files=${JSON.stringify(paths)}`
      );
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  return {
    ok: true,
    tmpDir,
    cleaned: !existsSync(tmpDir),
    summary: report.summary,
    files: report.files,
  };
}

export async function runSetupDualRepo({
  privRepo,
  publicRepo,
  targetBranch = "main",
  deliveryMode = "pr",
  coreTag = DEFAULT_CORE_TAG,
  workDir = process.cwd(),
  dryRun = false,
  skipSecret = false,
  token,
  rawArgv,
  execFileSyncImpl = nodeExecFileSync,
} = {}) {
  const validated = validateSetupDualRepoOptions({
    privRepo,
    publicRepo,
    targetBranch,
    deliveryMode,
    coreTag,
    rawArgv,
  });
  if (!validated.ok) {
    throw new Error(validated.error);
  }

  const opts = validated.options;
  const workflowYaml = renderPublishToPublicWorkflow({
    targetRepo: opts.publicRepo,
    targetBranch: opts.targetBranch,
    coreTag: opts.coreTag,
  });
  const configJson = renderPublicSyncConfig({
    targetRepo: opts.publicRepo,
    targetBranch: opts.targetBranch,
    deliveryMode: opts.deliveryMode,
  });

  const absWorkDir = resolve(workDir);
  const deployPagesPath = join(absWorkDir, ".github", "workflows", "deploy-pages.yml");

  if (dryRun) {
    const plannedRemovals = [];
    if (existsSync(deployPagesPath)) {
      assertNoSymlinkPath(absWorkDir, [".github", "workflows", "deploy-pages.yml"]);
      plannedRemovals.push(".github/workflows/deploy-pages.yml");
    }
    const smoke = await runIsolationSmokeTest();
    return {
      ok: true,
      dryRun: true,
      options: opts,
      plannedFiles: [
        ".github/workflows/publish-to-public.yml",
        "src/config/public-sync.json",
      ],
      plannedRemovals,
      secretConfigured: false,
      smokeTest: smoke,
    };
  }

  // Verify gh CLI authentication without shell interpolation
  try {
    execFileSyncImpl("gh", ["auth", "status"], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`GitHub CLI is not authenticated (run 'gh auth login'): ${msg}`);
  }

  // Ensure private repository exists (create --private if missing)
  let repoCreated = false;
  try {
    execFileSyncImpl("gh", ["repo", "view", opts.privRepo, "--json", "isPrivate"], {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
  } catch {
    execFileSyncImpl("gh", ["repo", "create", opts.privRepo, "--private"], {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
    repoCreated = true;
  }

  // Write workflow and non-secret public-sync config into workDir (fail-closed against symlinks)
  assertNoSymlinkPath(absWorkDir, [".github", "workflows", "publish-to-public.yml"]);
  assertNoSymlinkPath(absWorkDir, ["src", "config", "public-sync.json"]);
  const workflowPath = join(absWorkDir, ".github", "workflows", "publish-to-public.yml");
  const configPath = join(absWorkDir, "src", "config", "public-sync.json");
  mkdirSync(dirname(workflowPath), { recursive: true });
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(workflowPath, workflowYaml, "utf8");
  writeFileSync(configPath, configJson, "utf8");

  // M-14: Automatically remove .github/workflows/deploy-pages.yml from private
  // Dual-Repo satellites to prevent daily workflow failures and accidental public exposure.
  const removedFiles = [];
  if (existsSync(deployPagesPath)) {
    assertNoSymlinkPath(absWorkDir, [".github", "workflows", "deploy-pages.yml"]);
    rmSync(deployPagesPath, { force: true });
    removedFiles.push(".github/workflows/deploy-pages.yml");
  }

  let secretConfigured = false;
  if (!skipSecret) {
    setPublicSyncSecret({
      privRepo: opts.privRepo,
      token,
      execFileSyncImpl,
    });
    secretConfigured = true;
  }

  const smoke = await runIsolationSmokeTest();

  return {
    ok: true,
    dryRun: false,
    options: opts,
    repoCreated,
    writtenFiles: [
      ".github/workflows/publish-to-public.yml",
      "src/config/public-sync.json",
    ],
    removedFiles,
    secretConfigured,
    smokeTest: smoke,
  };
}
