import type { AdminMode } from "../admin-capabilities";
import { ADMIN_COPY } from "./copy.es";
import {
  filterAdminCommands,
  getAdminCommands,
  type AdminCommand,
} from "./nav-registry";

export interface PaletteDynamicEntry {
  id: string;
  label: string;
  hint: string;
  href: string;
  keywords: string[];
}

export interface CommandPaletteController {
  open(initialQuery?: string): void;
  close(): void;
  setMode(mode: AdminMode): void;
  setDynamicEntries(entries: PaletteDynamicEntry[]): void;
  isOpen(): boolean;
}

function normalizeQuery(q: string): string {
  return q
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/**
 * Pure search helper matching admin commands plus dynamic indexed entries
 * (publications, pages, DIDs, agentRuntime URNs, and #tags/#flairs).
 */
export function searchCommandPaletteItems(
  commands: readonly AdminCommand[],
  dynamicEntries: readonly PaletteDynamicEntry[],
  query: string,
  mode: AdminMode
): AdminCommand[] {
  const baseMatches = filterAdminCommands(commands, query, mode);
  if (mode === "locked") return [];
  const norm = normalizeQuery(query);
  if (!norm) return baseMatches;

  const tagMode = norm.startsWith("#");
  const cleanNeedle = tagMode ? norm.slice(1) : norm;
  if (!cleanNeedle) return baseMatches;

  const dynamicMatches: AdminCommand[] = [];
  for (const entry of dynamicEntries) {
    const haystack = normalizeQuery(
      [entry.label, entry.hint, ...entry.keywords].join(" ")
    );
    if (haystack.includes(cleanNeedle) || haystack.includes(norm)) {
      dynamicMatches.push({
        id: entry.id,
        label: entry.label,
        hint: entry.hint,
        href: entry.href,
        keywords: entry.keywords,
      });
    }
  }

  return [...baseMatches, ...dynamicMatches];
}

function collectDomDynamicEntries(base: string): PaletteDynamicEntry[] {
  if (typeof document === "undefined") return [];
  const cleanBase = base.endsWith("/") ? base.slice(0, -1) : base;
  const entries: PaletteDynamicEntry[] = [];
  const seen = new Set<string>();

  // 1. Site DID from TrustSeal if present
  const didEl = document.querySelector<HTMLElement>("[data-ad-trust-did]");
  const didText = didEl?.textContent?.trim();
  if (didText && didText.startsWith("did:")) {
    const id = `did-${didText}`;
    if (!seen.has(id)) {
      seen.add(id);
      entries.push({
        id,
        label: `Identidad del sitio (${didText.slice(0, 28)}…)`,
        hint: "DID · Protocol APW",
        href: `${cleanBase}/admin/`,
        keywords: [didText, "did", "identidad", "apw", "sello"],
      });
    }
  }

  // 2. Loaded publications in /admin/publications or continue rows in /admin/
  const continueRows = document.querySelectorAll<HTMLAnchorElement>(".ad-continue-row[href]");
  for (const row of continueRows) {
    const title = row.querySelector<HTMLElement>(".ad-continue-title")?.textContent?.trim();
    const kind = row.querySelector<HTMLElement>(".ad-continue-kind")?.textContent?.trim() || "Contenido";
    const href = row.getAttribute("href");
    if (!title || !href) continue;
    const id = `content-${href}`;
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push({
      id,
      label: title,
      hint: kind,
      href,
      keywords: [title, kind, href],
    });
  }

  // 3. Active agentRuntime / flairs on current page if present
  const agentInput = document.querySelector<HTMLInputElement>("[data-prov-agent-runtime], #pub-agent-runtime");
  const agentVal = agentInput?.value?.trim();
  if (agentVal) {
    entries.push({
      id: "active-agent-runtime",
      label: `Agente: ${agentVal}`,
      hint: "agentRuntime",
      href: window.location.pathname + window.location.search,
      keywords: [agentVal, "agente", "agent", "urn", "provenance"],
    });
  }

  const flairsInput = document.querySelector<HTMLInputElement>("#pub-flairs, [data-drawer-flairs]");
  const flairsRaw = flairsInput?.value?.trim();
  if (flairsRaw) {
    for (const rawTag of flairsRaw.split(",").map((s) => s.trim()).filter(Boolean)) {
      const id = `tag-${rawTag.toLowerCase()}`;
      if (seen.has(id)) continue;
      seen.add(id);
      entries.push({
        id,
        label: `#${rawTag}`,
        hint: "Tag / Flair",
        href: `${cleanBase}/explore/?flair=${encodeURIComponent(rawTag)}`,
        keywords: [`#${rawTag}`, rawTag, "tag", "flair"],
      });
    }
  }

  // 4. Active APWC code, subjectDid, and contentHash from PublishDrawer or list items
  const apwcCodeEl = document.querySelector<HTMLElement>("[data-drawer-apwc-code]");
  const apwcCode = apwcCodeEl?.dataset.apwcCode?.trim() || apwcCodeEl?.textContent?.trim() || "";
  const apwcSubjectDid =
    document.querySelector<HTMLElement>("[data-drawer-apwc-subject-did]")?.textContent?.trim() || "";
  const apwcHash =
    document.querySelector<HTMLElement>("[data-drawer-apwc-hash]")?.dataset.apwcHash?.trim() ||
    document.querySelector<HTMLElement>("[data-drawer-apwc-hash]")?.textContent?.trim() ||
    "";
  if (apwcCode && apwcCode.startsWith("AW") && apwcCode.length === 21) {
    const id = `apwc-${apwcCode}`;
    if (!seen.has(id)) {
      seen.add(id);
      entries.push({
        id,
        label: `APWC ${apwcCode}`,
        hint: apwcSubjectDid || "APWC 1.0",
        href: window.location.pathname + window.location.search,
        keywords: [
          apwcCode,
          apwcSubjectDid,
          apwcHash,
          apwcHash ? `#${apwcHash.replace(/^sha256:/, "")}` : "",
          "apwc",
          "did",
        ].filter(Boolean),
      });
    }
  }

  for (const el of document.querySelectorAll<HTMLElement>("[data-apwc-code]")) {
    const code = el.dataset.apwcCode?.trim();
    if (!code || !code.startsWith("AW")) continue;
    const id = `apwc-item-${code}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const subjectDid = el.dataset.apwcSubjectDid?.trim() || "";
    const contentHash = el.dataset.apwcHash?.trim() || "";
    const title = el.dataset.apwcTitle?.trim() || `APWC ${code}`;
    const href = el.dataset.apwcHref?.trim() || window.location.pathname + window.location.search;
    entries.push({
      id,
      label: title,
      hint: `${code}${subjectDid ? ` · ${subjectDid}` : ""}`,
      href,
      keywords: [
        title,
        code,
        subjectDid,
        contentHash,
        contentHash ? `#${contentHash.replace(/^sha256:/, "")}` : "",
        "apwc",
      ].filter(Boolean),
    });
  }

  return entries;
}

