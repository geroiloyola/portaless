// Pure controller & UI initializer for /admin/public-sync (Portaless Priv <-> Public Mode 1 $0).
// Security invariants:
//   - Zero crypto dependencies or secrets written from the browser.
//   - Only src/config/public-sync.json (non-secret preferences) is persisted via GitHub Direct.
//   - Strict fail-closed validation on targetRepo, targetBranch, deliveryMode and frontmatter.
//   - Safe imperative DOM construction only (CSP A-07).

import {
  GitHubDirectError,
  commitTextFile,
  findOpenPublicProjectionPr,
  getRepoVisibility,
  listDirectory,
  listPublicProjectionRuns,
  listReadOnlyContentMarkdownFiles,
  readGitHubSession,
  readReadOnlyContentMarkdownFile,
  readTextFile,
  triggerPublicProjectionWorkflow,
  type GitHubRepoVisibility,
  type GitHubSessionConfig,
  type OpenPublicProjectionPr,
  type PublicProjectionRunSummary,
  type PublicSyncDeliveryMode,
} from "../github-direct-commit";
import { ADMIN_LANG_EVENT } from "./admin-i18n";
import { tAdmin } from "./i18n";
import { currentAdminLang } from "./lang-controller";

export const PUBLIC_SYNC_CONFIG_PATH = "src/config/public-sync.json";
export const PUBLIC_SYNC_CONFIG_SCHEMA = "portaless-public-sync/v1";
export const PUBLIC_SYNC_SECRET_NAME = "PUBLIC_SYNC_TOKEN";
export const DEFAULT_CORE_WORKFLOW_TAG = "v2.3.1";

const TARGET_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TARGET_BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
const CORE_TAG_RE = /^v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export interface PublicSyncConfig {
  schema: typeof PUBLIC_SYNC_CONFIG_SCHEMA;
  targetRepo: string;
  targetBranch: string;
  deliveryMode: PublicSyncDeliveryMode;
}

export type PublicSyncConfigValidationResult =
  | { ok: true; config: PublicSyncConfig }
  | {
      ok: false;
      code:
        | "invalid_target_repo"
        | "self_sync_forbidden"
        | "invalid_target_branch"
        | "invalid_delivery_mode";
      error: string;
    };

export interface LocalProjectionPreview {
  totalScanned: number;
  readyToPublish: number;
  draftsProtected: number;
  privateProtected: number;
  scheduledProtected: number;
  invalidFrontmatter: number;
  invalidFiles: string[];
}

export interface GuidedSetupLinks {
  createPatUrl: string;
  createSecretUrl: string;
  createWorkflowUrl: string;
  workflowYaml: string;
}

export function isValidTargetRepo(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!TARGET_REPO_RE.test(trimmed) || trimmed.includes("..") || CONTROL_CHAR_RE.test(trimmed)) {
    return false;
  }
  const [owner, repo] = trimmed.split("/");
  if (!owner || !repo || owner.startsWith("-") || repo.startsWith("-")) {
    return false;
  }
  return true;
}

export function isValidTargetBranch(raw: unknown): raw is string {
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
    !TARGET_BRANCH_RE.test(trimmed)
  ) {
    return false;
  }
  return true;
}

export function validatePublicSyncConfig(
  input: Record<string, unknown> | null | undefined,
  currentRepoFullName?: string | null
): PublicSyncConfigValidationResult {
  const rawRepo = typeof input?.targetRepo === "string" ? input.targetRepo.trim() : "";
  if (!isValidTargetRepo(rawRepo)) {
    return {
      ok: false,
      code: "invalid_target_repo",
      error: "Target repository must be a valid owner/repo slug (no '..' or leading '-').",
    };
  }

  if (
    typeof currentRepoFullName === "string" &&
    currentRepoFullName.trim().toLowerCase() === rawRepo.toLowerCase()
  ) {
    return {
      ok: false,
      code: "self_sync_forbidden",
      error: "Target repository cannot be the same as the current private repository.",
    };
  }

  const rawBranch =
    input?.targetBranch === undefined ? "main" : typeof input.targetBranch === "string" ? input.targetBranch.trim() : "";
  if (!isValidTargetBranch(rawBranch)) {
    return {
      ok: false,
      code: "invalid_target_branch",
      error: "Target branch contains invalid characters.",
    };
  }

  const rawMode = input?.deliveryMode === undefined ? "pr" : input.deliveryMode;
  if (rawMode !== "pr" && rawMode !== "direct") {
    return {
      ok: false,
      code: "invalid_delivery_mode",
      error: "Delivery mode must be 'pr' or 'direct'.",
    };
  }

  // Strict allowlist strip: never persist tokens, secrets, or unknown fields.
  return {
    ok: true,
    config: {
      schema: PUBLIC_SYNC_CONFIG_SCHEMA,
      targetRepo: rawRepo,
      targetBranch: rawBranch,
      deliveryMode: rawMode,
    },
  };
}

