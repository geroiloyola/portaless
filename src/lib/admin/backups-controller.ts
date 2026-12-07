/**
 * CSP-safe controller for /admin/backups (Step 1 select -> Step 2 dry-run -> Step 3 restore).
 * Supports both GitHub Direct ($0) and Node API modes using safe DOM APIs only.
 */

import {
  buildBackupPayload,
  filterBackupEntries,
  parseAndValidateBackup,
  type BackupCategory,
  type BackupValidationResult,
} from "./backup-validator";
import { commitTextFile, readGitHubSession } from "../github-direct-commit";
import { extractAdminError, renderAdminErrorAlert, renderGitHubPublishBanner } from "./error-format";
import { tAdmin } from "./i18n";
import { showToast } from "./toast";

function getSelectedCategories(root: ParentNode): BackupCategory[] {
  const checked: BackupCategory[] = [];
  const inputs = root.querySelectorAll<HTMLInputElement>("input[data-backup-cat]");
  for (const input of inputs) {
    if (input.checked) {
      const cat = input.dataset.backupCat as BackupCategory | undefined;
      if (cat === "posts" || cat === "pages" || cat === "appearance") {
        checked.push(cat);
      }
    }
  }
  return checked;
}

function renderValidationErrors(container: HTMLElement, errors: readonly string[]): void {
  container.replaceChildren();
  if (errors.length === 0) {
    container.hidden = true;
    return;
  }
  const ul = document.createElement("ul");
  ul.className = "ad-backups-errors";
  ul.setAttribute("role", "alert");
  for (const err of errors) {
    const li = document.createElement("li");
    li.textContent = err;
    ul.appendChild(li);
  }
  container.appendChild(ul);
  container.hidden = false;
}

function renderFileList(listEl: HTMLElement, entries: BackupValidationResult["entries"]): void {
  listEl.replaceChildren();
  for (const entry of entries) {
    const li = document.createElement("li");
    li.textContent = `[${entry.category}] ${entry.path}`;
    listEl.appendChild(li);
  }
}

