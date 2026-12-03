import type { AdminMode } from "../admin-capabilities";
import { ADMIN_COPY } from "./copy.es";

const REASON_LABELS: Record<string, string> = {
  no_valid_manifest_found: "Todavía no encontramos un manifiesto APW válido en tu DNS.",
};

const IDENTITY_REASON_LABELS: Record<string, string> = {
  no_txt_records: "Todavía no hay ningún registro TXT _apw publicado.",
  no_valid_manifest_found: "El registro TXT publicado no es un manifiesto APW válido.",
  manifest_without_key:
    "El registro TXT publicado no incluye la huella de tu clave (k). Reemplazalo por el valor de abajo.",
  did_document_unreachable: "No pudimos leer /.well-known/did.json en tu dominio.",
  invalid_did_document: "El documento /.well-known/did.json de tu dominio no es válido.",
  did_mismatch: "El documento /.well-known/did.json pertenece a otro dominio.",
  key_mismatch:
    "La clave publicada en el TXT no coincide con la de tu sitio. Si rotaste la clave, reemplazá el TXT por el valor de abajo.",
};

const RISK_LEVELS = ["alto", "medio", "bajo"] as const;

interface ApwTxtRecord {
  name: string;
  value: string;
  bytes?: number;
  withinLimit?: boolean;
}

interface ApwIdentity {
  did: string;
  k: string;
  h?: string;
  verified?: boolean;
  reason?: string;
}

interface ApwAnchor {
  status: string;
  localSeq?: number;
}

interface ApwStatusResponse {
  verified?: boolean;
  domain?: string;
  reason?: string;
  manifest?: { k?: string; h?: string };
  identity?: ApwIdentity;
  anchor?: ApwAnchor;
  txtRecord?: ApwTxtRecord;
}

function updateTrustSealUI(state: "verified" | "unanchored" | "stale", did?: string): void {
  const seals = document.querySelectorAll<HTMLElement>("[data-ad-trust-seal]");
  const labelText =
    state === "verified"
      ? ADMIN_COPY.trustSeal.verified
      : state === "stale"
        ? ADMIN_COPY.trustSeal.stale
        : ADMIN_COPY.trustSeal.unanchored;

  for (const seal of seals) {
    seal.dataset.trustState = state;
    const label = seal.querySelector<HTMLElement>(".ad-trust-label");
    if (label) label.textContent = labelText;
    if (did) {
      const didEl = seal.querySelector<HTMLElement>("[data-ad-trust-did]");
      if (didEl) didEl.textContent = did;
    }
  }
}

function staleTxtMessage(data: ApwStatusResponse): string | null {
  const identity = data.identity;
  if (!identity || !data.manifest) return null;
  if (data.manifest.k !== identity.k) {
    return "Tu registro TXT está desactualizado: no incluye la huella de tu clave actual. Reemplazá el valor por el de abajo (no hace falta crear un registro nuevo).";
  }
  if (identity.h && data.manifest.h !== identity.h) {
    return "Tu historial tiene entradas nuevas que todavía no están ancladas en el DNS. Reemplazá el valor del TXT por el de abajo para anclarlas.";
  }
  return null;
}

export interface DeskNodeSummaryState {
  mode: AdminMode;
  identityStatus: string;
  highRiskCount: number | null;
}

function updateNodeSummaryLine(state: DeskNodeSummaryState): void {
  const summaryEl = document.querySelector<HTMLElement>("[data-ad-node-summary]");
  if (!summaryEl) return;

  if (state.mode === "github") {
    summaryEl.textContent = ADMIN_COPY.desk.nodeDetails.githubSummary;
    return;
  }

  const modePrefix = state.mode === "cloudflare" ? "Cloudflare D1" : "Nodo privado";
  const parts = [modePrefix, state.identityStatus];
  if (state.highRiskCount !== null) {
    parts.push(
      `${state.highRiskCount} ${
        state.highRiskCount === 1 ? "capacidad de alto riesgo" : "capacidades de alto riesgo"
      }`
    );
  }
  summaryEl.textContent = parts.join(" · ");
}

