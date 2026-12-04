/**
 * Client-side controller for the 3-Layer Progressive Disclosure LineagePill.
 *
 * Strictly CSP A-07 compliant:
 *  - Zero inline scripts or event handlers
 *  - Zero inline [style] mutations (uses `hidden`, `aria-*`, and `data-*` only)
 *  - Uses Web Crypto API via `validateApwc()` for live checksum K verification
 */

import { validateApwc } from "./apwc";

const COPY = {
  es: {
    copied: "Copiado",
    copy: "Copiar",
    copyFailed: "No se pudo copiar",
    verifying: "Verificando…",
    valid: "Checksum K válido",
    invalidPrefix: "Integridad rota",
  },
  en: {
    copied: "Copied",
    copy: "Copy",
    copyFailed: "Copy failed",
    verifying: "Verifying…",
    valid: "Checksum K valid",
    invalidPrefix: "Broken integrity",
  },
} as const;

function getLangCopy(root: HTMLElement) {
  return root.dataset.lineageLang === "es" ? COPY.es : COPY.en;
}

function setIntegrityBroken(root: HTMLElement, broken: boolean) {
  const alerts = root.querySelectorAll<HTMLElement>("[data-lineage-integrity-alert]");
  alerts.forEach((el) => {
    el.hidden = !broken;
  });
}

function initLineageRoot(root: HTMLElement) {
  if (root.dataset.lineageBound === "1") return;
  root.dataset.lineageBound = "1";

  const copy = getLangCopy(root);
  const apwcCode = (root.dataset.apwcCode ?? "").trim();

  const toggleBtn = root.querySelector<HTMLButtonElement>("[data-lineage-toggle]");
  const panel = root.querySelector<HTMLElement>("[data-lineage-panel]");
  const openModalBtns = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-lineage-open-modal]")
  );
  const dialog = root.querySelector<HTMLDialogElement>("[data-lineage-modal]");
  const closeBtn = root.querySelector<HTMLButtonElement>("[data-lineage-close]");
  const copyBtn = root.querySelector<HTMLButtonElement>("[data-lineage-copy]");
  const verifyBtn = root.querySelector<HTMLButtonElement>("[data-lineage-verify]");
  const verifyStatus = root.querySelector<HTMLElement>("[data-lineage-verify-status]");
  const tabs = Array.from(root.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const panels = Array.from(root.querySelectorAll<HTMLElement>('[role="tabpanel"]'));

  // Layer 1 -> Layer 2 toggle
  if (toggleBtn && panel) {
    toggleBtn.addEventListener("click", () => {
      const nextExpanded = toggleBtn.getAttribute("aria-expanded") !== "true";
      toggleBtn.setAttribute("aria-expanded", nextExpanded ? "true" : "false");
      panel.hidden = !nextExpanded;
    });
  }

  // Layer 2 / Footer -> Layer 3 modal open / close + focus restore
  let returnFocusTo: HTMLElement | null = null;

  if (dialog && openModalBtns.length > 0) {
    for (const btn of openModalBtns) {
      if (btn.dataset.lineageModalBound === "1") continue;
      btn.dataset.lineageModalBound = "1";
      btn.addEventListener("click", () => {
        returnFocusTo = btn;
        if (typeof dialog.showModal === "function") {
          dialog.showModal();
        } else {
          dialog.setAttribute("open", "");
        }
        closeBtn?.focus();
      });
    }

    closeBtn?.addEventListener("click", () => {
      dialog.close();
    });

    dialog.addEventListener("click", (ev) => {
      if (ev.target === dialog) {
        dialog.close();
      }
    });

    dialog.addEventListener("close", () => {
      returnFocusTo?.focus();
      returnFocusTo = null;
    });
  }

  // Spoiler blur toggles (eye button or clicking blurred value)
  const spoilerWraps = Array.from(root.querySelectorAll<HTMLElement>("[data-spoiler-wrap]"));
  for (const wrap of spoilerWraps) {
    const valEl = wrap.querySelector<HTMLElement>("[data-spoiler-value]");
    const eyeBtn = wrap.querySelector<HTMLButtonElement>("[data-spoiler-toggle]");
    if (!valEl || !eyeBtn) continue;

    const setRevealed = (revealed: boolean) => {
      valEl.dataset.revealed = revealed ? "true" : "false";
      eyeBtn.setAttribute("aria-pressed", revealed ? "true" : "false");
      const nextLabel = revealed
        ? eyeBtn.dataset.labelHide ?? "Hide"
        : eyeBtn.dataset.labelShow ?? "Show";
      eyeBtn.setAttribute("aria-label", nextLabel);
    };

    eyeBtn.addEventListener("click", () => {
      setRevealed(valEl.dataset.revealed !== "true");
    });

    valEl.addEventListener("click", () => {
      if (valEl.dataset.revealed !== "true") {
        setRevealed(true);
      }
    });
  }

  // Layer 3 tabs (click + ArrowLeft/ArrowRight)
  const activateTab = (targetTab: HTMLButtonElement) => {
    const targetId = targetTab.getAttribute("aria-controls");
    tabs.forEach((t) => {
      const isActive = t === targetTab;
      t.setAttribute("aria-selected", isActive ? "true" : "false");
      t.tabIndex = isActive ? 0 : -1;
    });
    panels.forEach((p) => {
      p.hidden = p.id !== targetId;
    });
  };

  tabs.forEach((tab, idx) => {
    tab.addEventListener("click", () => activateTab(tab));
    tab.addEventListener("keydown", (ev) => {
      if (ev.key === "ArrowRight" || ev.key === "ArrowLeft") {
        ev.preventDefault();
        const dir = ev.key === "ArrowRight" ? 1 : -1;
        const next = tabs[(idx + dir + tabs.length) % tabs.length];
        activateTab(next);
        next.focus();
      }
    });
  });

  // 1-click copy APWC code
  if (copyBtn && apwcCode) {
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(apwcCode);
        copyBtn.textContent = copy.copied;
        window.setTimeout(() => {
          copyBtn.textContent = copy.copy;
        }, 1800);
      } catch {
        copyBtn.textContent = copy.copyFailed;
      }
    });
  }

  // Live cryptographic checksum K verification via Web Crypto API
  const runVerification = async (announce: boolean) => {
    if (!apwcCode) return;
    if (announce && verifyStatus) {
      verifyStatus.textContent = copy.verifying;
      verifyStatus.dataset.state = "pending";
    }
    const res = await validateApwc(apwcCode);
    setIntegrityBroken(root, !res.valid);
    if (announce && verifyStatus) {
      if (res.valid) {
        verifyStatus.textContent = copy.valid;
        verifyStatus.dataset.state = "valid";
      } else {
        verifyStatus.textContent = `${copy.invalidPrefix} (${res.reason ?? "invalid"})`;
        verifyStatus.dataset.state = "invalid";
      }
    }
  };

  if (verifyBtn) {
    verifyBtn.addEventListener("click", () => {
      void runVerification(true);
    });
  }

  // Passive integrity check on mount: surfaces red alert if tampered
  if (apwcCode) {
    void runVerification(false);
  }
}

export function initAllLineagePills(scope: ParentNode = document) {
  const roots = scope.querySelectorAll<HTMLElement>("[data-lineage-root]");
  roots.forEach((root) => initLineageRoot(root));
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => initAllLineagePills());
  } else {
    initAllLineagePills();
  }
}