export function serializePublicSyncConfig(config: PublicSyncConfig): string {
  const clean: PublicSyncConfig = {
    schema: PUBLIC_SYNC_CONFIG_SCHEMA,
    targetRepo: config.targetRepo,
    targetBranch: config.targetBranch,
    deliveryMode: config.deliveryMode,
  };
  return `${JSON.stringify(clean, null, 2)}\n`;
}

function unquoteScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseStrictFlagValue(raw: string): "true" | "false" | "invalid" {
  const unquoted = unquoteScalar(raw).trim().toLowerCase();
  if (unquoted === "true") return "true";
  if (unquoted === "false") return "false";
  return "invalid";
}

export function classifyMarkdownForProjection(
  markdown: string,
  nowMs: number
): "ready" | "draft" | "private" | "scheduled" | "invalid" {
  if (typeof markdown !== "string") return "invalid";
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return "invalid";

  const closingIdx = normalized.indexOf("\n---", 4);
  if (closingIdx === -1) return "invalid";
  const afterClosing = normalized.slice(closingIdx + 4);
  if (afterClosing.length > 0 && !afterClosing.startsWith("\n")) {
    return "invalid";
  }

  const fmText = normalized.slice(4, closingIdx);
  const lines = fmText.split("\n");
  const fields = new Map<string, string>();
  let inNestedBlock = false;

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (/^[ \t]/.test(line)) {
      if (!inNestedBlock) return "invalid";
      continue;
    }
    const match = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:(.*)$/.exec(line);
    if (!match) return "invalid";
    const key = match[1];
    const value = match[2].trim();
    fields.set(key, value);
    inNestedBlock = value === "" || value === "|" || value === ">";
  }

  if (fields.has("draft")) {
    const flag = parseStrictFlagValue(fields.get("draft") ?? "");
    if (flag === "invalid") return "invalid";
    if (flag === "true") return "draft";
  }

  if (fields.has("private")) {
    const flag = parseStrictFlagValue(fields.get("private") ?? "");
    if (flag === "invalid") return "invalid";
    if (flag === "true") return "private";
  }

  if (fields.has("publishAt")) {
    const rawPublishAt = unquoteScalar(fields.get("publishAt") ?? "").trim();
    if (rawPublishAt && rawPublishAt !== "null" && rawPublishAt !== "~") {
      if (!ISO_DATE_RE.test(rawPublishAt)) return "invalid";
      const ts = Date.parse(rawPublishAt);
      if (!Number.isFinite(ts)) return "invalid";
      if (ts > nowMs) return "scheduled";
    }
  }

  return "ready";
}

