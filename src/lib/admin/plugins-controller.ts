/**
 * Client controller for /admin/plugins (Applins repositories, catalog & v1/v2 signature verifier).
 *
 * - Strictly CSP A-07 compliant: builds DOM exclusively via createElement / textContent / replaceChildren.
 * - Zero inline style attributes, zero raw HTML sinks, zero PQC imports (browser-safe).
 * - Uses unified 4-language i18n (en, es, zh, pt), toast.ts, and error-format.ts.
 */

import {
  getTrustBadgeMeta,
  PLUGIN_SIGNATURE_V2_SCHEMA,
  verifyPluginSignature,
  verifyPluginTrust,
  type PluginTrustTier,
} from "../plugin-trust";
// M-11 (Ola 4 PR-1): raíces de confianza desde la SSOT (src/lib/trust-roots.mjs).
import { OFFICIAL_APPLINS_ROOT, PORTALESS_RELEASE_ROOTS } from "../trust-roots.mjs";
import { ADMIN_UI_LANG_EVENT, readAdminUiLang, tAdmin, type AdminUiLang } from "./i18n";
import { extractAdminError, renderAdminErrorAlert } from "./error-format";
import { showToast } from "./toast";

export type ApplinCategory = "all" | "monetization" | "community" | "themes" | "tools";

export interface ApplinCatalogItem {
  id: string;
  name: string;
  version: string;
  category: Exclude<ApplinCategory, "all">;
  source: string;
  tier: PluginTrustTier;
  did: string;
  signatureKind: "v2_hybrid" | "v1_ed25519";
  sandbox: "isolated-vm";
  egress: "none" | "network";
  capabilities: string[];
  description: string;
}

export interface ApplinRepositoryItem {
  id: string;
  name: string;
  url: string | null;
  builtIn: boolean;
  publisherDid: string;
  pinnedFingerprint: string | null;
  verifiedAlg: string;
  applinCount?: number;
}

const BUILT_IN_REPOSITORIES: ApplinRepositoryItem[] = [
  {
    id: OFFICIAL_APPLINS_ROOT.repoId,
    name: OFFICIAL_APPLINS_ROOT.name,
    url: OFFICIAL_APPLINS_ROOT.indexUrl,
    builtIn: true,
    publisherDid: OFFICIAL_APPLINS_ROOT.publisherDid,
    pinnedFingerprint: OFFICIAL_APPLINS_ROOT.fingerprint,
    verifiedAlg: "ed25519+ml-dsa-65",
    applinCount: 2,
  },
];

export const BUILT_IN_CATALOG: ApplinCatalogItem[] = [
  {
    id: "@portaless/commerce-plugin",
    name: "Commerce",
    version: "1.3.0",
    category: "monetization",
    source: "core",
    tier: "official",
    did: PORTALESS_RELEASE_ROOTS[0].did,
    signatureKind: "v2_hybrid",
    sandbox: "isolated-vm",
    egress: "network",
    capabilities: ["commerce:checkout", "storage:kv", "egress:payment-gateway"],
    description: "Optional static-friendly checkout and product catalog.",
  },
  {
    id: "@portaless/newsletter-plugin",
    name: "Newsletter Soberano",
    version: "1.3.0",
    category: "community",
    source: "core",
    tier: "official",
    did: PORTALESS_RELEASE_ROOTS[0].did,
    signatureKind: "v2_hybrid",
    sandbox: "isolated-vm",
    egress: "network",
    capabilities: ["subscribers:read", "subscribers:write", "egress:smtp"],
    description: "Self-owned subscriber lists with double opt-in and export.",
  },
  {
    id: "@portaless/posse-syndicator",
    name: "POSSE Syndicator",
    version: "1.3.0",
    category: "community",
    source: "core",
    tier: "official",
    did: PORTALESS_RELEASE_ROOTS[0].did,
    signatureKind: "v2_hybrid",
    sandbox: "isolated-vm",
    egress: "network",
    capabilities: ["content:read", "egress:federation"],
    description: "Publish on your own site first and syndicate to federated feeds.",
  },
  {
    id: "portaless-plugin-forms",
    name: "Forms Inbox (@portaless/plugin-forms)",
    version: "0.1.0",
    category: "tools",
    source: "portaless-plugin-signature/v2",
    tier: "official",
    did: OFFICIAL_APPLINS_ROOT.publisherDid,
    signatureKind: "v2_hybrid",
    sandbox: "isolated-vm",
    egress: "none",
    capabilities: ["storage:read", "storage:write"],
    description: "Zero-egress signed contact form inbox for Portaless nodes.",
  },
];

