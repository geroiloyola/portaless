/**
 * Controller for /admin/flairs: usage counts, quick filter, bulk rename/merge.
 * GitHub Direct: previews affected files, confirms via CommitDialog, commits each file.
 * Node/Cloudflare: degrades cleanly (no bulk endpoint exists).
 */
import type { AdminMode } from "../admin-capabilities";
import { commitTextFile, readGitHubSession } from "../github-direct-commit";
import { ADMIN_LANG_EVENT, adminT } from "./admin-i18n";
import { loadEditorialPosts, type EditorialLoadResult } from "./editorial-data";
import { countFlairs, renameFlairInPosts, type FlairFileChange, type FlairUsage } from "./flairs";
import { applyAdminTranslations, currentAdminLang } from "./lang-controller";
import { openCommitDialog } from "./studio-dialogs";

function normalizeMode(raw: string | undefined): AdminMode {
  return raw === "github" || raw === "cloudflare" || raw === "node" ? raw : "locked";
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
  i18n?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (i18n) node.setAttribute("data-admin-i18n", i18n);
  return node;
}

export function initFlairsView(): void {
  const root = document.querySelector<HTMLElement>("[data-fl-root]");
  if (!root) return;
  const statusEl = root.querySelector<HTMLElement>("[data-fl-status]")!;
  const listEl = root.querySelector<HTMLElement>("[data-fl-list]")!;
  const emptyEl = root.querySelector<HTMLElement>("[data-fl-empty]")!;
  const msgEl = root.querySelector<HTMLElement>("[data-fl-message]")!;
  const form = root.querySelector<HTMLFormElement>("[data-fl-form]")!;
  const formTitle = root.querySelector<HTMLElement>("[data-fl-form-title]")!;
  const input = root.querySelector<HTMLInputElement>("[data-fl-input]")!;
  const cancelBtn = root.querySelector<HTMLButtonElement>("[data-fl-cancel]")!;
  const previewBox = root.querySelector<HTMLElement>("[data-fl-preview-box]")!;
  const previewList = root.querySelector<HTMLElement>("[data-fl-preview]")!;
  const applyBtn = root.querySelector<HTMLButtonElement>("[data-fl-apply]")!;
  const commitDialog = document.querySelector<HTMLDialogElement>("[data-commit-dialog]");

  const t = () => applyAdminTranslations(root, currentAdminLang());
  window.addEventListener(ADMIN_LANG_EVENT, t);

  let mode: AdminMode = "locked";
  let loaded: EditorialLoadResult | null = null;
  let selected: FlairUsage | null = null;
  let pending: FlairFileChange[] = [];

  function message(key: string | null): void {
    msgEl.hidden = !key;
    if (key) {
      msgEl.setAttribute("data-admin-i18n", key);
      msgEl.textContent = adminT(currentAdminLang(), key);
    }
  }

  function closeForm(): void {
    form.hidden = true;
    previewBox.hidden = true;
    previewList.replaceChildren();
    pending = [];
    selected = null;
  }

  function openForm(usage: FlairUsage): void {
    selected = usage;
    pending = [];
    previewBox.hidden = true;
    previewList.replaceChildren();
    formTitle.textContent = usage.name;
    input.value = usage.name;
    form.hidden = false;
    input.focus();
    input.select();
  }

  function renderList(): void {
    const usages = countFlairs(
      (loaded?.files ?? []).map((f) => ({ path: f.path, slug: f.post.slug, raw: f.raw }))
    );
    listEl.replaceChildren();
    for (const u of usages) {
      const li = el("li", "ed-row");
      li.dataset.flair = u.name;
      li.appendChild(el("h2", "ed-row__title", u.name));
      const meta = el("div", "ed-row__meta");
      meta.appendChild(el("strong", "fl-count", String(u.count)));
      meta.appendChild(el("span", "fl-count", "publicaciones", "flairs.count"));
      li.appendChild(meta);

      const articles = el("ul", "fl-articles");
      articles.hidden = true;
      for (const slug of u.slugs) {
        const item = el("li");
        const post = loaded?.posts.find((p) => p.slug === slug);
        item.textContent = post?.title ? `${post.title} (${slug})` : slug;
        articles.appendChild(item);
      }

      const actions = el("div", "ed-row__actions");
      const filter = el("button", "ad-btn", "Ver artículos", "flairs.filter");
      filter.type = "button";
      filter.setAttribute("aria-expanded", "false");
      filter.addEventListener("click", () => {
        articles.hidden = !articles.hidden;
        filter.setAttribute("aria-expanded", articles.hidden ? "false" : "true");
      });
      const rename = el("button", "ad-btn ad-btn--primary", "Renombrar / Fusionar", "flairs.rename");
      rename.type = "button";
      rename.addEventListener("click", () => {
        message(null);
        openForm(u);
      });
      actions.append(filter, rename);
      li.append(actions, articles);
      listEl.appendChild(li);
    }
    statusEl.hidden = true;
    listEl.hidden = usages.length === 0;
    emptyEl.hidden = usages.length > 0;
    t();
  }

  async function load(): Promise<void> {
    statusEl.hidden = false;
    try {
      loaded = await loadEditorialPosts(mode, { base: root!.dataset.base || "/" });
    } catch {
      loaded = null;
    }
    if (mode !== "github") {
      // Node mode: counts only come from the API list (no raw files), rename is unavailable.
      const usages = new Map<string, FlairUsage>();
      for (const p of loaded?.posts ?? []) {
        for (const f of p.flairs) {
          const k = f.toLowerCase();
          const u = usages.get(k) ?? { name: f, count: 0, slugs: [] };
          u.count += 1;
          u.slugs.push(p.slug);
          usages.set(k, u);
        }
      }
      listEl.replaceChildren();
      for (const u of usages.values()) {
        const li = el("li", "ed-row");
        li.dataset.flair = u.name;
        li.appendChild(el("h2", "ed-row__title", u.name));
        const meta = el("div", "ed-row__meta");
        meta.appendChild(el("strong", "fl-count", String(u.count)));
        meta.appendChild(el("span", "fl-count", "publicaciones", "flairs.count"));
        li.appendChild(meta);
        listEl.appendChild(li);
      }
      statusEl.hidden = true;
      listEl.hidden = usages.size === 0;
      emptyEl.hidden = usages.size > 0;
      message("flairs.nodeUnavailable");
      t();
      return;
    }
    renderList();
  }

  cancelBtn.addEventListener("click", closeForm);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!selected || !loaded) return;
    const target = input.value.trim();
    pending = renameFlairInPosts(
      loaded.files.map((f) => ({ path: f.path, slug: f.post.slug, raw: f.raw })),
      selected.name,
      target
    );
    previewList.replaceChildren();
    if (pending.length === 0) {
      previewList.appendChild(el("li", "", "Ningún archivo cambia.", "flairs.none"));
      applyBtn.hidden = true;
    } else {
      applyBtn.hidden = false;
      for (const change of pending) {
        const li = el("li");
        const code = el("code", "", change.path);
        li.append(code, document.createTextNode(` — ${change.before.join(", ")} → ${change.after.join(", ")}`));
        previewList.appendChild(li);
      }
    }
    previewBox.hidden = false;
    t();
  });

  applyBtn.addEventListener("click", async () => {
    const session = readGitHubSession();
    if (!session || !loaded || pending.length === 0 || !selected) return;
    const from = selected.name;
    const to = input.value.trim();
    const before = pending.map((c) => `${c.path}: ${c.before.join(", ")}`).join("\n");
    const after = pending.map((c) => `${c.path}: ${c.after.join(", ")}`).join("\n");
    const message0 = `content(flairs): renombra «${from}» → «${to}» en ${pending.length} archivo(s)`;
    let finalMessage = message0;
    if (commitDialog) {
      const res = await openCommitDialog(commitDialog, {
        repo: session.repo,
        branch: session.branch,
        filePath: `${pending.length} archivo(s) .md`,
        beforeText: before,
        afterText: after,
        initialMessage: message0,
      });
      if (!res.confirmed) return;
      finalMessage = res.message;
    }
    applyBtn.disabled = true;
    try {
      for (const change of pending) {
        const file = loaded.files.find((f) => f.path === change.path);
        await commitTextFile(session, change.path, change.nextRaw, finalMessage, file?.sha);
      }
      closeForm();
      message("flairs.done");
      await load();
    } catch {
      message("view.error");
    } finally {
      applyBtn.disabled = false;
    }
  });

  const shell = root.closest<HTMLElement>("[data-admin-shell]");
  const start = (m: AdminMode) => {
    if (m === "locked" || m === mode) return;
    mode = m;
    void load();
  };
  start(normalizeMode(shell?.dataset.authMode));
  window.addEventListener("portaless:admin-shell-ready", (event) => {
    start(normalizeMode((event as CustomEvent<{ mode?: string } | null>).detail?.mode));
  });
  window.addEventListener("portaless:admin-auth-changed", (event) => {
    const detail = (event as CustomEvent<{ kind?: string } | null>).detail;
    mode = "locked";
    start(detail ? normalizeMode(detail.kind) : "locked");
  });
  t();
}
