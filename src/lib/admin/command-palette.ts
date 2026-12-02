import type { AdminMode } from "../admin-capabilities";
import { ADMIN_COPY } from "./copy.es";
import {
  filterAdminCommands,
  getAdminCommands,
  type AdminCommand,
} from "./nav-registry";

export interface CommandPaletteController {
  open(): void;
  close(): void;
  setMode(mode: AdminMode): void;
  isOpen(): boolean;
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
  let currentMode: AdminMode = opts.initialMode ?? "locked";
  let filtered: AdminCommand[] = [];
  let activeIndex = 0;
  let lastFocused: HTMLElement | null = null;

  function resolveHref(href: string): string {
    const cleanBase = base.endsWith("/") ? base.slice(0, -1) : base;
    if (href.startsWith("/")) return `${cleanBase}${href}`;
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
    filtered = filterAdminCommands(allCommands, input.value, currentMode);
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
      li.id = `ad-cmd-opt-${cmd.id}`;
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

  function open() {
    if (currentMode === "locked") return;
    if (dialog.open) return;
    lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (input) input.value = "";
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

  return {
    open,
    close,
    setMode(mode: AdminMode) {
      currentMode = mode;
      if (dialog.open) render();
    },
    isOpen() {
      return dialog.open;
    },
  };
}