function clearEl(el: Element | null): void {
  if (!el) return;
  while (el.firstChild) el.removeChild(el.firstChild);
}

function makeBadge(doc: Document, label: string, toneClass: string): HTMLSpanElement {
  const span = doc.createElement("span");
  span.className = `plg-badge ${toneClass}`;
  span.textContent = label;
  return span;
}

export function initAdminPluginsPage(): void {
  const root = document.getElementById("plg-root");
  if (!root) return;

  const base = (root.getAttribute("data-base") || "/").replace(/\/$/, "");
  const verifyEndpoint = `${base}/admin/api/plugins/verify`;
  const reposEndpoint = `${base}/admin/api/plugins/repositories`;

  const repoListEl = document.getElementById("plg-repos-list");
  const repoForm = document.getElementById("plg-repo-form") as HTMLFormElement | null;
  const repoUrlInput = document.getElementById("plg-repo-url") as HTMLInputElement | null;
  const repoNameInput = document.getElementById("plg-repo-name") as HTMLInputElement | null;
  const repoStatusEl = document.getElementById("plg-repo-status");

  const catalogListEl = document.getElementById("plg-known-list");
  const catalogSearchInput = document.getElementById("plg-catalog-search") as HTMLInputElement | null;
  const filterButtons = Array.from(
    root.querySelectorAll<HTMLButtonElement>("[data-plg-category]")
  );

  const form = document.getElementById("plg-verify-form") as HTMLFormElement | null;
  const manifestInput = document.getElementById("plg-manifest-input") as HTMLTextAreaElement | null;
  const signatureInput = document.getElementById("plg-signature-input") as HTMLTextAreaElement | null;
  const clearBtn = document.getElementById("plg-clear-btn");

  const resultBox = document.getElementById("plg-verify-result");
  const resultBadge = document.getElementById("plg-result-badge");
  const resultTitle = document.getElementById("plg-result-title");
  const resultDesc = document.getElementById("plg-result-desc");
  const resultReasons = document.getElementById("plg-result-reasons");

  let activeCategory: ApplinCategory = "all";
  let searchQuery = "";
  let repositories: ApplinRepositoryItem[] = [...BUILT_IN_REPOSITORIES];
  let staticModeNotice = false;

  const currentLang = (): AdminUiLang => readAdminUiLang();

  function renderRepositories(): void {
    if (!repoListEl) return;
    const lang = currentLang();
    clearEl(repoListEl);

    for (const repo of repositories) {
      const article = document.createElement("article");
      article.className = "plg-row";
      article.setAttribute("data-repo-id", repo.id);

      const head = document.createElement("div");
      head.className = "plg-row-head";

      const titleWrap = document.createElement("div");
      titleWrap.className = "plg-row-title";

      const strong = document.createElement("strong");
      strong.textContent = repo.name;
      titleWrap.appendChild(strong);

      titleWrap.appendChild(
        makeBadge(
          document,
          repo.builtIn ? tAdmin("applins.reposBuiltIn", lang) : tAdmin("applins.reposCommunity", lang),
          repo.builtIn ? "plg-badge-official" : "plg-badge-verified"
        )
      );
      titleWrap.appendChild(
        makeBadge(document, tAdmin("applins.reposVerifiedBadge", lang), "plg-badge-neutral")
      );

      head.appendChild(titleWrap);

      if (!repo.builtIn) {
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "plg-btn plg-btn-danger";
        removeBtn.textContent = tAdmin("applins.reposRemove", lang);
        removeBtn.addEventListener("click", () => {
          void handleRemoveRepository(repo.id);
        });
        head.appendChild(removeBtn);
      }

      article.appendChild(head);

      if (repo.url) {
        const urlP = document.createElement("p");
        urlP.className = "plg-row-meta";
        const code = document.createElement("code");
        code.textContent = repo.url;
        urlP.appendChild(code);
        article.appendChild(urlP);
      }

      const didP = document.createElement("p");
      didP.className = "plg-row-did";
      didP.textContent = `${tAdmin("applins.reposDidLabel", lang)}: `;
      const didCode = document.createElement("code");
      didCode.textContent = repo.publisherDid;
      didP.appendChild(didCode);
      article.appendChild(didP);

      if (repo.pinnedFingerprint) {
        const pinP = document.createElement("p");
        pinP.className = "plg-row-did";
        pinP.textContent = `${tAdmin("applins.reposPinLabel", lang)}: `;
        const pinCode = document.createElement("code");
        pinCode.textContent = repo.pinnedFingerprint;
        pinP.appendChild(pinCode);
        article.appendChild(pinP);
      }

      repoListEl.appendChild(article);
    }

    if (repoStatusEl && staticModeNotice) {
      clearEl(repoStatusEl);
      const p = document.createElement("p");
      p.className = "plg-status-line";
      p.textContent = tAdmin("applins.reposStaticNotice", lang);
      repoStatusEl.appendChild(p);
    }
  }

  function renderCatalog(): void {
    if (!catalogListEl) return;
    const lang = currentLang();
    const q = searchQuery.trim().toLowerCase();

    const filtered = BUILT_IN_CATALOG.filter((item) => {
      if (activeCategory !== "all" && item.category !== activeCategory) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.capabilities.some((cap) => cap.toLowerCase().includes(q))
      );
    });

    clearEl(catalogListEl);

    if (filtered.length === 0) {
      const empty = document.createElement("p");
      empty.className = "plg-empty";
      empty.textContent = tAdmin("applins.catalogEmpty", lang);
      catalogListEl.appendChild(empty);
      return;
    }

    for (const item of filtered) {
      const meta = getTrustBadgeMeta(item.tier);
      const article = document.createElement("article");
      article.className = "plg-row";
      article.setAttribute("data-applin-id", item.id);
      article.setAttribute("data-applin-category", item.category);

      const titleRow = document.createElement("div");
      titleRow.className = "plg-row-title";

      const strong = document.createElement("strong");
      strong.textContent = item.name;
      titleRow.appendChild(strong);

      titleRow.appendChild(makeBadge(document, meta.label, `plg-badge-${meta.tone}`));
      titleRow.appendChild(
        makeBadge(
          document,
          item.signatureKind === "v2_hybrid"
            ? tAdmin("applins.sigHybridBadge", lang)
            : tAdmin("applins.sigV1Badge", lang),
          "plg-badge-neutral"
        )
      );
      titleRow.appendChild(
        makeBadge(document, tAdmin("applins.sandboxBadge", lang), "plg-badge-neutral")
      );
      titleRow.appendChild(
        makeBadge(
          document,
          item.egress === "none"
            ? tAdmin("applins.egressNone", lang)
            : tAdmin("applins.egressNetwork", lang),
          item.egress === "none" ? "plg-badge-egress-none" : "plg-badge-egress-net"
        )
      );

      article.appendChild(titleRow);

      const metaP = document.createElement("p");
      metaP.className = "plg-row-meta";
      const idCode = document.createElement("code");
      idCode.textContent = `${item.id}@${item.version}`;
      metaP.appendChild(idCode);
      const sourceText =
        item.source === "core" ? tAdmin("applins.coreIntegrated", lang) : item.source;
      metaP.appendChild(document.createTextNode(` · ${sourceText} — ${item.description}`));
      article.appendChild(metaP);

      const capsRow = document.createElement("div");
      capsRow.className = "plg-caps-row";
      capsRow.setAttribute("aria-label", tAdmin("applins.permissionsLabel", lang));
      for (const cap of item.capabilities) {
        const chip = document.createElement("span");
        chip.className = "plg-cap-chip";
        chip.textContent = cap;
        capsRow.appendChild(chip);
      }
      article.appendChild(capsRow);

      const didP = document.createElement("p");
      didP.className = "plg-row-did";
      didP.textContent = "DID: ";
      const didCode = document.createElement("code");
      didCode.textContent = item.did;
      didP.appendChild(didCode);
      article.appendChild(didP);

      const openRow = document.createElement("p");
      openRow.className = "plg-actions";
      const openLink = document.createElement("a");
      openLink.className = "plg-btn plg-btn-ghost";
      openLink.href = `${base}/admin/plugins/app/?id=${encodeURIComponent(item.id)}`;
      openLink.textContent = tAdmin("applins.openConsole", lang);
      openRow.appendChild(openLink);
      article.appendChild(openRow);

      catalogListEl.appendChild(article);
    }
  }

  async function loadRepositories(): Promise<void> {
    try {
      const res = await fetch(reposEndpoint, {
        headers: { accept: "application/json" },
      });
      if (!res.ok) {
        staticModeNotice = true;
        repositories = [...BUILT_IN_REPOSITORIES];
        renderRepositories();
        return;
      }
      const data = await res.json();
      if (Array.isArray(data?.repositories)) {
        repositories = data.repositories as ApplinRepositoryItem[];
        staticModeNotice = false;
        if (repoStatusEl) clearEl(repoStatusEl);
        renderRepositories();
        return;
      }
    } catch {
      // Static host or offline fallback.
    }
    staticModeNotice = true;
    repositories = [...BUILT_IN_REPOSITORIES];
    renderRepositories();
  }

  async function handleRemoveRepository(id: string): Promise<void> {
    const lang = currentLang();
    try {
      const res = await fetch(`${reposEndpoint}?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { accept: "application/json" },
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const errView = extractAdminError(body, res.status, lang);
        if (repoStatusEl) renderAdminErrorAlert(repoStatusEl, errView);
        showToast({ kind: "error", message: errView.message, detail: errView.hint ?? undefined, lang });
        return;
      }
      const data = await res.json().catch(() => null);
      if (Array.isArray(data?.repositories)) {
        repositories = data.repositories as ApplinRepositoryItem[];
      } else {
        repositories = repositories.filter((r) => r.id !== id);
      }
      renderRepositories();
      showToast({ kind: "success", message: tAdmin("applins.reposRemovedToast", lang), lang });
    } catch (err) {
      const errView = extractAdminError(err, undefined, lang);
      if (repoStatusEl) renderAdminErrorAlert(repoStatusEl, errView);
      showToast({ kind: "error", message: errView.message, lang });
    }
  }

  repoForm?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!repoUrlInput) return;
    const lang = currentLang();
    const url = repoUrlInput.value.trim();
    const name = repoNameInput?.value.trim() || undefined;
    if (!url) return;

    if (repoStatusEl) clearEl(repoStatusEl);

    try {
      const res = await fetch(reposEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ url, name }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        const errView = extractAdminError(body, res.status, lang);
        if (repoStatusEl) renderAdminErrorAlert(repoStatusEl, errView);
        showToast({ kind: "error", message: errView.message, detail: errView.hint ?? undefined, lang });
        return;
      }
      if (Array.isArray(body?.repositories)) {
        repositories = body.repositories as ApplinRepositoryItem[];
      }
      repoUrlInput.value = "";
      if (repoNameInput) repoNameInput.value = "";
      staticModeNotice = false;
      renderRepositories();
      showToast({ kind: "success", message: tAdmin("applins.reposAddedToast", lang), lang });
    } catch (err) {
      const errView = extractAdminError(err, undefined, lang);
      if (repoStatusEl) renderAdminErrorAlert(repoStatusEl, errView);
      showToast({ kind: "error", message: errView.message, lang });
    }
  });

  catalogSearchInput?.addEventListener("input", () => {
    searchQuery = catalogSearchInput.value;
    renderCatalog();
  });

  for (const btn of filterButtons) {
    btn.addEventListener("click", () => {
      const next = (btn.getAttribute("data-plg-category") || "all") as ApplinCategory;
      activeCategory = next;
      for (const other of filterButtons) {
        other.setAttribute("aria-pressed", other === btn ? "true" : "false");
      }
      renderCatalog();
    });
  }

  function renderResult(
    result: {
      valid: boolean;
      effectiveTier: PluginTrustTier;
      pluginId: string | null;
      version: string | null;
      publisherDid: string | null;
      reasons: string[];
    },
    badge: { label: string; description: string; tone: string }
  ): void {
    if (!resultBox || !resultBadge || !resultTitle || !resultDesc || !resultReasons) return;
    const lang = currentLang();
    resultBadge.className = `plg-badge plg-badge-${badge.tone}`;
    resultBadge.textContent = badge.label;
    resultTitle.textContent = result.pluginId
      ? `${result.pluginId}${result.version ? `@${result.version}` : ""}`
      : tAdmin("applins.verifyResultFallback", lang);
    resultDesc.textContent = result.publisherDid
      ? `${badge.description} DID: ${result.publisherDid}`
      : badge.description;

    clearEl(resultReasons);
    for (const reason of result.reasons) {
      const li = document.createElement("li");
      li.textContent = reason;
      resultReasons.appendChild(li);
    }

    resultBox.className = result.valid ? "plg-result plg-result-ok" : "plg-result plg-result-err";
    resultBox.hidden = false;
  }

  clearBtn?.addEventListener("click", () => {
    if (manifestInput) manifestInput.value = "";
    if (signatureInput) signatureInput.value = "";
    if (resultBox) resultBox.hidden = true;
  });

  form?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!manifestInput) return;

    const manifestRaw = manifestInput.value.trim();
    const sigRaw = signatureInput?.value.trim() ?? "";

    let signatureEnvelope: Record<string, unknown> | null = null;
    if (sigRaw) {
      try {
        signatureEnvelope = JSON.parse(sigRaw);
      } catch {
        const badge = getTrustBadgeMeta("invalid");
        renderResult(
          {
            valid: false,
            effectiveTier: "invalid",
            pluginId: null,
            version: null,
            publisherDid: null,
            reasons: ["invalid_signature_json"],
          },
          badge
        );
        return;
      }
    }

    const isV2Envelope = signatureEnvelope?.schema === PLUGIN_SIGNATURE_V2_SCHEMA;

    let manifest: Record<string, unknown> | null = null;
    if (manifestRaw) {
      try {
        manifest = JSON.parse(manifestRaw);
      } catch {
        const badge = getTrustBadgeMeta("invalid");
        renderResult(
          {
            valid: false,
            effectiveTier: "invalid",
            pluginId: null,
            version: null,
            publisherDid: null,
            reasons: ["invalid_manifest_json"],
          },
          badge
        );
        return;
      }
    } else if (!isV2Envelope) {
      const badge = getTrustBadgeMeta("invalid");
      renderResult(
        {
          valid: false,
          effectiveTier: "invalid",
          pluginId: null,
          version: null,
          publisherDid: null,
          reasons: ["invalid_manifest_json"],
        },
        badge
      );
      return;
    }

    // Try server endpoint first on active nodes (supports full ML-DSA-65 verification);
    // fall back to isomorphic client verification on static hosts.
    try {
      const res = await fetch(verifyEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ manifest, signatureEnvelope }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.result && data?.badge) {
          renderResult(data.result, data.badge);
          return;
        }
      }
    } catch {
      // Static host / offline fallback below.
    }

    if (isV2Envelope && signatureEnvelope) {
      const v2 = await verifyPluginSignature(signatureEnvelope, { requirePqc: true });
      const tier: PluginTrustTier = v2.ok ? "verified" : "invalid";
      renderResult(
        {
          valid: v2.ok,
          effectiveTier: tier,
          pluginId: v2.pluginId,
          version: v2.version,
          publisherDid: v2.publisherDid,
          reasons: v2.ok ? [] : [v2.reason],
        },
        getTrustBadgeMeta(tier)
      );
      return;
    }

    const result = await verifyPluginTrust({ manifest, signatureEnvelope });
    const badge = getTrustBadgeMeta(result.effectiveTier);
    renderResult(result, badge);
  });

  window.addEventListener(ADMIN_UI_LANG_EVENT, () => {
    renderRepositories();
    renderCatalog();
  });

  renderRepositories();
  renderCatalog();
  void loadRepositories();
}
