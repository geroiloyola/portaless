/**
 * Controlador cliente de /admin/plugins/app/ (consola de un Applin).
 *
 * - Lee `?id=<pluginId>` en cliente (la página es 100 % estática: output
 *   "static"; no hay SSR por request). Valida el id con `isSafeUiIdentifier`
 *   de `@portaless/plugin-sdk/ui` (fail-closed).
 * - Ejecuta POST /admin/api/plugins/run con `{ plugin, payload }`. El código
 *   NUNCA viaja desde el navegador: el endpoint resuelve el artefacto
 *   registrado y reverifica su SHA-256 antes de ejecutar.
 * - Si la respuesta trae `ui` (schema "portaless-ui/v1"), la renderiza con
 *   renderUiSurface() (validación fail-closed + DOM seguro). Si devuelve JSON
 *   puro, lo muestra en una tarjeta editorial colapsable (<details> + <pre>
 *   con textContent): nunca inyecta HTML.
 * - Las acciones `actionId` de la superficie se re-despachan como un nuevo
 *   POST /admin/api/plugins/run con `{ plugin, payload: { action, params } }`.
 * - En Modo GitHub Pages ($0) el endpoint no existe: muestra el aviso
 *   editorial en los 4 idiomas sin errores 404 ruidosos.
 * - CSP A-07 estricto: createElement / textContent / replaceChildren.
 */

import { isSafeUiIdentifier, type UiLocale } from "@portaless/plugin-sdk/ui";
import { getTrustBadgeMeta } from "../plugin-trust";
import { ADMIN_UI_LANG_EVENT, readAdminUiLang, tAdmin, type AdminUiLang } from "./i18n";
import { renderUiSurface } from "./ui-surface-renderer";
import { BUILT_IN_CATALOG, type ApplinCatalogItem } from "./plugins-controller";

const UI_LOCALES: readonly UiLocale[] = ["en", "es", "zh", "pt"];

function toUiLocale(lang: AdminUiLang): UiLocale {
  return (UI_LOCALES as readonly string[]).includes(lang) ? (lang as UiLocale) : "en";
}

function clearEl(el: Element | null): void {
  if (!el) return;
  while (el.firstChild) el.removeChild(el.firstChild);
}