function downloadStarterBackup(): void {
  const sample = buildBackupPayload(
    [
      {
        path: "src/config/site-skin.json",
        content: JSON.stringify({ skin: "base", tokens: {} }, null, 2),
        category: "appearance",
      },
    ],
    {
      version: "1.2.0",
      site: typeof window !== "undefined" ? window.location.origin : undefined,
    }
  );
  const blob = new Blob([JSON.stringify(sample, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `portaless-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast({ kind: "info", message: tAdmin("backups.toastDownloaded") });
}

export function initBackupsPage(): void {
  const root = document.querySelector<HTMLElement>("[data-backups-root]");
  if (!root) return;

  const fileInput = root.querySelector<HTMLInputElement>("#backup-file-input");
  const downloadBtn = root.querySelector<HTMLButtonElement>("#backup-download-btn");
  const errorsBox = root.querySelector<HTMLElement>("#backup-errors");
  const previewSection = root.querySelector<HTMLElement>("#backup-dryrun-panel");
  const countPosts = root.querySelector<HTMLElement>("[data-backup-count='posts']");
  const countPages = root.querySelector<HTMLElement>("[data-backup-count='pages']");
  const countAppearance = root.querySelector<HTMLElement>("[data-backup-count='appearance']");
  const countTotal = root.querySelector<HTMLElement>("[data-backup-count='total']");
  const fileList = root.querySelector<HTMLElement>("#backup-file-list");
  const restoreBtn = root.querySelector<HTMLButtonElement>("#backup-restore-btn");
  const progressEl = root.querySelector<HTMLElement>("#backup-progress");
  const feedbackEl = root.querySelector<HTMLElement>("#backup-feedback");

  if (!fileInput || !restoreBtn || !errorsBox || !previewSection || !fileList || !progressEl || !feedbackEl) {
    return;
  }

  let validated: BackupValidationResult | null = null;

  const syncSelectionState = () => {
    if (!validated || !validated.valid) {
      restoreBtn.disabled = true;
      return;
    }
    const cats = getSelectedCategories(root);
    const filtered = filterBackupEntries(validated.entries, cats);
    renderFileList(fileList, filtered);
    if (countTotal) countTotal.textContent = String(filtered.length);
    restoreBtn.disabled = filtered.length === 0;
  };

  for (const cb of root.querySelectorAll<HTMLInputElement>("input[data-backup-cat]")) {
    cb.addEventListener("change", syncSelectionState);
  }

  downloadBtn?.addEventListener("click", downloadStarterBackup);

  fileInput.addEventListener("change", async () => {
    feedbackEl.replaceChildren();
    progressEl.textContent = "";
    const file = fileInput.files?.[0];
    if (!file) {
      validated = null;
      previewSection.hidden = true;
      renderValidationErrors(errorsBox, []);
      restoreBtn.disabled = true;
      return;
    }

    try {
      const text = await file.text();
      const result = parseAndValidateBackup(text);
      validated = result;

      if (!result.valid) {
        previewSection.hidden = true;
        renderValidationErrors(errorsBox, result.errors);
        restoreBtn.disabled = true;
        showToast({ kind: "error", message: tAdmin("backups.toastInvalid") });
        return;
      }

      renderValidationErrors(errorsBox, []);
      if (countPosts) countPosts.textContent = String(result.summary.posts);
      if (countPages) countPages.textContent = String(result.summary.pages);
      if (countAppearance) countAppearance.textContent = String(result.summary.appearance);
      if (countTotal) countTotal.textContent = String(result.summary.total);
      previewSection.hidden = false;
      syncSelectionState();
      showToast({ kind: "info", message: tAdmin("backups.toastDryRunReady") });
    } catch {
      validated = null;
      previewSection.hidden = true;
      renderValidationErrors(errorsBox, ["could_not_read_file"]);
      restoreBtn.disabled = true;
    }
  });

  restoreBtn.addEventListener("click", async () => {
    if (!validated || !validated.valid) return;
    const categories = getSelectedCategories(root);
    const selectedEntries = filterBackupEntries(validated.entries, categories);
    if (selectedEntries.length === 0) return;

    restoreBtn.disabled = true;
    feedbackEl.replaceChildren();
    progressEl.textContent = tAdmin("backups.progressStarting");

    const shell = document.querySelector<HTMLElement>("[data-admin-shell]");
    const authMode = shell?.dataset.authMode;
    const ghSession = readGitHubSession();

    try {
      if (authMode === "github" || (authMode !== "node" && authMode !== "cloudflare" && ghSession)) {
        if (!ghSession) {
          renderAdminErrorAlert(feedbackEl, extractAdminError({ error: "unauthenticated" }, 401));
          showToast({ kind: "error", message: tAdmin("backups.toastFailed") });
          return;
        }
        let committed = 0;
        for (const entry of selectedEntries) {
          progressEl.textContent = `${tAdmin("backups.progressRestoring")} (${committed + 1}/${selectedEntries.length}): ${entry.path}`;
          await commitTextFile(
            ghSession,
            entry.path,
            entry.content,
            `chore(backup): restore ${entry.path}`
          );
          committed += 1;
        }
        progressEl.textContent = `${tAdmin("backups.progressDone")} (${committed}/${selectedEntries.length})`;
        renderGitHubPublishBanner(feedbackEl, {
          repo: ghSession.repo,
          filePath: `${committed} files`,
        });
        showToast({ kind: "success", message: tAdmin("backups.toastSuccess") });
        return;
      }

      const rawBase = root.dataset.base ?? "/";
      const cleanBase = rawBase.endsWith("/") ? rawBase.slice(0, -1) : rawBase;
      const response = await fetch(`${cleanBase}/admin/api/backups/restore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          backup: buildBackupPayload(selectedEntries),
          categories,
          dryRun: false,
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        progressEl.textContent = "";
        renderAdminErrorAlert(feedbackEl, extractAdminError(payload, response.status));
        showToast({ kind: "error", message: tAdmin("backups.toastFailed") });
        return;
      }

      const restoredCount = typeof payload?.restored === "number" ? payload.restored : selectedEntries.length;
      progressEl.textContent = `${tAdmin("backups.progressDone")} (${restoredCount}/${selectedEntries.length})`;
      showToast({ kind: "success", message: tAdmin("backups.toastSuccess") });
    } catch (err) {
      progressEl.textContent = "";
      renderAdminErrorAlert(feedbackEl, extractAdminError(err));
      showToast({ kind: "error", message: tAdmin("backups.toastFailed") });
    } finally {
      syncSelectionState();
    }
  });
}
