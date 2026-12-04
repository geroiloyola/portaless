import type { AdminMode } from "../admin-capabilities";
import { adminRuntime } from "../admin-runtime";
import { ADMIN_COPY } from "./copy.es";
import { loadDeskData, type DeskData, type DeskItem } from "./desk-data";
import { initDeskNodeDetails } from "./desk-node";
import { formatRelativeTime } from "./relative-time";

function normalizeMode(raw: string | undefined): AdminMode {
  if (raw === "github" || raw === "cloudflare" || raw === "node") return raw;
  return "locked";
}

function greetingByHour(date: Date = new Date()): string {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return ADMIN_COPY.desk.greetingMorning;
  if (hour >= 12 && hour < 20) return ADMIN_COPY.desk.greetingAfternoon;
  return ADMIN_COPY.desk.greetingEvening;
}

function statusLabel(item: DeskItem): string {
  if (item.localDraft) return ADMIN_COPY.desk.localDraftBadge;
  if (item.status === "draft") return ADMIN_COPY.desk.statusDraft;
  if (item.status === "scheduled") return ADMIN_COPY.desk.statusScheduled;
  if (item.status === "private") return ADMIN_COPY.desk.statusPrivate;
  return ADMIN_COPY.desk.statusPublished;
}

function setMetric(el: HTMLElement | null, value: number | string | null): void {
  if (!el) return;
  if (value === null || value === "") {
    el.textContent = "—";
    el.setAttribute("aria-label", ADMIN_COPY.desk.pulse.noData);
    return;
  }
  el.textContent = String(value);
  el.removeAttribute("aria-label");
}

function renderContinueRow(item: DeskItem): HTMLAnchorElement {
  const link = document.createElement("a");
  link.href = item.href;
  link.className = item.localDraft
    ? "ad-continue-row ad-continue-row--local"
    : "ad-continue-row";

  const title = document.createElement("span");
  title.className = "ad-continue-title";
  title.textContent = item.title;

  const kind = document.createElement("span");
  kind.className = "ad-continue-kind";
  kind.textContent =
    item.kind === "page" ? ADMIN_COPY.desk.kindPage : ADMIN_COPY.desk.kindPublication;

  const prov = document.createElement("span");
  prov.className = `ad-prov-chip ad-prov-chip--${item.provenance}`;
  prov.setAttribute("data-ad-provenance", item.provenance);
  prov.textContent = ADMIN_COPY.provenance[item.provenance];

  const status = document.createElement("span");
  status.className = item.localDraft
    ? "ad-continue-status ad-continue-status--local"
    : item.status === "published"
      ? "ad-continue-status ad-continue-status--published"
      : "ad-continue-status";
  status.textContent = statusLabel(item);

  const time = document.createElement("span");
  time.className = "ad-continue-time";
  const rel = formatRelativeTime(item.updatedAt);
  time.textContent = rel || "—";
  if (!rel) time.setAttribute("aria-label", ADMIN_COPY.desk.pulse.noData);

  link.appendChild(title);
  link.appendChild(kind);
  link.appendChild(prov);
  link.appendChild(status);
  link.appendChild(time);
  return link;
}

function renderDeskData(root: HTMLElement, mode: AdminMode, data: DeskData): void {
  const pubEl = root.querySelector<HTMLElement>("[data-pulse-publications]");
  const draftsEl = root.querySelector<HTMLElement>("[data-pulse-drafts]");
  const pagesEl = root.querySelector<HTMLElement>("[data-pulse-pages]");
  const lastEl = root.querySelector<HTMLElement>("[data-pulse-last]");

  setMetric(pubEl, data.pulse.publications);
  setMetric(draftsEl, data.pulse.drafts);
  setMetric(pagesEl, data.pulse.pages);
  const relLast = formatRelativeTime(data.pulse.lastPublishedAt);
  setMetric(lastEl, relLast || null);

  const listEl = root.querySelector<HTMLElement>("[data-desk-recent-list]");
  const emptyEl = root.querySelector<HTMLElement>("[data-desk-empty]");
  const errorEl = root.querySelector<HTMLElement>("[data-desk-error]");

  if (errorEl) errorEl.hidden = true;
  if (listEl) {
    listEl.replaceChildren();
    if (data.recent.length > 0) {
      for (const item of data.recent) {
        listEl.appendChild(renderContinueRow(item));
      }
      listEl.hidden = false;
      if (emptyEl) emptyEl.hidden = true;
      root.dataset.deskState = "ready";
    } else {
      listEl.hidden = true;
      if (emptyEl) emptyEl.hidden = false;
      root.dataset.deskState = "empty";
    }
  }

  const draftsLink = root.querySelector<HTMLElement>("[data-desk-drafts-link]");
  if (draftsLink) {
    draftsLink.hidden = !(data.localDraftCount > 0);
    const countEl = draftsLink.querySelector<HTMLElement>("[data-desk-drafts-count]");
    if (countEl) countEl.textContent = `(${data.localDraftCount})`;
  }

  // Onboarding visibility
  const onboardingEl = root.querySelector<HTMLElement>("[data-desk-onboarding]");
  const progressEl = root.querySelector<HTMLElement>("[data-desk-onboarding-progress]");
  if (onboardingEl) {
    const isComplete = data.onboarding.done >= data.onboarding.total;
    onboardingEl.hidden = isComplete;
    if (progressEl) {
      progressEl.textContent = `${data.onboarding.done}/${data.onboarding.total}`;
    }
    for (let i = 1; i <= data.onboarding.total; i += 1) {
      const stepEl = onboardingEl.querySelector<HTMLElement>(`[data-desk-step="${i}"]`);
      if (stepEl) stepEl.dataset.done = i <= data.onboarding.done ? "true" : "false";
    }
  }

  // VersionLine copy
  const versionText = root.querySelector<HTMLElement>("[data-desk-version-text]");
  if (versionText) {
    if (mode === "github") {
      versionText.textContent = `Portaless v${data.version.current} · ${ADMIN_COPY.desk.versionGitHubHint}`;
    } else if (data.version.latest && data.version.latest !== data.version.current) {
      versionText.textContent = `Portaless v${data.version.current} · ${ADMIN_COPY.desk.versionNewAvailable} (v${data.version.latest})`;
    } else {
      versionText.textContent = `Portaless v${data.version.current} · ${ADMIN_COPY.desk.versionUpToDate}`;
    }
  }
}

