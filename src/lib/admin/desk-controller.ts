/**
 * Controller for the Executive Editorial Desk (/admin/).
 * Safe DOM updates only (createElement/textContent/attributes, zero inline styles).
 */
import type { AdminMode } from "../admin-capabilities";
import { adminRuntime } from "../admin-runtime";
import { ADMIN_LANG_EVENT, adminT } from "./admin-i18n";
import {
  buildApwcSearchIndex,
  extractAvailableChannels,
  filterApwcSearch,
  type ApwcSearchFilters,
  type ApwcSearchRecord,
} from "./apwc-search";
import { ADMIN_COPY } from "./copy.es";
import { loadDeskData, type DeskData, type DeskItem } from "./desk-data";
import {
  compareSemver,
  computeDeskMetrics,
  readOnboardingDismissed,
  writeOnboardingDismissed,
  type DeskMetrics,
} from "./desk-metrics";
import { initDeskNodeDetails } from "./desk-node";
import { applyAdminTranslations, currentAdminLang } from "./lang-controller";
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
  } else {
    el.textContent = String(value);
    el.removeAttribute("aria-label");
  }
}

function renderContinueRow(item: DeskItem): HTMLAnchorElement {
  const link = document.createElement("a");
  link.href = item.href;
  link.className = item.localDraft
    ? "ad-continue-row ad-continue-row--draft"
    : "ad-continue-row";

  const main = document.createElement("span");
  main.className = "ad-continue-main";

  const title = document.createElement("span");
  title.className = "ad-continue-title";
  title.textContent = item.title;

  const meta = document.createElement("span");
  meta.className = "ad-continue-meta";

  const kind = document.createElement("span");
  kind.className = "ad-chip";
  kind.setAttribute("data-admin-tier", "pro");
  kind.textContent =
    item.kind === "page" ? ADMIN_COPY.desk.kindPage : ADMIN_COPY.desk.kindPublication;

  const status = document.createElement("span");
  status.className = item.localDraft
    ? "ad-chip ad-chip--warn"
    : item.status === "published"
      ? "ad-chip ad-chip--ok"
      : "ad-chip";
  status.textContent = statusLabel(item);

  meta.appendChild(kind);
  meta.appendChild(status);
  main.appendChild(title);
  main.appendChild(meta);

  const time = document.createElement("span");
  time.className = "ad-continue-time";
  time.textContent = formatRelativeTime(item.updatedAt);

  link.appendChild(main);
  link.appendChild(time);
  return link;
}

function createResultItem(record: ApwcSearchRecord): HTMLLIElement {
  const lang = currentAdminLang();
  const li = document.createElement("li");
  li.className = "ad-exec-result";
  li.dataset.resultId = record.id;

  const title = document.createElement("p");
  title.className = "ad-exec-result__title";
  title.textContent = record.title;
  li.appendChild(title);

  const meta = document.createElement("div");
  meta.className = "ad-exec-result__meta";

  const typeChip = document.createElement("span");
  typeChip.className = "ad-chip";
  typeChip.setAttribute("data-admin-tier", "pro");
  const typeKey = record.kind === "page" ? "search.type.page" : "search.type.publication";
  typeChip.setAttribute("data-admin-i18n", typeKey);
  typeChip.textContent = adminT(lang, typeKey);
  meta.appendChild(typeChip);

  const provChip = document.createElement("span");
  provChip.className = "ad-chip";
  provChip.setAttribute("data-admin-tier", "pro");
  const provKey = `prov.${record.authorship}`;
  provChip.setAttribute("data-admin-i18n", provKey);
  provChip.textContent = adminT(lang, provKey);
  meta.appendChild(provChip);

  if (record.apwcVersion) {
    const vChip = document.createElement("span");
    vChip.className = "ad-chip";
    vChip.setAttribute("data-admin-tier", "pro");
    vChip.textContent = `APWC v${record.apwcVersion}`;
    meta.appendChild(vChip);
  }
  if (record.agentLabels.length > 0) {
    const aSpan = document.createElement("span");
    aSpan.setAttribute("data-admin-tier", "pro");
    aSpan.textContent = record.agentLabels.join(", ");
    meta.appendChild(aSpan);
  }
  if (record.pubDate) {
    const dSpan = document.createElement("span");
    const ts = Date.parse(record.pubDate);
    dSpan.textContent = Number.isFinite(ts)
      ? new Date(ts).toLocaleDateString(lang, { dateStyle: "medium" })
      : record.pubDate;
    meta.appendChild(dSpan);
  }
  li.appendChild(meta);

  const actions = document.createElement("div");
  actions.className = "ad-exec-result__actions";

  const editLink = document.createElement("a");
  editLink.className = "ad-btn ad-btn--primary";
  editLink.href = record.href;
  editLink.setAttribute("data-admin-i18n", "action.edit");
  editLink.textContent = adminT(lang, "action.edit");
  actions.appendChild(editLink);

  if (record.status !== "draft") {
    const liveLink = document.createElement("a");
    liveLink.className = "ad-btn ad-btn--ghost";
    liveLink.href = record.liveHref;
    liveLink.target = "_blank";
    liveLink.rel = "noopener noreferrer";
    liveLink.setAttribute("data-admin-i18n", "action.viewLive");
    liveLink.textContent = adminT(lang, "action.viewLive");
    actions.appendChild(liveLink);
  }

  li.appendChild(actions);
  return li;
}

