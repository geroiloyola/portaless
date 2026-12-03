import { ADMIN_COPY } from "./copy.es";
import { computeLineDiff, formatUnifiedPatch, type DiffSummary } from "./line-diff";

/**
 * Renders a Myers DiffSummary into `container` using 100% DOM-safe APIs
 * (document.createElement + textContent; zero raw HTML parsing, zero inline styles).
 */
export function renderDiffInto(container: HTMLElement, diff: DiffSummary): void {
  container.replaceChildren();
  const doc = container.ownerDocument;

  if (diff.hunks.length === 0 || (diff.added === 0 && diff.removed === 0)) {
    const empty = doc.createElement("p");
    empty.className = "ad-diff__empty";
    empty.textContent = ADMIN_COPY.studio.diffNoChanges;
    container.appendChild(empty);
    return;
  }

  for (const hunk of diff.hunks) {
    if (hunk.kind === "collapsed") {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "ad-diff__collapsed";
      btn.textContent = ADMIN_COPY.studio.diffUnchangedLines(hunk.count);
      btn.addEventListener("click", () => {
        const frag = doc.createDocumentFragment();
        for (const line of hunk.lines) {
          frag.appendChild(createDiffLineEl(doc, line.kind, line.text));
        }
        btn.replaceWith(frag);
      });
      container.appendChild(btn);
      continue;
    }

    for (const line of hunk.lines) {
      container.appendChild(createDiffLineEl(doc, line.kind, line.text));
    }
  }
}

function createDiffLineEl(
  doc: Document,
  kind: "add" | "del" | "ctx",
  text: string
): HTMLElement {
  const row = doc.createElement("div");
  row.className = "ad-diff__line";
  row.dataset.kind = kind;

  const marker = doc.createElement("span");
  marker.className = "ad-diff__marker";
  marker.setAttribute("aria-hidden", "true");
  marker.textContent = kind === "add" ? "+" : kind === "del" ? "−" : " ";

  const code = doc.createElement("span");
  code.className = "ad-diff__text";
  code.textContent = text;

  row.appendChild(marker);
  row.appendChild(code);
  return row;
}

