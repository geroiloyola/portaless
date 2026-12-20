import {
  getCapabilities,
  type AdminCapability,
  type AdminMode,
} from "../admin-capabilities";
import { disconnectGitHubAdminSession } from "../admin-auth-gate";
import { getRepoVisibility, readGitHubSession } from "../github-direct-commit";
import { ADMIN_LANG_EVENT, adminT } from "./admin-i18n";
import { initCommandPalette } from "./command-palette";
import { ADMIN_COPY } from "./copy.es";
import { currentAdminLang, initAdminLang } from "./lang-controller";

const NAV_STORAGE_KEY = "portaless:admin:nav";
const RAIL_STORAGE_KEY = "portaless_admin_rail";
const ADMIN_THEME_STORAGE_KEY = "portaless:admin:theme";
const SITE_THEME_STORAGE_KEY = "portaless-theme";

export const REPO_VISIBILITY_CACHE_PREFIX = "portaless.github_repo_visibility.";
export const REPO_VISIBILITY_CACHE_TTL_MS = 5 * 60 * 1000;

function getDefaultSessionStorage(): Storage | null {
  try {
    return typeof globalThis !== "undefined" && "sessionStorage" in globalThis
      ? (globalThis.sessionStorage ?? null)
      : null;
  } catch {
    return null;
  }
}