function applyOnboardingUi(root: HTMLElement, metrics: DeskMetrics): void {
  const onboardingEl = root.querySelector<HTMLElement>("[data-desk-onboarding]");
  const restoreEl = root.querySelector<HTMLElement>("[data-desk-onboarding-restore]");
  const progressEl = root.querySelector<HTMLElement>("[data-desk-onboarding-progress]");
  const hideBtn = root.querySelector<HTMLButtonElement>("[data-desk-onboarding-hide]");
  const noteEl = root.querySelector<HTMLElement>("[data-desk-onboarding-note]");
  const ob = metrics.onboarding;

  if (onboardingEl) {
    onboardingEl.dataset.completed = ob.completed ? "true" : "false";
    onboardingEl.hidden = !(ob.showProminent || ob.showCompletedFooter);
    if (progressEl) {
      progressEl.textContent = `${ob.stepsDone}/${ob.totalSteps}`;
    }
    if (hideBtn) hideBtn.hidden = !ob.completed;
    if (noteEl) noteEl.hidden = !ob.completed;
    for (let i = 1; i <= ob.totalSteps; i += 1) {
      const stepEl = onboardingEl.querySelector<HTMLElement>(`[data-desk-step="${i}"]`);
      if (stepEl) stepEl.dataset.done = i <= ob.stepsDone ? "true" : "false";
    }
  }
  if (restoreEl) {
    restoreEl.hidden = !ob.showRestoreLink;
  }
}