export async function computeLocalProjectionPreview(options: {
  files?: Array<{ path: string; content: string }>;
  cfg?: GitHubSessionConfig;
  now?: string | number | Date;
  fetchImpl?: typeof fetch;
}): Promise<LocalProjectionPreview> {
  const nowMs =
    options.now instanceof Date
      ? options.now.getTime()
      : typeof options.now === "number"
        ? options.now
        : typeof options.now === "string"
          ? Date.parse(options.now)
          : Date.now();
  const effectiveNow = Number.isFinite(nowMs) ? nowMs : Date.now();

  let docs: Array<{ path: string; content: string }> = [];
  if (Array.isArray(options.files)) {
    docs = options.files;
  } else if (options.cfg) {
    const fetchImpl = options.fetchImpl ?? fetch;
    const contentEntries = await listReadOnlyContentMarkdownFiles(options.cfg, "src/content", fetchImpl);
    if (contentEntries.length > 0) {
      const loaded = await Promise.all(
        contentEntries.map(async (entry) => ({
          path: entry.path,
          content: (await readReadOnlyContentMarkdownFile(options.cfg!, entry.path, fetchImpl)) ?? "",
        }))
      );
      docs = loaded;
    } else {
      const profilePostsDir = `site-profiles/${options.cfg.profile}/posts`;
      const profileEntries = await listDirectory(options.cfg, profilePostsDir, fetchImpl);
      const mdEntries = profileEntries.filter((e) => /\.mdx?$/i.test(e.name));
      const loaded = await Promise.all(
        mdEntries.map(async (entry) => {
          const file = await readTextFile(options.cfg!, entry.path, fetchImpl);
          return { path: entry.path, content: file?.content ?? "" };
        })
      );
      docs = loaded;
    }
  }

  const summary: LocalProjectionPreview = {
    totalScanned: docs.length,
    readyToPublish: 0,
    draftsProtected: 0,
    privateProtected: 0,
    scheduledProtected: 0,
    invalidFrontmatter: 0,
    invalidFiles: [],
  };

  for (const doc of docs) {
    const kind = classifyMarkdownForProjection(doc.content, effectiveNow);
    if (kind === "ready") summary.readyToPublish += 1;
    else if (kind === "draft") summary.draftsProtected += 1;
    else if (kind === "private") summary.privateProtected += 1;
    else if (kind === "scheduled") summary.scheduledProtected += 1;
    else {
      summary.invalidFrontmatter += 1;
      summary.invalidFiles.push(doc.path);
    }
  }

  return summary;
}

export function buildGuidedSetupLinks(input: {
  sourceOwner: string;
  sourceRepo: string;
  sourceBranch?: string;
  targetRepo: string;
  targetBranch?: string;
  coreTag?: string;
}): GuidedSetupLinks {
  const sourceFull = `${String(input.sourceOwner || "").trim()}/${String(input.sourceRepo || "").trim()}`;
  if (!isValidTargetRepo(sourceFull)) {
    throw new Error("Invalid source repository (owner/repo).");
  }
  const [safeOwner, safeRepo] = sourceFull.split("/");

  const safeSourceBranch = input.sourceBranch?.trim() || "main";
  if (!isValidTargetBranch(safeSourceBranch)) {
    throw new Error("Invalid source branch.");
  }

  const safeTargetRepo = String(input.targetRepo || "").trim();
  if (!isValidTargetRepo(safeTargetRepo)) {
    throw new Error("Invalid target repository (owner/repo).");
  }
  if (safeTargetRepo.toLowerCase() === sourceFull.toLowerCase()) {
    throw new Error("Target repository cannot match the source repository.");
  }

  const safeTargetBranch = input.targetBranch?.trim() || "main";
  if (!isValidTargetBranch(safeTargetBranch)) {
    throw new Error("Invalid target branch.");
  }

  const safeCoreTag = (input.coreTag ?? DEFAULT_CORE_WORKFLOW_TAG).trim();
  if (!CORE_TAG_RE.test(safeCoreTag)) {
    throw new Error("Invalid core workflow tag.");
  }

  const workflowYaml = [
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
    `    uses: geroiloyola/portaless/.github/workflows/sync-public-projection.yml@${safeCoreTag}`,
    "    with:",
    `      target_repo: ${safeTargetRepo}`,
    `      target_branch: ${safeTargetBranch}`,
    "      delivery_mode: ${{ inputs.delivery_mode || 'pr' }}",
    "      dry_run: ${{ inputs.dry_run }}",
    "    secrets:",
    `      PUBLIC_SYNC_TOKEN: \${{ secrets.${PUBLIC_SYNC_SECRET_NAME} }}`,
    "",
  ].join("\n");

  const createPatUrl = "https://github.com/settings/personal-access-tokens/new";
  const createSecretUrl = `https://github.com/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/settings/secrets/actions/new`;
  const createWorkflowUrl =
    `https://github.com/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}` +
    `/new/${encodeURIComponent(safeSourceBranch)}` +
    `?filename=${encodeURIComponent(".github/workflows/publish-to-public.yml")}` +
    `&value=${encodeURIComponent(workflowYaml)}`;

  return {
    createPatUrl,
    createSecretUrl,
    createWorkflowUrl,
    workflowYaml,
  };
}

