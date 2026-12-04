/**
 * Controller for /admin/editorial. DOM built with createElement/textContent only
 * (safe DOM APIs only, zero inline styles). Text is translated through `data-admin-i18n`.
 */
import type { AdminMode } from "../admin-capabilities";
import { deleteFile, readGitHubSession } from "../github-direct-commit";
import { ADMIN_LANG_EVENT } from "./admin-i18n";
import { loadEditorialPosts, type EditorialLoadResult } from "./editorial-data";
import { removeDraft } from "./draft-store";
import { applyAdminTranslations, currentAdminLang } from "./lang-controller";
import {
  buildDraftItems,
  classifyPosts,
  editorHref,
  readLocalPostDrafts,
  type DraftItem,
  type EditorialPost,
} from "./publications-views";

type View = "published" | "drafts" | "scheduled" | "review";
const VIEWS: readonly View[] = ["published", "drafts", "scheduled", "review"];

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

function formatDate(iso: string | null | undefined, withTime = false): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const d = new Date(ts);
  const lang = currentAdminLang();
  return withTime
    ? d.toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" })
    : d.toLocaleDateString(lang, { dateStyle: "medium" });
}

function link(label: string, i18n: string, href: string, cls = "ad-btn", external = false): HTMLAnchorElement {
  const a = el("a", cls, label, i18n);
  a.href = href;
  if (external) {
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  }
  return a;
}

const STATUS_KEY: Record<string, string> = {
  published: "status.published",
  scheduled: "status.scheduled",
  draft: "status.draft",
};
const PROV_KEY: Record<string, string> = { manual: "prov.manual", revisada: "prov.revisada", auto: "prov.auto" };
const PROV_LABEL: Record<string, string> = { manual: "Manual", revisada: "Revisada", auto: "Auto" };
const STATUS_LABEL: Record<string, string> = { published: "Publicada", scheduled: "Programada", draft: "Borrador" };

function badge(kind: string, label: string, i18n: string, extra = ""): HTMLElement {
  return el("span", `ed-badge ed-badge--${kind}${extra}`, label, i18n);
}

function postRow(
  post: EditorialPost,
  view: View,
  base: string,
  statusKind: "published" | "scheduled" | "draft"
): HTMLLIElement {
  const li = el("li", "ed-row");
  li.dataset.edSlug = post.slug;
  li.appendChild(el("h2", "ed-row__title", post.title));

  const badges = el("div", "ed-row__badges");
  badges.appendChild(badge(statusKind, STATUS_LABEL[statusKind], STATUS_KEY[statusKind]));
  const prov = post.provenanceType ?? "manual";
  badges.appendChild(badge(prov, PROV_LABEL[prov], PROV_KEY[prov]));
  if (post.apwcVersion) badges.appendChild(el("span", "ed-badge", `APWC v${post.apwcVersion}`));
  li.appendChild(badges);

  const meta = el("div", "ed-row__meta");
  if (view === "scheduled") {
    meta.appendChild(el("span", "", "", "meta.scheduledFor"));
    meta.appendChild(el("strong", "", formatDate(post.publishAt, true)));
  } else {
    meta.appendChild(el("span", "", "", "meta.date"));
    meta.appendChild(el("span", "", formatDate(post.pubDate)));
  }
  for (const f of post.flairs) meta.appendChild(el("span", "ed-flair", f));
  li.appendChild(meta);

  if (view === "review") {
    const agentLine = el("div", "ed-row__meta");
    agentLine.appendChild(el("span", "", "Agente", "meta.agent"));
    agentLine.appendChild(el("strong", "", post.agent ?? "—"));
    if (post.agentRuntime) agentLine.appendChild(el("code", "", post.agentRuntime));
    li.appendChild(agentLine);
  }

  const actions = el("div", "ed-row__actions");
  if (view === "review") {
    actions.appendChild(
      link("Revisar y corregir", "action.review", editorHref(base, { slug: post.slug, review: true }), "ad-btn ad-btn--primary")
    );
  } else {
    actions.appendChild(link("Editar", "action.edit", editorHref(base, { slug: post.slug }), "ad-btn ad-btn--primary"));
  }
  if (statusKind !== "draft") {
    actions.appendChild(link("Ver en vivo", "action.viewLive", `${base}/blog/${encodeURIComponent(post.slug)}/`, "ad-btn", true));
  }
  li.appendChild(actions);
  return li;
}