export function downloadPatchFile(filename: string, patchText: string): void {
  const blob = new Blob([patchText], { type: "text/x-diff;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.endsWith(".patch") ? filename : `${filename}.patch`;
  a.click();
  URL.revokeObjectURL(url);
}

export interface CommitDialogRequest {
  repo?: string;
  branch?: string;
  filePath: string;
  beforeText: string;
  afterText: string;
  initialMessage: string;
  confirmLabel?: string;
}

export interface CommitDialogResult {
  confirmed: boolean;
  message: string;
}

export function openCommitDialog(
  dialog: HTMLDialogElement,
  req: CommitDialogRequest
): Promise<CommitDialogResult> {
  const metaEl = dialog.querySelector<HTMLElement>("[data-commit-meta]");
  const pathEl = dialog.querySelector<HTMLElement>("[data-commit-path]");
  const statsEl = dialog.querySelector<HTMLElement>("[data-commit-stats]");
  const msgInput = dialog.querySelector<HTMLTextAreaElement>("[data-commit-message]");
  const diffHost = dialog.querySelector<HTMLElement>("[data-diff-view]");
  const confirmBtn = dialog.querySelector<HTMLButtonElement>("[data-commit-confirm]");
  const cancelBtn = dialog.querySelector<HTMLButtonElement>("[data-commit-cancel]");
  const patchBtn = dialog.querySelector<HTMLButtonElement>("[data-commit-patch]");

  const diff = computeLineDiff(req.beforeText, req.afterText);

  if (metaEl) {
    metaEl.textContent =
      req.repo && req.branch ? `${req.repo} · rama ${req.branch}` : "Nodo activo";
  }
  if (pathEl) pathEl.textContent = req.filePath;
  if (statsEl) {
    statsEl.textContent = `+${diff.added} −${diff.removed} · 1 archivo`;
  }
  if (msgInput) msgInput.value = req.initialMessage;
  if (confirmBtn && req.confirmLabel) confirmBtn.textContent = req.confirmLabel;
  if (diffHost) renderDiffInto(diffHost, diff);

  return new Promise<CommitDialogResult>((resolve) => {
    let settled = false;
    const finish = (confirmed: boolean) => {
      if (settled) return;
      settled = true;
      confirmBtn?.removeEventListener("click", onConfirm);
      cancelBtn?.removeEventListener("click", onCancel);
      patchBtn?.removeEventListener("click", onPatch);
      dialog.removeEventListener("cancel", onCancel);
      if (dialog.open) dialog.close();
      resolve({
        confirmed,
        message: msgInput?.value.trim() || req.initialMessage,
      });
    };

    const onConfirm = () => finish(true);
    const onCancel = (e?: Event) => {
      if (e?.type === "cancel") e.preventDefault();
      finish(false);
    };
    const onPatch = () => {
      const patch = formatUnifiedPatch(req.filePath, req.beforeText, req.afterText);
      const safeName = req.filePath.replace(/[^a-z0-9._-]+/gi, "_");
      downloadPatchFile(`${safeName}.patch`, patch);
    };

    confirmBtn?.addEventListener("click", onConfirm);
    cancelBtn?.addEventListener("click", onCancel);
    patchBtn?.addEventListener("click", onPatch);
    dialog.addEventListener("cancel", onCancel);

    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
  });
}

export type ConflictResolution = "copy" | "overwrite" | "remote" | "cancel";

export interface ConflictDialogRequest {
  filePath: string;
  localText: string;
  remoteText: string;
  copySlug: string;
}

export function openConflictDialog(
  dialog: HTMLDialogElement,
  req: ConflictDialogRequest
): Promise<ConflictResolution> {
  const pathEl = dialog.querySelector<HTMLElement>("[data-conflict-path]");
  const copyBtn = dialog.querySelector<HTMLButtonElement>("[data-conflict-copy]");
  const overwriteBtn = dialog.querySelector<HTMLButtonElement>("[data-conflict-overwrite]");
  const remoteBtn = dialog.querySelector<HTMLButtonElement>("[data-conflict-remote]");
  const cancelBtn = dialog.querySelector<HTMLButtonElement>("[data-conflict-cancel]");
  const diffHost = dialog.querySelector<HTMLElement>("[data-diff-view]");

  if (pathEl) pathEl.textContent = req.filePath;
  if (copyBtn) {
    copyBtn.textContent = `${ADMIN_COPY.studio.conflictSaveCopy} (${req.copySlug})`;
  }
  if (diffHost) {
    renderDiffInto(diffHost, computeLineDiff(req.remoteText, req.localText, 2));
  }

  return new Promise<ConflictResolution>((resolve) => {
    let settled = false;
    const finish = (choice: ConflictResolution) => {
      if (settled) return;
      settled = true;
      copyBtn?.removeEventListener("click", onCopy);
      overwriteBtn?.removeEventListener("click", onOverwrite);
      remoteBtn?.removeEventListener("click", onRemote);
      cancelBtn?.removeEventListener("click", onCancel);
      dialog.removeEventListener("cancel", onCancel);
      if (dialog.open) dialog.close();
      resolve(choice);
    };

    const onCopy = () => finish("copy");
    const onOverwrite = () => finish("overwrite");
    const onRemote = () => finish("remote");
    const onCancel = (e?: Event) => {
      if (e?.type === "cancel") e.preventDefault();
      finish("cancel");
    };

    copyBtn?.addEventListener("click", onCopy);
    overwriteBtn?.addEventListener("click", onOverwrite);
    remoteBtn?.addEventListener("click", onRemote);
    cancelBtn?.addEventListener("click", onCancel);
    dialog.addEventListener("cancel", onCancel);

    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
  });
}

export type UnsavedNavChoice = "save" | "discard" | "stay";

export function openUnsavedNavDialog(
  dialog: HTMLDialogElement
): Promise<UnsavedNavChoice> {
  const saveBtn = dialog.querySelector<HTMLButtonElement>("[data-unsaved-save]");
  const discardBtn = dialog.querySelector<HTMLButtonElement>("[data-unsaved-discard]");
  const stayBtn = dialog.querySelector<HTMLButtonElement>("[data-unsaved-stay]");

  return new Promise<UnsavedNavChoice>((resolve) => {
    let settled = false;
    const finish = (choice: UnsavedNavChoice) => {
      if (settled) return;
      settled = true;
      saveBtn?.removeEventListener("click", onSave);
      discardBtn?.removeEventListener("click", onDiscard);
      stayBtn?.removeEventListener("click", onStay);
      dialog.removeEventListener("cancel", onStay);
      if (dialog.open) dialog.close();
      resolve(choice);
    };

    const onSave = () => finish("save");
    const onDiscard = () => finish("discard");
    const onStay = (e?: Event) => {
      if (e?.type === "cancel") e.preventDefault();
      finish("stay");
    };

    saveBtn?.addEventListener("click", onSave);
    discardBtn?.addEventListener("click", onDiscard);
    stayBtn?.addEventListener("click", onStay);
    dialog.addEventListener("cancel", onStay);

    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
  });
}

/**
 * Intercepts clicks on sidebar/topbar navigation links inside `[data-admin-shell]`
 * when `isDirty()` returns true.
 */
export function installSidebarNavGuard(
  isDirty: () => boolean,
  onIntercept: (href: string) => void | Promise<void>
): () => void {
  const handler = (event: MouseEvent) => {
    if (!isDirty()) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    const target = event.target as HTMLElement | null;
    const anchor = target?.closest<HTMLAnchorElement>("aside a[href], nav a[href], header a[href]");
    if (!anchor) return;
    if (anchor.target === "_blank" || anchor.hasAttribute("download")) return;
    const href = anchor.getAttribute("href");
    if (!href || href.startsWith("#")) return;
    event.preventDefault();
    void onIntercept(anchor.href);
  };

  document.addEventListener("click", handler, true);
  return () => document.removeEventListener("click", handler, true);
}