function renderRunsTable(
  tbody: HTMLElement,
  emptyEl: HTMLElement,
  runs: PublicProjectionRunSummary[]
): void {
  tbody.replaceChildren();
  if (runs.length === 0) {
    emptyEl.hidden = false;
    return;
  }
  emptyEl.hidden = true;
  const lang = currentAdminLang();
  for (const run of runs) {
    const tr = document.createElement("tr");

    const statusTd = document.createElement("td");
    const statusText = run.conclusion ? `${run.status} (${run.conclusion})` : run.status;
    statusTd.textContent = statusText;

    const dateTd = document.createElement("td");
    dateTd.textContent = run.createdAt ? new Date(run.createdAt).toLocaleString() : "—";

    const linkTd = document.createElement("td");
    const a = document.createElement("a");
    a.href = run.htmlUrl;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = tAdmin("publicSync.viewRun", lang);
    linkTd.appendChild(a);

    tr.append(statusTd, dateTd, linkTd);
    tbody.appendChild(tr);
  }
}

export function createSingleFlightPoller(
  setTimeoutImpl: (fn: () => void, ms: number) => number = (fn, ms) => window.setTimeout(fn, ms),
  clearTimeoutImpl: (id: number) => void = (id) => window.clearTimeout(id)
) {
  let activeTimer: number | undefined;
  let generation = 0;

  function stop(): void {
    generation += 1;
    if (activeTimer !== undefined) {
      clearTimeoutImpl(activeTimer);
      activeTimer = undefined;
    }
  }

  function schedule(fn: (gen: number) => void, delayMs: number): number {
    const gen = generation;
    if (activeTimer !== undefined) {
      clearTimeoutImpl(activeTimer);
    }
    activeTimer = setTimeoutImpl(() => {
      activeTimer = undefined;
      if (gen !== generation) return;
      fn(gen);
    }, delayMs);
    return gen;
  }

  return {
    stop,
    schedule,
    isCurrent: (gen: number) => gen === generation,
    hasPending: () => activeTimer !== undefined,
  };
}