export function readCachedRepoVisibility(
  repo: string,
  storage: Storage | null = getDefaultSessionStorage(),
  now = Date.now()
): "private" | "public" | null {
  if (!storage || !repo) return null;
  try {
    const raw = storage.getItem(`${REPO_VISIBILITY_CACHE_PREFIX}${repo}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { visibility?: unknown; cachedAt?: unknown };
    if (
      (parsed?.visibility !== "private" && parsed?.visibility !== "public") ||
      typeof parsed?.cachedAt !== "number" ||
      !Number.isFinite(parsed.cachedAt)
    ) {
      return null;
    }
    if (now - parsed.cachedAt > REPO_VISIBILITY_CACHE_TTL_MS || now < parsed.cachedAt) {
      return null;
    }
    return parsed.visibility;
  } catch {
    return null;
  }
}

export function writeCachedRepoVisibility(
  repo: string,
  visibility: "private" | "public",
  storage: Storage | null = getDefaultSessionStorage(),
  now = Date.now()
): void {
  if (!storage || !repo) return;
  try {
    storage.setItem(
      `${REPO_VISIBILITY_CACHE_PREFIX}${repo}`,
      JSON.stringify({ visibility, cachedAt: now })
    );
  } catch {
    // ignore storage errors
  }
}

export function clearRepoVisibilityCache(
  storage: Storage | null = getDefaultSessionStorage()
): void {
  if (!storage) return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key && key.startsWith(REPO_VISIBILITY_CACHE_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      storage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

function normalizeAuthMode(raw: string | undefined): AdminMode {
  if (raw === "github" || raw === "cloudflare" || raw === "node") return raw;
  return "locked";
}

function readStoredNavState(defaultNav: "expanded" | "rail"): "expanded" | "rail" {
  try {
    const val = localStorage.getItem(NAV_STORAGE_KEY);
    if (val === "rail" || val === "expanded") return val;
    const rail = localStorage.getItem(RAIL_STORAGE_KEY);
    if (rail === "collapsed" || rail === "rail") return "rail";
    if (rail === "expanded") return "expanded";
  } catch {
    // ignore storage errors
  }
  return defaultNav;
}

function writeStoredNavState(state: "expanded" | "rail"): void {
  try {
    localStorage.setItem(NAV_STORAGE_KEY, state);
    localStorage.setItem(RAIL_STORAGE_KEY, state === "rail" ? "collapsed" : "expanded");
  } catch {
    // ignore
  }
}

function readPreferredTheme(): "light" | "dark" {
  try {
    const adminTheme = localStorage.getItem(ADMIN_THEME_STORAGE_KEY);
    if (adminTheme === "dark" || adminTheme === "light") return adminTheme;
    const siteTheme = localStorage.getItem(SITE_THEME_STORAGE_KEY);
    if (siteTheme === "dark" || siteTheme === "light") return siteTheme;
  } catch {
    // ignore
  }
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "dark" || attr === "light") return attr;
  const prefersDark =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  return prefersDark ? "dark" : "light";
}

function applyTheme(shell: HTMLElement, theme: "light" | "dark", persist = false): void {
  shell.setAttribute("data-theme", theme);
  document.documentElement.setAttribute("data-theme", theme);
  if (persist) {
    try {
      localStorage.setItem(ADMIN_THEME_STORAGE_KEY, theme);
      localStorage.setItem(SITE_THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  }
  const btns = shell.querySelectorAll<HTMLButtonElement>("[data-ad-theme-toggle]");
  for (const btn of btns) {
    const label =
      theme === "dark" ? ADMIN_COPY.themeToggleLight : ADMIN_COPY.themeToggleDark;
    btn.setAttribute("aria-label", label);
    btn.setAttribute("title", label);
    btn.setAttribute("aria-pressed", theme === "dark" ? "true" : "false");
  }
}

export function initAdminShell(): void {
  const shells = document.querySelectorAll<HTMLElement>("[data-admin-shell]");
  for (const shell of shells) {
    if (shell.dataset.adShellBound === "1") continue;
    shell.dataset.adShellBound = "1";

    const base = shell.dataset.base || "/";
    const cleanBase = base.endsWith("/") ? base.slice(0, -1) : base;
    const activePage = shell.dataset.active || "dashboard";
    const defaultNav: "expanded" | "rail" = activePage === "editor" ? "rail" : "expanded";

    // 1. Apply persisted or default nav density & theme immediately
    shell.dataset.nav = readStoredNavState(defaultNav);
    applyTheme(shell, readPreferredTheme(), false);
    initAdminLang();

    // 2. Command palette (<dialog>)
    const cmdDialog = shell.querySelector<HTMLDialogElement>("[data-ad-cmd-dialog]");
    const palette = cmdDialog
      ? initCommandPalette({ dialog: cmdDialog, base, initialMode: "locked" })
      : null;

    // 3. Mobile drawer (<dialog>)
    const mobileDrawer = shell.querySelector<HTMLDialogElement>("[data-ad-mobile-drawer]");
    const mobileOpenBtn = shell.querySelector<HTMLButtonElement>("[data-ad-mobile-menu-open]");
    const mobileCloseBtn = shell.querySelector<HTMLButtonElement>("[data-ad-mobile-menu-close]");

    function openMobileDrawer() {
      if (!mobileDrawer || mobileDrawer.open) return;
      if (typeof mobileDrawer.showModal === "function") {
        mobileDrawer.showModal();
      } else {
        mobileDrawer.setAttribute("open", "");
      }
      mobileOpenBtn?.setAttribute("aria-expanded", "true");
    }

    function closeMobileDrawer() {
      if (!mobileDrawer || !mobileDrawer.open) return;
      if (typeof mobileDrawer.close === "function") {
        mobileDrawer.close();
      } else {
        mobileDrawer.removeAttribute("open");
      }
      mobileOpenBtn?.setAttribute("aria-expanded", "false");
      mobileOpenBtn?.focus();
    }

    mobileOpenBtn?.addEventListener("click", openMobileDrawer);
    mobileCloseBtn?.addEventListener("click", closeMobileDrawer);
    mobileDrawer?.addEventListener("click", (event) => {
      if (event.target === mobileDrawer) closeMobileDrawer();
    });
    mobileDrawer?.addEventListener("close", () => {
      mobileOpenBtn?.setAttribute("aria-expanded", "false");
      mobileOpenBtn?.focus();
    });

    // 4. Desktop sidebar collapse (expanded <-> rail)
    const collapseBtns = shell.querySelectorAll<HTMLButtonElement>("[data-ad-nav-toggle]");
    function syncCollapseButtons() {
      const isRail = shell.dataset.nav === "rail";
      for (const btn of collapseBtns) {
        const label = isRail ? ADMIN_COPY.expandSidebar : ADMIN_COPY.collapseSidebar;
        btn.setAttribute("aria-label", label);
        btn.setAttribute("title", label);
        btn.setAttribute("aria-expanded", isRail ? "false" : "true");
      }
    }
    syncCollapseButtons();
    for (const btn of collapseBtns) {
      btn.addEventListener("click", () => {
        const next: "expanded" | "rail" = shell.dataset.nav === "rail" ? "expanded" : "rail";
        shell.dataset.nav = next;
        writeStoredNavState(next);
        syncCollapseButtons();
      });
    }

    // 5. Theme toggle
    const themeBtns = shell.querySelectorAll<HTMLButtonElement>("[data-ad-theme-toggle]");
    for (const btn of themeBtns) {
      btn.addEventListener("click", () => {
        const current = shell.getAttribute("data-theme") === "dark" ? "dark" : "light";
        applyTheme(shell, current === "dark" ? "light" : "dark", true);
      });
    }

    // 6. Command palette trigger button
    const cmdTriggers = shell.querySelectorAll<HTMLButtonElement>("[data-ad-cmd-trigger]");
    for (const btn of cmdTriggers) {
      btn.addEventListener("click", () => palette?.open());
    }

    // 7. Account menu dropdown + actions (bind all instances: desktop sidebar + mobile drawer)
    const accountContainers = Array.from(shell.querySelectorAll<HTMLElement>("[data-ad-account]"));
    const accountLogoutBtns = Array.from(shell.querySelectorAll<HTMLButtonElement>("[data-ad-account-logout]"));
    const accountDisconnectBtns = Array.from(shell.querySelectorAll<HTMLButtonElement>("[data-ad-account-disconnect]"));
    const accountModeLabels = Array.from(shell.querySelectorAll<HTMLElement>("[data-ad-account-mode-label]"));

    function closeAllAccountMenus() {
      for (const container of accountContainers) {
        const toggle = container.querySelector<HTMLButtonElement>("[data-ad-account-toggle]");
        const menu = container.querySelector<HTMLElement>("[data-ad-account-menu]");
        if (toggle) toggle.setAttribute("aria-expanded", "false");
        if (menu) menu.hidden = true;
      }
    }

    for (const container of accountContainers) {
      const toggle = container.querySelector<HTMLButtonElement>("[data-ad-account-toggle]");
      const menu = container.querySelector<HTMLElement>("[data-ad-account-menu]");
      toggle?.addEventListener("click", (event) => {
        event.stopPropagation();
        const willOpen = Boolean(menu?.hidden);
        closeAllAccountMenus();
        if (toggle) toggle.setAttribute("aria-expanded", willOpen ? "true" : "false");
        if (menu) menu.hidden = !willOpen;
      });
    }

    document.addEventListener("click", (event) => {
      if (!(event.target instanceof Node)) return;
      const clickedInside = accountContainers.some((c) => c.contains(event.target as Node));
      if (!clickedInside) closeAllAccountMenus();
    });

    for (const btn of accountLogoutBtns) {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await fetch(`${cleanBase}/admin/logout`, {
            method: "POST",
            credentials: "same-origin",
          });
        } catch {
          // redirect regardless
        } finally {
          window.location.href = `${cleanBase}/admin/login`;
        }
      });
    }

    for (const btn of accountDisconnectBtns) {
      btn.addEventListener("click", () => {
        closeAllAccountMenus();
        clearRepoVisibilityCache();
        const gateDisconnect = shell.querySelector<HTMLButtonElement>("[data-ag-disconnect-btn]");
        if (gateDisconnect) {
          gateDisconnect.click();
        } else {
          disconnectGitHubAdminSession();
          window.dispatchEvent(new CustomEvent("portaless:admin-auth-changed", { detail: null }));
        }
      });
    }

    // 8. TrustSeal popover + copy DID
    const sealTriggers = shell.querySelectorAll<HTMLButtonElement>("[data-ad-trust-trigger]");
    for (const trigger of sealTriggers) {
      const container = trigger.closest<HTMLElement>("[data-ad-trust-seal]");
      const popover = container?.querySelector<HTMLElement>("[data-ad-trust-popover]");
      trigger.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!popover) return;
        const willOpen = popover.hidden;
        popover.hidden = !willOpen;
        trigger.setAttribute("aria-expanded", willOpen ? "true" : "false");
      });
      const copyBtn = container?.querySelector<HTMLButtonElement>("[data-ad-trust-copy]");
      const didEl = container?.querySelector<HTMLElement>("[data-ad-trust-did]");
      copyBtn?.addEventListener("click", async () => {
        const text = didEl?.textContent?.trim();
        if (!text) return;
        try {
          await navigator.clipboard.writeText(text);
          const prev = copyBtn.textContent;
          copyBtn.textContent = ADMIN_COPY.trustSeal.copied;
          window.setTimeout(() => {
            copyBtn.textContent = prev || ADMIN_COPY.trustSeal.copyDid;
          }, 1600);
        } catch {
          // ignore clipboard errors
        }
      });
    }

    // 9. ConnectionPill + capability filtering + AuthGate sync + Topbar space badge
    const connectionTexts = shell.querySelectorAll<HTMLElement>("[data-ad-connection-text]");
    const connectionPills = shell.querySelectorAll<HTMLElement>("[data-ad-connection-pill]");
    const spaceBadges = shell.querySelectorAll<HTMLElement>("[data-space-badge]");
    const navItems = shell.querySelectorAll<HTMLElement>("[data-ad-requires]");
    const nodeOnlyGroups = shell.querySelectorAll<HTMLElement>("[data-ad-node-only-group]");

    let currentMode: AdminMode = "locked";
    let currentSpaceKind: "private" | "public" | null = null;
    let currentSpaceRepo = "";

    function renderSpaceBadge(): void {
      const lang = currentAdminLang();
      for (const badge of spaceBadges) {
        if (!currentSpaceKind) {
          badge.hidden = true;
          badge.removeAttribute("data-space-kind");
          badge.textContent = "";
          badge.removeAttribute("title");
          continue;
        }
        const label = adminT(lang, currentSpaceKind === "private" ? "space.private" : "space.public");
        badge.dataset.spaceKind = currentSpaceKind;
        badge.textContent = label;
        badge.title = currentSpaceRepo ? `${label} · ${currentSpaceRepo}` : label;
        badge.hidden = false;
      }
    }

    async function syncSpaceBadgeForGitHub(): Promise<void> {
      const gh = readGitHubSession();
      if (!gh) {
        currentSpaceKind = null;
        currentSpaceRepo = "";
        renderSpaceBadge();
        return;
      }
      currentSpaceRepo = gh.repo;
      const cached = readCachedRepoVisibility(gh.repo);
      if (cached) {
        currentSpaceKind = cached;
        renderSpaceBadge();
        return;
      }
      try {
        const vis = await getRepoVisibility(gh);
        const kind: "private" | "public" = vis.private ? "private" : "public";
        currentSpaceKind = kind;
        currentSpaceRepo = vis.fullName || gh.repo;
        writeCachedRepoVisibility(gh.repo, kind);
        renderSpaceBadge();
      } catch {
        // Keep badge hidden if repo visibility cannot be verified
      }
    }

    function applyMode(mode: AdminMode) {
      currentMode = mode;
      const isReady = mode !== "locked";
      shell.dataset.shellState = isReady ? "ready" : "locked";
      shell.dataset.authMode = mode;
      palette?.setMode(mode);

      const caps = getCapabilities(mode);

      // Update ConnectionPill text (VA3: full domain for <owner>/<owner>.github.io)
      let connText: string = ADMIN_COPY.connection.locked;
      if (mode === "github") {
        const gh = readGitHubSession();
        if (gh) {
          const [owner, repoName] = gh.repo.split("/");
          const isUserPages =
            Boolean(owner && repoName) &&
            repoName.toLowerCase() === `${owner.toLowerCase()}.github.io`;
          const displayRepo = isUserPages ? repoName : gh.repo;
          const branchSuffix = gh.branch && gh.branch !== "main" ? `@${gh.branch}` : "";
          connText = `${ADMIN_COPY.connection.githubPrefix} · ${displayRepo}${branchSuffix}`;
        } else {
          connText = ADMIN_COPY.connection.githubPrefix;
        }
        void syncSpaceBadgeForGitHub();
      } else {
        if (mode === "locked") clearRepoVisibilityCache();
        currentSpaceKind = null;
        currentSpaceRepo = "";
        renderSpaceBadge();
        if (mode === "cloudflare") {
          connText = ADMIN_COPY.connection.cloudflare;
        } else if (mode === "node") {
          connText = ADMIN_COPY.connection.node;
        }
      }

      for (const el of connectionTexts) el.textContent = connText;
      for (const pill of connectionPills) {
        pill.dataset.mode = mode;
        pill.title = connText;
      }

      // Update AccountMenu actions
      for (const btn of accountLogoutBtns) btn.hidden = mode !== "node" && mode !== "cloudflare";
      for (const btn of accountDisconnectBtns) btn.hidden = mode !== "github";
      for (const label of accountModeLabels) label.textContent = connText;

      // Filter nav items by capability
      for (const item of navItems) {
        const req = item.dataset.adRequires as AdminCapability | undefined;
        const inNodeOnlyBucket = Boolean(item.closest("[data-ad-node-only-group]"));
        if (!req) continue;
        if (inNodeOnlyBucket) {
          item.hidden = mode !== "github";
        } else {
          item.hidden = !caps.has(req);
        }
      }

      for (const group of nodeOnlyGroups) {
        group.hidden = mode !== "github";
      }

      const navGroups = shell.querySelectorAll<HTMLElement>("[data-ad-nav-group]");
      for (const groupEl of navGroups) {
        const itemsInGroup = Array.from(groupEl.querySelectorAll<HTMLElement>("[data-ad-requires]"));
        groupEl.hidden = itemsInGroup.length > 0 && itemsInGroup.every((el) => el.hidden);
      }

      if (isReady) {
        window.dispatchEvent(
          new CustomEvent("portaless:admin-shell-ready", {
            detail: { mode, capabilities: Array.from(caps) },
          })
        );
      }
    }

    const gate = shell.querySelector<HTMLElement>("[data-admin-auth-gate]");
    if (gate) {
      applyMode(normalizeAuthMode(gate.dataset.adminAuthMode));
      const observer = new MutationObserver(() => {
        applyMode(normalizeAuthMode(gate.dataset.adminAuthMode));
      });
      observer.observe(gate, {
        attributes: true,
        attributeFilter: ["data-admin-auth-mode"],
      });
    } else {
      applyMode("node");
    }

    window.addEventListener("portaless:admin-auth-changed", (event) => {
      const detail = (event as CustomEvent<{ kind?: string } | null>).detail;
      if (!detail) {
        applyMode("locked");
      } else {
        applyMode(normalizeAuthMode(detail.kind));
      }
    });

    window.addEventListener(ADMIN_LANG_EVENT, () => {
      renderSpaceBadge();
    });

    // 10. Linear-style keyboard shortcuts + Cmd/Ctrl+K
    const shortcutsDialog = shell.querySelector<HTMLDialogElement>("[data-ad-shortcuts-dialog]");
    const shortcutsClose = shell.querySelector<HTMLButtonElement>("[data-ad-shortcuts-close]");
    shortcutsClose?.addEventListener("click", () => shortcutsDialog?.close());

    let awaitingGo = false;
    let goTimer: number | undefined;

    function resetGo() {
      awaitingGo = false;
      if (goTimer !== undefined) {
        window.clearTimeout(goTimer);
        goTimer = undefined;
      }
    }

    document.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        if (currentMode !== "locked") {
          event.preventDefault();
          palette?.open();
        }
        return;
      }

      if (currentMode === "locked" || isEditableElement(event.target)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      const key = event.key.toLowerCase();
      if (key === "?") {
        if (shortcutsDialog && !shortcutsDialog.open) {
          event.preventDefault();
          if (typeof shortcutsDialog.showModal === "function") {
            shortcutsDialog.showModal();
          } else {
            shortcutsDialog.setAttribute("open", "");
          }
        }
        return;
      }

      if (awaitingGo) {
        resetGo();
        const caps = getCapabilities(currentMode);
        const goMap: Record<string, { href: string; req: AdminCapability }> = {
          d: { href: "/admin/", req: "dashboard" },
          p: { href: "/admin/publications", req: "publications" },
          e: { href: "/admin/editor", req: "editor" },
          a: { href: "/admin/appearance", req: "appearance" },
          s: { href: "/admin/security", req: "security" },
        };
        const target = goMap[key];
        if (target && caps.has(target.req)) {
          event.preventDefault();
          window.location.href = `${cleanBase}${target.href}`;
        }
        return;
      }

      if (key === "g") {
        awaitingGo = true;
        goTimer = window.setTimeout(resetGo, 900);
      }
    });
  }
}