function makeEl(doc: Document, tag: string, className?: string, text?: string): HTMLElement {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function renderIdentity(
  container: HTMLElement,
  item: ApplinCatalogItem | null,
  rawId: string,
  lang: AdminUiLang
): void {
  const doc = container.ownerDocument;
  clearEl(container);
  if (!item) {
    container.appendChild(makeEl(doc, "p", "plg-help", tAdmin("applins.appUnknownId", lang)));
    const code = makeEl(doc, "p", "plg-row-meta");
    const codeEl = makeEl(doc, "code", undefined, rawId);
    code.appendChild(codeEl);
    container.appendChild(code);
    return;
  }
  const meta = getTrustBadgeMeta(item.tier);
  const article = makeEl(doc, "article", "plg-row");
  article.setAttribute("data-applin-id", item.id);

  const titleRow = makeEl(doc, "div", "plg-row-title");
  titleRow.appendChild(makeEl(doc, "strong", undefined, item.name));
  const badge = makeEl(doc, "span", `plg-badge plg-badge-${meta.tone}`, meta.label);
  titleRow.appendChild(badge);
  article.appendChild(titleRow);

  const metaP = makeEl(doc, "p", "plg-row-meta");
  metaP.appendChild(makeEl(doc, "code", undefined, `${item.id}@${item.version}`));
  metaP.appendChild(doc.createTextNode(` — ${item.description}`));
  article.appendChild(metaP);

  const capsRow = makeEl(doc, "div", "plg-caps-row");
  capsRow.setAttribute("aria-label", tAdmin("applins.permissionsLabel", lang));
  for (const cap of item.capabilities) {
    capsRow.appendChild(makeEl(doc, "span", "plg-cap-chip", cap));
  }
  article.appendChild(capsRow);

  const didP = makeEl(doc, "p", "plg-row-did", "DID: ");
  didP.appendChild(makeEl(doc, "code", undefined, item.did));
  article.appendChild(didP);

  container.appendChild(article);
}

/** Tarjeta editorial colapsable para resultados JSON puros (nunca HTML). */
function renderJsonResult(container: HTMLElement, data: unknown, lang: AdminUiLang): void {
  const doc = container.ownerDocument;
  clearEl(container);
  const details = makeEl(doc, "details", "pua-disclosure");
  details.setAttribute("open", "open");
  details.appendChild(makeEl(doc, "summary", "pua-disclosure-summary", tAdmin("applins.appResultHeading", lang)));
  const pre = makeEl(doc, "pre", "pua-mono");
  pre.textContent = JSON.stringify(data, null, 2);
  const body = makeEl(doc, "div", "pua-disclosure-body");
  body.appendChild(pre);
  details.appendChild(body);
  container.appendChild(details);
}

function renderError(container: HTMLElement, message: string): void {
  const doc = container.ownerDocument;
  clearEl(container);
  const box = makeEl(doc, "div", "pua-callout pua-tone-err");
  box.setAttribute("role", "alert");
  box.appendChild(makeEl(doc, "p", "pua-callout-body", message));
  container.appendChild(box);
}

export function initApplinAppPage(): void {
  const root = document.getElementById("plg-app-root");
  if (!root) return;
  const base = (root.getAttribute("data-base") || "/").replace(/\/$/, "");
  const runEndpoint = `${base}/admin/api/plugins/run`;

  const identityEl = document.getElementById("plg-app-identity");
  const noticeEl = document.getElementById("plg-app-static-notice");
  const form = document.getElementById("plg-app-run-form") as HTMLFormElement | null;
  const payloadEl = document.getElementById("plg-app-payload") as HTMLTextAreaElement | null;
  const resultEl = document.getElementById("plg-app-result");
  if (!identityEl || !resultEl) return;

  let lang = readAdminUiLang();
  let pluginId: string | null = null;
  let staticHost = false;

  const params = new URLSearchParams(window.location.search);
  const rawId = params.get("id") ?? "";
  if (isSafeUiIdentifier(rawId)) {
    pluginId = rawId;
  }

  const catalogItem = pluginId
    ? BUILT_IN_CATALOG.find((item) => item.id === pluginId) ?? null
    : null;

  function renderAll(): void {
    renderIdentity(identityEl, catalogItem, rawId, lang);
  }

  function showStaticNotice(): void {
    staticHost = true;
    if (noticeEl) noticeEl.hidden = false;
  }

  async function runPlugin(payload: unknown): Promise<void> {
    if (!pluginId || !resultEl) return;
    if (staticHost) {
      renderError(resultEl, tAdmin("applins.appStaticNotice", lang));
      return;
    }
    let res: Response;
    try {
      res = await fetch(runEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ plugin: pluginId, payload }),
      });
    } catch {
      showStaticNotice();
      renderError(resultEl, tAdmin("applins.appStaticNotice", lang));
      return;
    }
    if (res.status === 404 || res.status === 405) {
      // Host estático: functions/ no está desplegado. Aviso editorial, sin ruido.
      showStaticNotice();
      renderError(resultEl, tAdmin("applins.appStaticNotice", lang));
      return;
    }
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      renderError(resultEl, tAdmin("applins.appError", lang));
      return;
    }
    if (!res.ok) {
      const message =
        data && typeof data === "object" && typeof (data as { message?: unknown }).message === "string"
          ? (data as { message: string }).message
          : tAdmin("applins.appError", lang);
      renderError(resultEl, message);
      return;
    }
    const ui =
      data && typeof data === "object" ? (data as { ui?: unknown }).ui : undefined;
    if (ui && typeof ui === "object" && (ui as { schema?: unknown }).schema === "portaless-ui/v1") {
      renderUiSurface(ui, resultEl, {
        locale: toUiLocale(lang),
        onAction: (dispatch) => {
          void runPlugin({ action: dispatch.actionId, params: dispatch.params });
        },
      });
      return;
    }
    renderJsonResult(resultEl, data, lang);
  }

  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    let payload: unknown = null;
    const raw = payloadEl?.value.trim() ?? "";
    if (raw) {
      try {
        payload = JSON.parse(raw);
      } catch {
        if (resultEl) renderError(resultEl, tAdmin("applins.appError", lang));
        return;
      }
    }
    void runPlugin(payload);
  });

  window.addEventListener(ADMIN_UI_LANG_EVENT, () => {
    lang = readAdminUiLang();
    renderAll();
  });

  renderAll();
}