export function initEditorialViews(): void {
  const root = document.querySelector<HTMLElement>("[data-ed-root]");
  if (!root) return;
  const rawBase = root.dataset.base || "/";
  const base = rawBase.endsWith("/") ? rawBase.slice(0, -1) : rawBase;
  const param = new URLSearchParams(window.location.search).get("view");
  const view: View = (VIEWS as readonly string[]).includes(param ?? "") ? (param as View) : "published";

  const titleEl = root.querySelector<HTMLElement>("[data-ed-title]")!;
  const descEl = root.querySelector<HTMLElement>("[data-ed-desc]")!;
  titleEl.setAttribute("data-admin-i18n", `view.${view}.title`);
  descEl.setAttribute("data-admin-i18n", `view.${view}.desc`);
  const statusEl = root.querySelector<HTMLElement>("[data-ed-status]")!;
  const listEl = root.querySelector<HTMLElement>("[data-ed-list]")!;
  const emptyEl = root.querySelector<HTMLElement>("[data-ed-empty]")!;
  const errorEl = root.querySelector<HTMLElement>("[data-ed-error]")!;
  const dialog = root.querySelector<HTMLDialogElement>("[data-ed-confirm]")!;
  const dialogText = dialog.querySelector<HTMLElement>("[data-ed-confirm-text]")!;
  const okBtn = dialog.querySelector<HTMLButtonElement>("[data-ed-confirm-ok]")!;
  const cancelBtn = dialog.querySelector<HTMLButtonElement>("[data-ed-confirm-cancel]")!;

  const t = () => applyAdminTranslations(root, currentAdminLang());
  window.addEventListener(ADMIN_LANG_EVENT, t);

  function showState(kind: "list" | "empty" | "error" | "connect"): void {
    statusEl.hidden = true;
    listEl.hidden = kind !== "list";
    emptyEl.hidden = kind !== "empty";
    errorEl.hidden = kind !== "error" && kind !== "connect";
    if (kind === "empty") emptyEl.setAttribute("data-admin-i18n", `empty.${view}`);
    if (kind === "error") errorEl.setAttribute("data-admin-i18n", "view.error");
    if (kind === "connect") errorEl.setAttribute("data-admin-i18n", "view.connect");
    t();
  }

  function confirmDialog(key: string, confirmKey: string): Promise<boolean> {
    dialogText.setAttribute("data-admin-i18n", key);
    okBtn.setAttribute("data-admin-i18n", confirmKey);
    t();
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        okBtn.removeEventListener("click", onOk);
        cancelBtn.removeEventListener("click", onCancel);
        dialog.removeEventListener("cancel", onCancel);
        if (dialog.open) dialog.close();
        resolve(ok);
      };
      const onOk = () => done(true);
      const onCancel = (e?: Event) => {
        e?.preventDefault();
        done(false);
      };
      okBtn.addEventListener("click", onOk);
      cancelBtn.addEventListener("click", onCancel);
      dialog.addEventListener("cancel", onCancel);
      dialog.showModal();
    });
  }

  let loaded: EditorialLoadResult | null = null;
  let mode: AdminMode = "locked";

  function draftRow(item: DraftItem): HTMLLIElement {
    const li = el("li", "ed-row");
    li.dataset.edSlug = item.slug;
    li.appendChild(el("h2", "ed-row__title", item.title));
    const badges = el("div", "ed-row__badges");
    badges.appendChild(badge("draft", "Borrador", "status.draft"));
    if (item.source === "local") badges.appendChild(badge("local", "Local sin sincronizar", "status.localDraft"));
    li.appendChild(badges);
    const meta = el("div", "ed-row__meta");
    meta.appendChild(el("span", "", "Fecha", "meta.date"));
    meta.appendChild(el("span", "", formatDate(item.updatedAt, true)));
    li.appendChild(meta);

    const actions = el("div", "ed-row__actions");
    actions.appendChild(
      link(
        "Continuar",
        "action.continue",
        editorHref(base, { slug: item.slug, draftKey: item.localKey ?? undefined }),
        "ad-btn ad-btn--primary"
      )
    );
    const discard = el(
      "button",
      "ad-btn",
      item.source === "local" ? "Descartar" : "Eliminar",
      item.source === "local" ? "action.discard" : "action.delete"
    );
    discard.type = "button";
    discard.addEventListener("click", async () => {
      if (!(await confirmDialog("confirm.discard", "action.confirmDiscard"))) return;
      try {
        if (item.localKey) removeDraft(item.localKey);
        if (item.source === "repo" || (item.inRepo && !item.localKey)) {
          const session = readGitHubSession();
          const file = loaded?.files.find((f) => f.post.slug === item.slug);
          if (mode === "github" && session && file) {
            await deleteFile(session, file.path, `chore(publications): delete ${item.slug}`, file.sha);
          } else if (mode !== "github" && item.source === "repo") {
            const res = await fetch(`${base}/admin/api/publications/${encodeURIComponent(item.slug)}`, {
              method: "DELETE",
              credentials: "same-origin",
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
          }
        }
      } catch {
        showState("error");
        return;
      }
      await render();
    });
    actions.appendChild(discard);
    li.appendChild(actions);
    return li;
  }

  async function render(): Promise<void> {
    statusEl.hidden = false;
    try {
      loaded = await loadEditorialPosts(mode, { base: rawBase });
    } catch {
      showState("error");
      return;
    }
    const locals = readLocalPostDrafts(window.localStorage);
    if (loaded.unavailable && view !== "drafts") {
      showState("connect");
      return;
    }
    const views = classifyPosts(loaded.posts);
    listEl.replaceChildren();
    if (view === "published") {
      for (const p of views.published) listEl.appendChild(postRow(p, view, base, "published"));
    } else if (view === "scheduled") {
      for (const p of views.scheduled) listEl.appendChild(postRow(p, view, base, "scheduled"));
    } else if (view === "review") {
      for (const p of views.review) {
        const kind = views.scheduled.includes(p) ? "scheduled" : "published";
        listEl.appendChild(postRow(p, view, base, kind));
      }
    } else {
      const items = buildDraftItems(views.repoDrafts, locals, loaded.posts.map((p) => p.slug));
      for (const item of items) listEl.appendChild(draftRow(item));
    }
    showState(listEl.children.length > 0 ? "list" : "empty");
  }

  const shell = root.closest<HTMLElement>("[data-admin-shell]");
  const start = (m: AdminMode) => {
    if (m === "locked" || m === mode) return;
    mode = m;
    void render();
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