export function initEditorialDesk(): void {
  const root = document.querySelector<HTMLElement>("[data-desk-root]");
  if (!root || root.dataset.deskBound === "1") return;
  root.dataset.deskBound = "1";

  const base = root.dataset.base || "/";
  const currentVersion = root.dataset.version || "0.5.2";

  // 1. Greeting by local hour + optional display name/role from runtime
  const greetingEl = root.querySelector<HTMLElement>("[data-desk-greeting]");
  const roleBadge = document.getElementById("admin-role-badge");
  const baseGreeting = greetingByHour();
  if (greetingEl) greetingEl.textContent = `${baseGreeting}.`;

  void adminRuntime()
    .then((data) => {
      if (greetingEl && data?.id && typeof data.id === "string" && !data.id.includes("@")) {
        const cleanName = data.id.trim();
        if (cleanName && cleanName.length <= 32) {
          greetingEl.textContent = `${baseGreeting}, ${cleanName}.`;
        }
      }
      if (roleBadge && data?.role) {
        const labels: Record<string, string> = {
          admin: "Rol: Admin",
          editor: "Rol: Editor",
          author: "Rol: Autor",
          viewer: "Rol: Lector",
        };
        roleBadge.textContent = labels[data.role] || `Rol: ${data.role}`;
        roleBadge.hidden = false;
      }
    })
    .catch(() => {});

  let lastLoadedMode: AdminMode | null = null;

  async function refreshForMode(mode: AdminMode): Promise<void> {
    if (mode === "locked") {
      lastLoadedMode = "locked";
      root!.dataset.deskState = "loading";
      return;
    }
    if (lastLoadedMode === mode) return;
    lastLoadedMode = mode;
    root!.dataset.deskState = "loading";

    initDeskNodeDetails(mode);

    try {
      const data = await loadDeskData(mode, { base, currentVersion });
      renderDeskData(root!, mode, data);
    } catch {
      const listEl = root!.querySelector<HTMLElement>("[data-desk-recent-list]");
      const emptyEl = root!.querySelector<HTMLElement>("[data-desk-empty]");
      const errorEl = root!.querySelector<HTMLElement>("[data-desk-error]");
      if (listEl) listEl.hidden = true;
      if (emptyEl) emptyEl.hidden = true;
      if (errorEl) errorEl.hidden = false;
      root!.dataset.deskState = "empty";
    }
  }

  // Check current shell state immediately (in case shell-controller already fired ready)
  const shell = root.closest<HTMLElement>("[data-admin-shell]");
  const initialMode = normalizeMode(shell?.dataset.authMode);
  if (initialMode !== "locked") {
    void refreshForMode(initialMode);
  }

  window.addEventListener("portaless:admin-shell-ready", (event) => {
    const detail = (event as CustomEvent<{ mode?: string } | null>).detail;
    const mode = normalizeMode(detail?.mode);
    if (mode !== "locked") void refreshForMode(mode);
  });

  window.addEventListener("portaless:admin-auth-changed", (event) => {
    const detail = (event as CustomEvent<{ kind?: string } | null>).detail;
    const mode = detail ? normalizeMode(detail.kind) : "locked";
    lastLoadedMode = null;
    void refreshForMode(mode);
  });
}