export function initPublicSyncPage(): void {
  const root = document.querySelector<HTMLElement>("[data-public-sync-root]");
  if (!root || root.dataset.psBound === "1") return;
  root.dataset.psBound = "1";

  const nodeNotice = root.querySelector<HTMLElement>("[data-ps-node-notice]");
  const workspace = root.querySelector<HTMLElement>("[data-ps-workspace]");
  const publicRepoWarning = root.querySelector<HTMLElement>("[data-ps-public-repo-warning]");

  const form = root.querySelector<HTMLFormElement>("[data-ps-config-form]");
  const targetRepoInput = root.querySelector<HTMLInputElement>("[data-ps-target-repo]");
  const targetBranchInput = root.querySelector<HTMLInputElement>("[data-ps-target-branch]");
  const deliveryModeSelect = root.querySelector<HTMLSelectElement>("[data-ps-delivery-mode]");
  const directWarning = root.querySelector<HTMLElement>("[data-ps-direct-warning]");
  const saveBtn = root.querySelector<HTMLButtonElement>("[data-ps-save-btn]");
  const configFeedback = root.querySelector<HTMLElement>("[data-ps-config-feedback]");

  const patLink = root.querySelector<HTMLAnchorElement>("[data-ps-pat-link]");
  const secretLink = root.querySelector<HTMLAnchorElement>("[data-ps-secret-link]");
  const copySecretBtn = root.querySelector<HTMLButtonElement>("[data-ps-copy-secret]");
  const workflowLink = root.querySelector<HTMLAnchorElement>("[data-ps-workflow-link]");
  const workflowPreview = root.querySelector<HTMLElement>("[data-ps-workflow-yaml]");
  const workflowMissingNotice = root.querySelector<HTMLElement>("[data-ps-workflow-missing]");
  const workflowMissingLink = root.querySelector<HTMLAnchorElement>("[data-ps-workflow-missing-link]");

  const readyCountEl = root.querySelector<HTMLElement>("[data-ps-count-ready]");
  const draftsCountEl = root.querySelector<HTMLElement>("[data-ps-count-drafts]");
  const privateCountEl = root.querySelector<HTMLElement>("[data-ps-count-private]");
  const scheduledCountEl = root.querySelector<HTMLElement>("[data-ps-count-scheduled]");
  const invalidNotice = root.querySelector<HTMLElement>("[data-ps-invalid-notice]");
  const refreshPreviewBtn = root.querySelector<HTMLButtonElement>("[data-ps-refresh-preview]");

  const dryRunBtn = root.querySelector<HTMLButtonElement>("[data-ps-dry-run-btn]");
  const publishBtn = root.querySelector<HTMLButtonElement>("[data-ps-publish-btn]");
  const runFeedback = root.querySelector<HTMLElement>("[data-ps-run-feedback]");
  const prLinkWrap = root.querySelector<HTMLElement>("[data-ps-pr-link-wrap]");
  const prLink = root.querySelector<HTMLAnchorElement>("[data-ps-pr-link]");
  const actionsLinkWrap = root.querySelector<HTMLElement>("[data-ps-actions-link-wrap]");
  const actionsLink = root.querySelector<HTMLAnchorElement>("[data-ps-actions-link]");

  const runsTbody = root.querySelector<HTMLElement>("[data-ps-runs-tbody]");
  const runsEmpty = root.querySelector<HTMLElement>("[data-ps-runs-empty]");

  let currentCfg: GitHubSessionConfig | null = null;
  let currentVisibility: GitHubRepoVisibility | null = null;
  let currentConfigSha: string | undefined;
  let savedConfig: PublicSyncConfig | null = null;
  let busy = false;
  const poller = createSingleFlightPoller();

  function setFeedback(el: HTMLElement | null, text: string, kind: "ok" | "err" | "info" = "info"): void {
    if (!el) return;
    el.textContent = text;
    el.dataset.tone = kind;
    el.hidden = !text;
  }

  function syncActionButtons(): void {
    const hasValidTarget = Boolean(savedConfig && isValidTargetRepo(savedConfig.targetRepo));
    if (dryRunBtn) dryRunBtn.disabled = busy || !hasValidTarget;
    if (publishBtn) publishBtn.disabled = busy || !hasValidTarget;
    if (saveBtn) saveBtn.disabled = busy;
    if (directWarning && deliveryModeSelect) {
      directWarning.hidden = deliveryModeSelect.value !== "direct";
    }
  }

  function updateGuidedLinks(): void {
    if (!currentCfg) return;
    const [sourceOwner, sourceRepo] = currentCfg.repo.split("/");
    const candidateTarget = targetRepoInput?.value.trim() || savedConfig?.targetRepo || "";
    const candidateBranch = targetBranchInput?.value.trim() || savedConfig?.targetBranch || "main";
    if (patLink) patLink.href = "https://github.com/settings/personal-access-tokens/new";
    if (secretLink && sourceOwner && sourceRepo) {
      secretLink.href = `https://github.com/${encodeURIComponent(sourceOwner)}/${encodeURIComponent(sourceRepo)}/settings/secrets/actions/new`;
    }

    if (!sourceOwner || !sourceRepo || !isValidTargetRepo(candidateTarget) || !isValidTargetBranch(candidateBranch)) {
      if (workflowLink) workflowLink.hidden = true;
      if (workflowPreview) workflowPreview.textContent = "";
      return;
    }

    try {
      const links = buildGuidedSetupLinks({
        sourceOwner,
        sourceRepo,
        sourceBranch: currentVisibility?.defaultBranch || currentCfg.branch,
        targetRepo: candidateTarget,
        targetBranch: candidateBranch,
      });
      if (workflowLink) {
        workflowLink.href = links.createWorkflowUrl;
        workflowLink.hidden = false;
      }
      if (workflowMissingLink) {
        workflowMissingLink.href = links.createWorkflowUrl;
      }
      if (workflowPreview) {
        workflowPreview.textContent = links.workflowYaml;
      }
    } catch {
      if (workflowLink) workflowLink.hidden = true;
    }
  }

  function applyPreviewCounts(preview: LocalProjectionPreview): void {
    if (readyCountEl) readyCountEl.textContent = String(preview.readyToPublish);
    if (draftsCountEl) draftsCountEl.textContent = String(preview.draftsProtected);
    if (privateCountEl) privateCountEl.textContent = String(preview.privateProtected);
    if (scheduledCountEl) scheduledCountEl.textContent = String(preview.scheduledProtected);
    if (invalidNotice) {
      if (preview.invalidFrontmatter > 0) {
        const lang = currentAdminLang();
        invalidNotice.textContent = `${tAdmin("publicSync.invalidFrontmatterWarning", lang)} (${preview.invalidFrontmatter}: ${preview.invalidFiles.slice(0, 3).join(", ")})`;
        invalidNotice.hidden = false;
      } else {
        invalidNotice.hidden = true;
      }
    }
  }

  async function refreshPreview(): Promise<void> {
    if (!currentCfg) return;
    try {
      const preview = await computeLocalProjectionPreview({ cfg: currentCfg });
      applyPreviewCounts(preview);
    } catch {
      // Leave counts as-is if GitHub API is temporarily unreachable
    }
  }

  async function refreshRunsAndPr(): Promise<PublicProjectionRunSummary[]> {
    if (!currentCfg) return [];
    const runs = await listPublicProjectionRuns(currentCfg, { perPage: 5 });
    if (runsTbody && runsEmpty) {
      renderRunsTable(runsTbody, runsEmpty, runs);
    }
    if (savedConfig && prLinkWrap && prLink) {
      try {
        const pr: OpenPublicProjectionPr | null = await findOpenPublicProjectionPr(currentCfg, savedConfig.targetRepo);
        if (pr) {
          prLink.href = pr.htmlUrl;
          prLink.textContent = `#${pr.number} · ${pr.title}`;
          prLinkWrap.hidden = false;
        } else {
          prLinkWrap.hidden = true;
        }
      } catch {
        prLinkWrap.hidden = true;
      }
    }
    return runs;
  }

  function stopPolling(): void {
    poller.stop();
  }

  async function pollRunStatus(gen: number, attempt = 0, previousLatestId?: number): Promise<void> {
    if (!currentCfg || attempt >= 15 || !poller.isCurrent(gen)) return;
    const lang = currentAdminLang();
    try {
      const runs = await refreshRunsAndPr();
      if (!poller.isCurrent(gen)) return;
      const latest = runs[0];
      if (latest && (previousLatestId === undefined || latest.id !== previousLatestId || latest.status !== "completed")) {
        if (actionsLink && actionsLinkWrap) {
          actionsLink.href = latest.htmlUrl;
          actionsLinkWrap.hidden = false;
        }
        if (latest.status === "completed") {
          const ok = latest.conclusion === "success";
          setFeedback(
            runFeedback,
            ok ? tAdmin("publicSync.runCompletedOk", lang) : `${tAdmin("publicSync.runCompletedFail", lang)} (${latest.conclusion ?? "error"})`,
            ok ? "ok" : "err"
          );
          return;
        }
        setFeedback(runFeedback, `${tAdmin("publicSync.runInProgress", lang)} (${latest.status})`, "info");
      }
    } catch {
      // Keep polling within bounded budget
    }
    if (!poller.isCurrent(gen)) return;
    poller.schedule((nextGen) => {
      void pollRunStatus(nextGen, attempt + 1, previousLatestId);
    }, 4000);
  }

  async function triggerDispatch(dryRun: boolean): Promise<void> {
    if (!currentCfg || !savedConfig) return;
    stopPolling();
    const lang = currentAdminLang();
    busy = true;
    syncActionButtons();
    if (workflowMissingNotice) workflowMissingNotice.hidden = true;
    setFeedback(
      runFeedback,
      dryRun ? tAdmin("publicSync.dispatchingDryRun", lang) : tAdmin("publicSync.dispatchingPublish", lang),
      "info"
    );

    try {
      const existingRuns = await listPublicProjectionRuns(currentCfg, { perPage: 1 }).catch(() => []);
      const previousLatestId = existingRuns[0]?.id;
      const result = await triggerPublicProjectionWorkflow(currentCfg, {
        deliveryMode: savedConfig.deliveryMode,
        dryRun,
      });
      if (actionsLink && actionsLinkWrap) {
        actionsLink.href = result.actionsUrl;
        actionsLinkWrap.hidden = false;
      }
      setFeedback(
        runFeedback,
        dryRun ? tAdmin("publicSync.dispatchedDryRun", lang) : tAdmin("publicSync.dispatchedPublish", lang),
        "ok"
      );
      poller.schedule((gen) => {
        void pollRunStatus(gen, 0, previousLatestId);
      }, 4000);
    } catch (err) {
      if (err instanceof GitHubDirectError && err.code === "workflow_not_installed") {
        updateGuidedLinks();
        if (workflowMissingNotice) workflowMissingNotice.hidden = false;
        setFeedback(runFeedback, tAdmin("publicSync.workflowNotInstalled", lang), "err");
      } else {
        const message = err instanceof Error ? err.message : tAdmin("publicSync.dispatchError", lang);
        setFeedback(runFeedback, message, "err");
      }
    } finally {
      busy = false;
      syncActionButtons();
    }
  }

  async function hydrateFromSession(): Promise<void> {
    stopPolling();
    const gh = readGitHubSession();
    currentCfg = gh;
    if (!gh) {
      if (nodeNotice) nodeNotice.hidden = false;
      if (workspace) workspace.hidden = true;
      return;
    }

    if (nodeNotice) nodeNotice.hidden = true;
    if (workspace) workspace.hidden = false;

    try {
      currentVisibility = await getRepoVisibility(gh);
      if (publicRepoWarning) {
        publicRepoWarning.hidden = currentVisibility.private;
      }
    } catch {
      if (publicRepoWarning) publicRepoWarning.hidden = true;
    }

    try {
      const remote = await readTextFile(gh, PUBLIC_SYNC_CONFIG_PATH);
      if (remote) {
        currentConfigSha = remote.sha;
        const parsed = JSON.parse(remote.content) as Record<string, unknown>;
        const validated = validatePublicSyncConfig(parsed, gh.repo);
        if (validated.ok) {
          savedConfig = validated.config;
          if (targetRepoInput) targetRepoInput.value = validated.config.targetRepo;
          if (targetBranchInput) targetBranchInput.value = validated.config.targetBranch;
          if (deliveryModeSelect) deliveryModeSelect.value = validated.config.deliveryMode;
        }
      }
    } catch {
      // File may not exist yet on first setup
    }

    updateGuidedLinks();
    syncActionButtons();
    await Promise.all([refreshPreview(), refreshRunsAndPr()]);
  }

  targetRepoInput?.addEventListener("input", updateGuidedLinks);
  targetBranchInput?.addEventListener("input", updateGuidedLinks);
  deliveryModeSelect?.addEventListener("change", syncActionButtons);

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!currentCfg) return;
    const lang = currentAdminLang();
    const validated = validatePublicSyncConfig(
      {
        targetRepo: targetRepoInput?.value ?? "",
        targetBranch: targetBranchInput?.value || "main",
        deliveryMode: deliveryModeSelect?.value || "pr",
      },
      currentCfg.repo
    );

    if (!validated.ok) {
      const msgKey =
        validated.code === "self_sync_forbidden"
          ? "publicSync.errSelfSync"
          : validated.code === "invalid_target_branch"
            ? "publicSync.errInvalidBranch"
            : "publicSync.errInvalidTarget";
      setFeedback(configFeedback, tAdmin(msgKey, lang), "err");
      return;
    }

    busy = true;
    syncActionButtons();
    setFeedback(configFeedback, tAdmin("publicSync.saving", lang), "info");

    try {
      const commit = await commitTextFile(
        currentCfg,
        PUBLIC_SYNC_CONFIG_PATH,
        serializePublicSyncConfig(validated.config),
        `chore(public-sync): configure target ${validated.config.targetRepo}`,
        currentConfigSha
      );
      currentConfigSha = commit.sha;
      savedConfig = validated.config;
      updateGuidedLinks();
      setFeedback(configFeedback, tAdmin("publicSync.saved", lang), "ok");
      await refreshRunsAndPr();
    } catch (err) {
      const message = err instanceof Error ? err.message : tAdmin("publicSync.saveError", lang);
      setFeedback(configFeedback, message, "err");
    } finally {
      busy = false;
      syncActionButtons();
    }
  });

  copySecretBtn?.addEventListener("click", async () => {
    const lang = currentAdminLang();
    try {
      await navigator.clipboard.writeText(PUBLIC_SYNC_SECRET_NAME);
      const original = tAdmin("publicSync.copySecretName", lang);
      copySecretBtn.textContent = tAdmin("publicSync.copied", lang);
      window.setTimeout(() => {
        copySecretBtn.textContent = original;
      }, 1600);
    } catch {
      // Clipboard unavailable in insecure context
    }
  });

  refreshPreviewBtn?.addEventListener("click", () => {
    void refreshPreview();
  });

  dryRunBtn?.addEventListener("click", () => {
    void triggerDispatch(true);
  });

  publishBtn?.addEventListener("click", () => {
    void triggerDispatch(false);
  });

  window.addEventListener("portaless:admin-auth-changed", () => {
    void hydrateFromSession();
  });

  window.addEventListener(ADMIN_LANG_EVENT, () => {
    if (savedConfig) {
      void refreshRunsAndPr();
    }
  });

  void hydrateFromSession();
}
