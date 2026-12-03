import type { ApwcLineage } from "../apwc";
import { ADMIN_COPY } from "./copy.es";

export function normalizeApwcLineage(raw: unknown): ApwcLineage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const code = typeof obj.code === "string" ? obj.code.trim() : "";
  const subjectDid = typeof obj.subjectDid === "string" ? obj.subjectDid.trim() : "";
  const contentHash = typeof obj.contentHash === "string" ? obj.contentHash.trim() : "";
  const version = typeof obj.version === "number" ? obj.version : Number(obj.version);
  if (!code || !subjectDid || !contentHash || !Number.isInteger(version) || version < 1) {
    return undefined;
  }
  return {
    code,
    subjectDid,
    version,
    ...(typeof obj.parentApwc === "string" && obj.parentApwc.trim()
      ? { parentApwc: obj.parentApwc.trim() }
      : {}),
    ...(typeof obj.previousHash === "string" && obj.previousHash.trim()
      ? { previousHash: obj.previousHash.trim() }
      : {}),
    contentHash,
  };
}

export function formatAbbreviatedHash(contentHash: string): string {
  const clean = contentHash.trim();
  if (!clean) return "—";
  if (clean.startsWith("sha256:") && clean.length > 23) {
    return `${clean.slice(0, 19)}…${clean.slice(-4)}`;
  }
  return clean.length > 24 ? `${clean.slice(0, 20)}…` : clean;
}

export function bindApwcDrawerCopy(drawerEl: HTMLElement): void {
  const copyBtn = drawerEl.querySelector<HTMLButtonElement>("[data-drawer-apwc-copy]");
  const codeEl = drawerEl.querySelector<HTMLElement>("[data-drawer-apwc-code]");
  if (!copyBtn || !codeEl || copyBtn.dataset.apwcCopyBound === "1") return;
  copyBtn.dataset.apwcCopyBound = "1";
  copyBtn.addEventListener("click", async () => {
    const code = codeEl.dataset.apwcCode?.trim();
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      copyBtn.textContent = ADMIN_COPY.studio.apwcCopied;
      window.setTimeout(() => {
        copyBtn.textContent = ADMIN_COPY.studio.apwcCopy;
      }, 1500);
    } catch {
      // ignore clipboard errors
    }
  });
}

export function renderApwcInDrawer(
  drawerEl: HTMLElement,
  apwc: ApwcLineage | undefined
): void {
  bindApwcDrawerCopy(drawerEl);
  const codeEl = drawerEl.querySelector<HTMLElement>("[data-drawer-apwc-code]");
  const copyBtn = drawerEl.querySelector<HTMLButtonElement>("[data-drawer-apwc-copy]");
  const lineageEl = drawerEl.querySelector<HTMLElement>("[data-drawer-apwc-lineage]");
  const subjectEl = drawerEl.querySelector<HTMLElement>("[data-drawer-apwc-subject-did]");
  const hashEl = drawerEl.querySelector<HTMLElement>("[data-drawer-apwc-hash]");

  if (!apwc) {
    if (codeEl) {
      codeEl.textContent = ADMIN_COPY.studio.apwcPending;
      delete codeEl.dataset.apwcCode;
    }
    if (copyBtn) copyBtn.disabled = true;
    if (lineageEl) lineageEl.textContent = "v0 (sin guardar)";
    if (subjectEl) subjectEl.textContent = "—";
    if (hashEl) {
      hashEl.textContent = "—";
      delete hashEl.dataset.apwcHash;
    }
    return;
  }

  if (codeEl) {
    codeEl.textContent = apwc.code;
    codeEl.dataset.apwcCode = apwc.code;
  }
  if (copyBtn) copyBtn.disabled = false;
  if (lineageEl) {
    lineageEl.textContent =
      apwc.version > 1 && apwc.parentApwc
        ? `v${apwc.version} ← v${apwc.version - 1} (${apwc.parentApwc})`
        : `v${apwc.version}`;
  }
  if (subjectEl) subjectEl.textContent = apwc.subjectDid;
  if (hashEl) {
    hashEl.textContent = formatAbbreviatedHash(apwc.contentHash);
    hashEl.title = apwc.contentHash;
    hashEl.dataset.apwcHash = apwc.contentHash;
  }
}

export function resolveSiteDomainForApwc(ghRepo?: string): string {
  if (ghRepo) {
    const [owner, repoName] = ghRepo.split("/");
    if (owner && repoName && repoName.toLowerCase() === `${owner.toLowerCase()}.github.io`) {
      return repoName.toLowerCase();
    }
  }
  if (typeof window !== "undefined" && window.location?.hostname) {
    const host = window.location.hostname.toLowerCase();
    if (host !== "localhost" && host !== "127.0.0.1") return host;
  }
  return "";
}