export function initCommandPalette(opts: {
  dialog: HTMLDialogElement;
  base: string;
  initialMode?: AdminMode;
  onNavigate?: (href: string) => void;
}): CommandPaletteController {
  const { dialog, base, onNavigate } = opts;
  const input = dialog.querySelector<HTMLInputElement>("[data-ad-cmd-input]");
  const listbox = dialog.querySelector<HTMLUListElement>("[data-ad-cmd-list]");
  const emptyEl = dialog.querySelector<HTMLElement>("[data-ad-cmd-empty]");
  const closeBtn = dialog.querySelector<HTMLButtonElement>("[data-ad-cmd-close]");

  const allCommands = getAdminCommands();
  let externalEntries: PaletteDynamicEntry[] = [];
  let currentMode: AdminMode = opts.initialMode ?? "locked";
  let filtered: AdminCommand[] = [];
  let activeIndex = 0;
  let lastFocused: HTMLElement | null = null;

  function resolveHref(href: string): string {
    const cleanBase = base.endsWith("/") ? base.slice(0, -1) : base;
    if (href.startsWith("/") && cleanBase && !href.startsWith(`${cleanBase}/`)) {
      return `${cleanBase}${href}`;
    }
    return href;
  }

  function navigateTo(cmd: AdminCommand) {
    close();
    const target = resolveHref(cmd.href);
    if (onNavigate) {
      onNavigate(target);
    } else {
      window.location.href = target;
    }
  }

  function render() {
    if (!listbox || !input) return;
    const dynamicEntries = [...externalEntries, ...collectDomDynamicEntries(base)];
    filtered = searchCommandPaletteItems(allCommands, dynamicEntries, input.value, currentMode);
    if (activeIndex >= filtered.length) activeIndex = 0;
    if (activeIndex < 0) activeIndex = Math.max(0, filtered.length - 1);

    listbox.replaceChildren();
    if (emptyEl) {
      emptyEl.textContent = ADMIN_COPY.commandPaletteEmpty;
      emptyEl.hidden = filtered.length > 0;
    }

    let activeOptionId = "";
    filtered.forEach((cmd, idx) => {
      const li = document.createElement("li");
      li.id = `ad-cmd-opt-${cmd.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
      li.setAttribute("role", "option");
      const isSelected = idx === activeIndex;
      li.setAttribute("aria-selected", isSelected ? "true" : "false");
      li.className = isSelected ? "ad-cmd-item ad-cmd-item--active" : "ad-cmd-item";
      if (isSelected) activeOptionId = li.id;

      const labelSpan = document.createElement("span");
      labelSpan.className = "ad-cmd-label";
      labelSpan.textContent = cmd.label;

      const hintSpan = document.createElement("span");
      hintSpan.className = "ad-cmd-hint";
      hintSpan.textContent = cmd.hint;

      li.appendChild(labelSpan);
      li.appendChild(hintSpan);

      li.addEventListener("mouseenter", () => {
        activeIndex = idx;
        updateActiveState();
      });
      li.addEventListener("click", () => navigateTo(cmd));

      listbox.appendChild(li);
    });

    if (activeOptionId) {
      input.setAttribute("aria-activedescendant", activeOptionId);
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function updateActiveState() {
    if (!listbox || !input) return;
    const items = Array.from(listbox.querySelectorAll<HTMLLIElement>('[role="option"]'));
    let activeId = "";
    items.forEach((el, idx) => {
      const active = idx === activeIndex;
      el.setAttribute("aria-selected", active ? "true" : "false");
      el.classList.toggle("ad-cmd-item--active", active);
      if (active) {
        activeId = el.id;
        el.scrollIntoView({ block: "nearest" });
      }
    });
    if (activeId) {
      input.setAttribute("aria-activedescendant", activeId);
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function open(initialQuery = "") {
    if (currentMode === "locked") return;
    if (dialog.open) return;
    lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (input) input.value = initialQuery;
    activeIndex = 0;
    render();
    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
    input?.focus();
  }

  function close() {
    if (!dialog.open) return;
    if (typeof dialog.close === "function") {
      dialog.close();
    } else {
      dialog.removeAttribute("open");
    }
    lastFocused?.focus();
  }

  input?.addEventListener("input", () => {
    activeIndex = 0;
    render();
  });

  input?.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (filtered.length > 0) {
        activeIndex = (activeIndex + 1) % filtered.length;
        updateActiveState();
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (filtered.length > 0) {
        activeIndex = (activeIndex - 1 + filtered.length) % filtered.length;
        updateActiveState();
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = filtered[activeIndex];
      if (target) navigateTo(target);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  });

  closeBtn?.addEventListener("click", () => close());

  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) close();
  });

  dialog.addEventListener("close", () => {
    lastFocused?.focus();
  });

  window.addEventListener("portaless:admin-index-update", (event) => {
    const detail = (event as CustomEvent<{ entries?: PaletteDynamicEntry[] }>).detail;
    if (Array.isArray(detail?.entries)) {
      externalEntries = detail.entries;
      if (dialog.open) render();
    }
  });

  return {
    open,
    close,
    setMode(mode: AdminMode) {
      currentMode = mode;
      if (dialog.open) render();
    },
    setDynamicEntries(entries: PaletteDynamicEntry[]) {
      externalEntries = entries;
      if (dialog.open) render();
    },
    isOpen() {
      return dialog.open;
    },
  };
}