export function initEditorialDesk(): void {
  const root = document.querySelector<HTMLElement>("[data-desk-root]");
  if (!root || root.dataset.deskBound === "1") return;
  root.dataset.deskBound = "1";

  const base = root.dataset.base || "/";
  const currentVersion = root.dataset.version || "0.7.11";

  const greetingEl = root.querySelector<HTMLElement>("[data-desk-greeting]");
  if (greetingEl) greetingEl.textContent = `${greetingByHour()}.`;

  let currentUserLabel = "";
  let currentMode: AdminMode = "locked";
  let lastData: DeskData | null = null;
  let searchIndex: ApwcSearchRecord[] = [];
  let activeFilters: ApwcSearchFilters = {
    query: "",
    type: "all",
    authorship: "all",
    channel: "all",
    lang: "all",
  };

  const searchInput = root.querySelector<HTMLInputElement>("[data-desk-search-input]");
  const searchClear = root.querySelector<HTMLButtonElement>("[data-desk-search-clear]");
  const searchResultsBox = root.querySelector<HTMLElement>("[data-desk-search-results]");
  const searchCountEl = root.querySelector<HTMLElement>("[data-desk-search-count]");
  const searchListEl = root.querySelector<HTMLElement>("[data-desk-search-list]");
  const searchEmptyEl = root.querySelector<HTMLElement>("[data-desk-search-empty]");
  const channelGroupEl = root.querySelector<HTMLElement>("[data-desk-channel-group]");

  function hasActiveSearch(): boolean {
    return Boolean(
      (activeFilters.query && activeFilters.query.trim()) ||
        (activeFilters.type && activeFilters.type !== "all") ||
        (activeFilters.authorship && activeFilters.authorship !== "all") ||
        (activeFilters.channel && activeFilters.channel !== "all") ||
        (activeFilters.lang && activeFilters.lang !== "all")
    );
  }

  function renderSearchResults(): void {
    const active = hasActiveSearch();
    if (searchClear) searchClear.hidden = !active;
    if (!searchResultsBox || !searchListEl || !searchEmptyEl || !searchCountEl) return;
    if (!active) {
      searchResultsBox.hidden = true;
      searchListEl.replaceChildren();
      return;
    }
    const matches = filterApwcSearch(searchIndex, activeFilters);
    searchListEl.replaceChildren();
    for (const r of matches) searchListEl.appendChild(createResultItem(r));
    searchResultsBox.hidden = false;
    searchEmptyEl.hidden = matches.length > 0;
    searchCountEl.textContent = `${matches.length} ${adminT(currentAdminLang(), "search.results")}`;
  }

  function syncFilterChips(): void {
    for (const btn of root!.querySelectorAll<HTMLButtonElement>("[data-filter-group]")) {
      const grp = btn.dataset.filterGroup as keyof ApwcSearchFilters;
      const val = btn.dataset.filterValue || "all";
      const cur = (activeFilters[grp] as string) || "all";
      btn.setAttribute("aria-pressed", cur === val ? "true" : "false");
    }
  }

  function bindFilterChip(btn: HTMLButtonElement): void {
    if (btn.dataset.chipBound === "1") return;
    btn.dataset.chipBound = "1";
    btn.addEventListener("click", () => {
      const grp = btn.dataset.filterGroup as keyof ApwcSearchFilters;
      const val = btn.dataset.filterValue || "all";
      activeFilters = { ...activeFilters, [grp]: val };
      syncFilterChips();
      renderSearchResults();
    });
  }

  for (const btn of root.querySelectorAll<HTMLButtonElement>("[data-filter-group]")) {
    bindFilterChip(btn);
  }

  searchInput?.addEventListener("input", () => {
    activeFilters = { ...activeFilters, query: searchInput.value };
    renderSearchResults();
  });

  searchClear?.addEventListener("click", () => {
    activeFilters = { query: "", type: "all", authorship: "all", channel: "all", lang: "all" };
    if (searchInput) searchInput.value = "";
    syncFilterChips();
    renderSearchResults();
  });

  function syncDynamicChannels(): void {
    if (!channelGroupEl) return;
    const channels = extractAvailableChannels(searchIndex);
    const existing = new Set(
      Array.from(channelGroupEl.querySelectorAll<HTMLButtonElement>("[data-filter-value]")).map(
        (b) => b.dataset.filterValue || ""
      )
    );
    for (const ch of channels) {
      if (existing.has(ch)) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ad-filter-chip";
      btn.dataset.filterGroup = "channel";
      btn.dataset.filterValue = ch;
      btn.setAttribute("aria-pressed", "false");
      const key = `search.channel.${ch}`;
      btn.setAttribute("data-admin-i18n", key);
      btn.textContent = adminT(currentAdminLang(), key);
      channelGroupEl.appendChild(btn);
      bindFilterChip(btn);
    }
  }

  function renderExecutive(mode: AdminMode, data: DeskData): void {
    const metrics = computeDeskMetrics(searchIndex, {
      localDraftCount: data.localDraftCount,
      connected: mode !== "locked",
      onboardingDismissed: readOnboardingDismissed(window.localStorage),
    });

    // Totals card: use real catalog counts when available, else fallback to pulse (honest "—")
    const hasCatalog = data.catalog.length > 0 || data.pulse.publications !== null;
    setMetric(
      root!.querySelector("[data-exec-published]"),
      hasCatalog ? metrics.totals.publishedPublications : data.pulse.publications
    );
    setMetric(
      root!.querySelector("[data-exec-pages]"),
      hasCatalog ? metrics.totals.publishedPages : data.pulse.pages
    );
    setMetric(
      root!.querySelector("[data-exec-drafts]"),
      hasCatalog || data.localDraftCount > 0 ? metrics.totals.drafts : data.pulse.drafts
    );
    setMetric(root!.querySelector("[data-exec-scheduled]"), hasCatalog ? metrics.totals.scheduled : null);
    setMetric(root!.querySelector("[data-exec-review]"), hasCatalog ? metrics.totals.reviewQueue : null);

    // Authorship & agents card
    setMetric(root!.querySelector("[data-exec-human]"), hasCatalog ? metrics.authorship.human : null);
    setMetric(root!.querySelector("[data-exec-auto]"), hasCatalog ? metrics.authorship.auto : null);
    const agentsHost = root!.querySelector<HTMLElement>("[data-exec-agents]");
    const noAgentsEl = root!.querySelector<HTMLElement>("[data-exec-no-agents]");
    if (agentsHost) {
      agentsHost.replaceChildren();
      for (const agent of metrics.authorship.agents) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "ad-exec-agent-chip";
        chip.dataset.agentQuery = agent.query;
        chip.textContent = `${agent.label} · ${agent.count}`;
        chip.addEventListener("click", () => {
          activeFilters = { ...activeFilters, query: agent.query };
          if (searchInput) {
            searchInput.value = agent.query;
            searchInput.focus();
          }
          renderSearchResults();
        });
        agentsHost.appendChild(chip);
      }
      if (noAgentsEl) noAgentsEl.hidden = metrics.authorship.agents.length > 0;
    }

    // Recent published (up to 5)
    const recentBox = root!.querySelector<HTMLElement>("[data-desk-recent-published]");
    const recentList = root!.querySelector<HTMLElement>("[data-exec-recent-list]");
    if (recentBox && recentList) {
      recentList.replaceChildren();
      for (const r of metrics.recentPublished) recentList.appendChild(createResultItem(r));
      recentBox.hidden = metrics.recentPublished.length === 0;
    }

    // Session & Core health card
    const sessionEl = root!.querySelector<HTMLElement>("[data-exec-session]");
    if (sessionEl) {
      if (mode === "github" && data.sessionInfo.repo) {
        sessionEl.textContent = `${data.sessionInfo.repo} (${data.sessionInfo.branch || "main"})`;
      } else if (currentUserLabel) {
        sessionEl.textContent = currentUserLabel;
      } else {
        sessionEl.textContent = mode === "github" ? "GitHub Direct" : mode === "locked" ? "—" : "Nodo";
      }
    }
    const coreVerEl = root!.querySelector<HTMLElement>("[data-exec-core-version]");
    if (coreVerEl) coreVerEl.textContent = `v${data.version.current}`;
    const coreStatusEl = root!.querySelector<HTMLElement>("[data-exec-core-status]");
    if (coreStatusEl) {
      const hasUpdate = Boolean(data.version.latest && compareSemver(data.version.current, data.version.latest) > 0);
      const key = hasUpdate ? "desk.health.updateAvailable" : "desk.health.upToDate";
      coreStatusEl.setAttribute("data-admin-i18n", key);
      coreStatusEl.textContent = adminT(currentAdminLang(), key);
    }

    // Traffic & community card (honest in static mode, zero 404s)
    const commStaticEl = root!.querySelector<HTMLElement>("[data-exec-community-static]");
    const commMetricsEl = root!.querySelector<HTMLElement>("[data-exec-community-metrics]");
    if (commStaticEl && commMetricsEl) {
      commStaticEl.hidden = data.community.available;
      commMetricsEl.hidden = !data.community.available;
      if (data.community.available) {
        setMetric(root!.querySelector("[data-exec-visits]"), data.community.visits);
        setMetric(root!.querySelector("[data-exec-subscribers]"), data.community.subscribers);
        setMetric(root!.querySelector("[data-exec-ratings]"), data.community.ratings);
      }
    }

    applyOnboardingUi(root!, metrics);
    applyAdminTranslations(root!, currentAdminLang());
  }

  function renderDeskData(mode: AdminMode, data: DeskData): void {
    lastData = data;
    searchIndex = buildApwcSearchIndex(data.catalog);
    syncDynamicChannels();

    setMetric(root!.querySelector<HTMLElement>("[data-pulse-publications]"), data.pulse.publications);
    setMetric(root!.querySelector<HTMLElement>("[data-pulse-drafts]"), data.pulse.drafts);
    setMetric(root!.querySelector<HTMLElement>("[data-pulse-pages]"), data.pulse.pages);
    const relLast = formatRelativeTime(data.pulse.lastPublishedAt);
    setMetric(root!.querySelector<HTMLElement>("[data-pulse-last]"), relLast || null);

    const listEl = root!.querySelector<HTMLElement>("[data-desk-recent-list]");
    const emptyEl = root!.querySelector<HTMLElement>("[data-desk-empty]");
    const errorEl = root!.querySelector<HTMLElement>("[data-desk-error]");

    if (errorEl) errorEl.hidden = true;
    if (listEl) {
      listEl.replaceChildren();
      if (data.recent.length > 0) {
        for (const item of data.recent) listEl.appendChild(renderContinueRow(item));
        listEl.hidden = false;
        if (emptyEl) emptyEl.hidden = true;
        root!.dataset.deskState = "ready";
      } else {
        listEl.hidden = true;
        if (emptyEl) emptyEl.hidden = false;
        root!.dataset.deskState = "empty";
      }
    }

    const draftsLink = root!.querySelector<HTMLElement>("[data-desk-drafts-link]");
    if (draftsLink) {
      draftsLink.hidden = !(data.localDraftCount > 0);
      const countEl = draftsLink.querySelector<HTMLElement>("[data-desk-drafts-count]");
      if (countEl) countEl.textContent = `(${data.localDraftCount})`;
    }

    const versionText = root!.querySelector<HTMLElement>("[data-desk-version-text]");
    if (versionText) {
      if (mode === "github") {
        versionText.textContent = `Portaless v${data.version.current} · ${ADMIN_COPY.desk.versionGitHubHint}`;
      } else if (data.version.latest && data.version.latest !== data.version.current) {
        versionText.textContent = `Portaless v${data.version.current} · ${ADMIN_COPY.desk.versionAvailablePrefix} v${data.version.latest}`;
      } else {
        versionText.textContent = `Portaless v${data.version.current} · ${ADMIN_COPY.desk.versionUpToDate}`;
      }
    }

    renderExecutive(mode, data);
    renderSearchResults();
  }

  // Smart onboarding hide / show handlers
  const hideBtn = root.querySelector<HTMLButtonElement>("[data-desk-onboarding-hide]");
  const showBtn = root.querySelector<HTMLButtonElement>("[data-desk-onboarding-show]");
  hideBtn?.addEventListener("click", () => {
    writeOnboardingDismissed(window.localStorage, true);
    if (lastData) renderExecutive(currentMode, lastData);
  });
  showBtn?.addEventListener("click", () => {
    writeOnboardingDismissed(window.localStorage, false);
    if (lastData) renderExecutive(currentMode, lastData);
  });

  window.addEventListener(ADMIN_LANG_EVENT, () => {
    applyAdminTranslations(root, currentAdminLang());
    if (lastData) renderExecutive(currentMode, lastData);
    renderSearchResults();
  });

  // Personalize greeting with user name & role in Node/Cloudflare mode (never throws in static mode)
  const roleBadge = document.getElementById("admin-role-badge");
  adminRuntime()
    .then((runtime) => {
      if (!runtime || runtime.mode === "github-direct") return null;
      return fetch(`${base}admin/api/me`, { credentials: "same-origin" });
    })
    .then((res) => (res && res.ok ? res.json() : null))
    .then((data: { username?: string; role?: string } | null) => {
      if (data?.username && greetingEl) {
        greetingEl.textContent = `${greetingByHour()}, ${data.username}.`;
        currentUserLabel = data.role ? `${data.username} (${data.role})` : data.username;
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
      if (lastData) renderExecutive(currentMode, lastData);
    })
    .catch(() => {});

  let lastLoadedMode: AdminMode | null = null;

  async function refreshForMode(mode: AdminMode): Promise<void> {
    currentMode = mode;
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
      renderDeskData(mode, data);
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