export function bindApwCopyButtons(): void {
  document.querySelectorAll<HTMLButtonElement>(".ai-apw-copy-btn").forEach((btn) => {
    if (btn.dataset.adCopyBound === "1") return;
    btn.dataset.adCopyBound = "1";
    btn.addEventListener("click", async () => {
      const targetId = btn.dataset.copyTarget;
      const target = targetId ? document.getElementById(targetId) : null;
      if (!target) return;
      try {
        await navigator.clipboard.writeText(target.textContent || "");
        btn.textContent = "Copiado ✓";
      } catch {
        const range = document.createRange();
        range.selectNodeContents(target);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        btn.textContent = "Seleccionado: Ctrl+C";
      }
      window.setTimeout(() => {
        btn.textContent = "Copiar";
      }, 2000);
    });
  });
}

export async function checkApwStatus(
  mode: AdminMode,
  summaryState: DeskNodeSummaryState,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const apwDesc = document.getElementById("ai-apw-desc");
  const apwBadge = document.getElementById("ai-apw-badge");
  const apwIdentityBadge = document.getElementById("ai-apw-identity-badge");
  const apwBtn = document.getElementById("ai-apw-verify-btn") as HTMLButtonElement | null;
  const apwTxt = document.getElementById("ai-apw-txt");
  const apwTxtName = document.getElementById("ai-apw-txt-name");
  const apwTxtValue = document.getElementById("ai-apw-txt-value");
  const apwTxtDomain = document.getElementById("ai-apw-txt-domain");
  const apwTxtWarn = document.getElementById("ai-apw-txt-warn");
  const apwTxtStale = document.getElementById("ai-apw-txt-stale");
  const apwIdentity = document.getElementById("ai-apw-identity");
  const apwIdentityStatus = document.getElementById("ai-apw-identity-status");
  const apwIdentityDid = document.getElementById("ai-apw-identity-did");
  const apwIdentityK = document.getElementById("ai-apw-identity-k");
  const apwIdentityHRow = document.getElementById("ai-apw-identity-h-row");
  const apwIdentityH = document.getElementById("ai-apw-identity-h");
  const apwAnchorStatus = document.getElementById("ai-apw-anchor-status");

  if (!apwDesc || !apwBtn) return;

  if (mode === "github" || mode === "locked") {
    apwBtn.hidden = true;
    if (apwBadge) apwBadge.hidden = true;
    if (apwIdentityBadge) apwIdentityBadge.hidden = true;
    if (apwTxt) apwTxt.hidden = true;
    if (apwIdentity) apwIdentity.hidden = true;
    apwDesc.textContent = ADMIN_COPY.desk.nodeDetails.staticIdentityNote;
    updateTrustSealUI("unanchored");
    summaryState.identityStatus = "Sin anclar";
    updateNodeSummaryLine(summaryState);
    return;
  }

  function renderTxtRecord(txtRecord: ApwTxtRecord | undefined, domain: string, staleMessage: string | null) {
    if (!apwTxt || !apwTxtName || !apwTxtValue || !apwTxtDomain || !apwTxtWarn || !apwTxtStale) return;
    if (!txtRecord) {
      apwTxt.hidden = true;
      return;
    }
    apwTxtName.textContent = txtRecord.name;
    apwTxtValue.textContent = txtRecord.value;
    apwTxtDomain.textContent = domain;
    if (txtRecord.withinLimit === false) {
      apwTxtWarn.textContent = `Atención: el valor ocupa ${txtRecord.bytes} bytes, más que el límite práctico de 512 de un registro DNS. Algunos proveedores podrían rechazarlo.`;
      apwTxtWarn.hidden = false;
    } else {
      apwTxtWarn.hidden = true;
    }
    if (staleMessage) {
      apwTxtStale.textContent = staleMessage;
      apwTxtStale.hidden = false;
    } else {
      apwTxtStale.hidden = true;
    }
    apwTxt.hidden = false;
  }

  function renderIdentity(identity: ApwIdentity | undefined) {
    if (!apwIdentity || !apwIdentityBadge || !apwIdentityDid || !apwIdentityK || !apwIdentityHRow || !apwIdentityH || !apwIdentityStatus) {
      return;
    }
    if (!identity) {
      apwIdentity.hidden = true;
      apwIdentityBadge.hidden = true;
      return;
    }
    apwIdentityDid.textContent = identity.did;
    apwIdentityK.textContent = identity.k;
    if (identity.h) {
      apwIdentityH.textContent = identity.h;
      apwIdentityHRow.hidden = false;
    } else {
      apwIdentityHRow.hidden = true;
    }
    if (identity.verified) {
      apwIdentityStatus.textContent =
        "Identidad verificada: tu registro TXT y /.well-known/did.json publican la misma clave.";
      apwIdentityBadge.hidden = false;
    } else {
      const label =
        (identity.reason && IDENTITY_REASON_LABELS[identity.reason]) ||
        `Motivo: ${identity.reason ?? "desconocido"}.`;
      apwIdentityStatus.textContent = `Identidad todavía no verificada. ${label}`;
      apwIdentityBadge.hidden = true;
    }
    apwIdentity.hidden = false;
  }

  function renderAnchor(anchor: ApwAnchor | undefined) {
    if (!apwAnchorStatus) return;
    if (!anchor || anchor.status === "no_identity" || anchor.status === "no_history") {
      apwAnchorStatus.hidden = true;
      return;
    }
    const messages: Record<string, string> = {
      no_txt: "Todavía no hay registro TXT _apw publicado: tu historial no está anclado en el DNS.",
      txt_without_h: "Tu registro TXT existe pero no incluye `h`: el historial completo quedó sin anclar.",
      up_to_date: `Anclaje al día: el \`h\` publicado en el DNS corresponde a la entrada ${anchor.localSeq} del historial.`,
      stale: `Entradas nuevas sin anclar en el DNS: el TXT publica un \`h\` viejo (local actual: entrada ${anchor.localSeq}). Reemplazá el valor por el de abajo o corrí "dnslink/cli.mjs --anchor".`,
    };
    apwAnchorStatus.textContent = messages[anchor.status] ?? "";
    apwAnchorStatus.hidden = !messages[anchor.status];
  }

  apwBtn.hidden = false;
  apwBtn.disabled = true;
  apwBtn.textContent = "Verificando…";
  try {
    const res = await fetchImpl("/admin/api/apw-verification-status", { credentials: "same-origin" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as ApwStatusResponse;
    renderIdentity(data.identity);
    renderAnchor(data.anchor);
    if (data.verified) {
      const stale = staleTxtMessage(data);
      if (apwBadge) apwBadge.hidden = false;
      apwDesc.textContent = `Dominio verificado (${data.domain ?? ""}). Tu identidad APW ya es públicamente resoluble.`;
      if (stale) {
        apwBtn.hidden = false;
        renderTxtRecord(data.txtRecord, data.domain ?? "", stale);
        updateTrustSealUI("stale", data.identity?.did);
        summaryState.identityStatus = "Anclaje desactualizado";
      } else {
        apwBtn.hidden = true;
        if (apwTxt) apwTxt.hidden = true;
        updateTrustSealUI("verified", data.identity?.did);
        summaryState.identityStatus = "Identidad verificada";
      }
    } else {
      if (apwBadge) apwBadge.hidden = true;
      apwBtn.hidden = false;
      const reasonLabel =
        (data.reason && REASON_LABELS[data.reason]) || `Motivo: ${data.reason ?? "pendiente"}.`;
      apwDesc.textContent = `Registro TXT de Protocol APW no encontrado todavía en ${data.domain ?? "tu dominio"}. ${reasonLabel} Si ya lo agregaste, la propagación de DNS puede tardar minutos u horas. Podés seguir usando el panel con normalidad mientras tanto.`;
      renderTxtRecord(data.txtRecord, data.domain ?? "", null);
      updateTrustSealUI("unanchored", data.identity?.did);
      summaryState.identityStatus = "Sin anclar";
    }
  } catch {
    apwDesc.textContent =
      "No se pudo comprobar el estado de la verificación. Podés reintentar cuando quieras — el resto del panel funciona igual.";
    updateTrustSealUI("unanchored");
    summaryState.identityStatus = "Sin anclar";
  } finally {
    apwBtn.disabled = false;
    apwBtn.textContent = "Verificar ahora";
    updateNodeSummaryLine(summaryState);
  }
}

export async function loadRiskSummary(
  mode: AdminMode,
  summaryState: DeskNodeSummaryState,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const serverOnlyBlocks = document.querySelectorAll<HTMLElement>("[data-ad-node-server-only]");
  const isServerMode = mode === "node" || mode === "cloudflare";
  for (const block of serverOnlyBlocks) {
    block.hidden = !isServerMode;
  }

  if (!isServerMode) {
    summaryState.highRiskCount = null;
    updateNodeSummaryLine(summaryState);
    return;
  }

  const desc = document.getElementById("ai-risk-desc");
  const riskMapEl = document.getElementById("ai-risk-map");
  const riskById: Record<string, "alto" | "medio" | "bajo"> = riskMapEl
    ? JSON.parse(riskMapEl.textContent || "{}")
    : {};

  if (!desc) return;

  try {
    const res = await fetchImpl("/admin/permissions", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { grants?: Array<{ granted?: boolean; capabilityId?: string }> };
    const granted = new Set<string>();
    for (const grant of data.grants || []) {
      if (grant.granted && grant.capabilityId) granted.add(grant.capabilityId);
    }

    const counts = { alto: 0, medio: 0, bajo: 0 };
    for (const id of granted) {
      const risk = riskById[id];
      if (risk) counts[risk] += 1;
    }
    for (const risk of RISK_LEVELS) {
      const el = document.getElementById(`ai-risk-${risk}`);
      if (el) el.textContent = String(counts[risk]);
    }
    desc.textContent =
      counts.alto > 0
        ? `Hay ${counts.alto} ${counts.alto === 1 ? "capacidad" : "capacidades"} de alto riesgo concedidas. Revisá el Centro de Permisos.`
        : "Ninguna capacidad de alto riesgo está concedida.";
    summaryState.highRiskCount = counts.alto;
  } catch {
    desc.textContent =
      "No pudimos leer los permisos concedidos en este hosting (requiere un nodo con functions). El total por nivel del catálogo se muestra igual.";
    for (const risk of RISK_LEVELS) {
      const el = document.getElementById(`ai-risk-${risk}`);
      if (el) el.textContent = "—";
    }
    summaryState.highRiskCount = null;
  } finally {
    updateNodeSummaryLine(summaryState);
  }
}

export function initDeskNodeDetails(mode: AdminMode, fetchImpl: typeof fetch = fetch): void {
  const summaryState: DeskNodeSummaryState = {
    mode,
    identityStatus: "Sin anclar",
    highRiskCount: null,
  };
  bindApwCopyButtons();

  const apwBtn = document.getElementById("ai-apw-verify-btn") as HTMLButtonElement | null;
  if (apwBtn && apwBtn.dataset.adApwBound !== "1") {
    apwBtn.dataset.adApwBound = "1";
    apwBtn.addEventListener("click", () => {
      void checkApwStatus(summaryState.mode, summaryState, fetchImpl);
    });
  }

  void checkApwStatus(mode, summaryState, fetchImpl);
  void loadRiskSummary(mode, summaryState, fetchImpl);
}
