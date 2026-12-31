/**
 * Renderizador DOM seguro (cliente) para superficies `portaless-ui/v1`.
 *
 * - Valida fail-closed con `validateUiSurface()` de `@portaless/plugin-sdk/ui`
 *   antes de tocar el DOM: un payload inválido NUNCA se renderiza con sus datos.
 * - CSP A-07 estricto: solo `document.createElement`, `textContent`,
 *   `setAttribute` con allowlist y `replaceChildren`. Cero sinks crudos de
 *   HTML, cero atributos de estilo inline y cero manejadores de eventos
 *   inline.
 * - URLs: solo se emite `href` cuando `isSafeUiHref()` acepta el valor
 *   (https:// sin credenciales o ruta relativa `/...` de slash simple).
 * - Localización en/en/es/zh/pt con fallback del SDK (`resolveUiText`).
 * - `tier: "pro"` (y "simple") se refleja como `data-admin-tier` en el bloque.
 * - Las acciones con `actionId` (actions, rowActions y forms) NO ejecutan
 *   código del plugin en el navegador: disparan el callback `onAction` del
 *   host, que decide cómo despachar (p. ej. POST /admin/api/plugins/run).
 */

import {
  isSafeUiHref,
  resolveUiText,
  validateUiSurface,
  type UiActionItem,
  type UiBlock,
  type UiFieldSchema,
  type UiLocale,
  type UiLocalizedText,
  type UiSurface,
} from "@portaless/plugin-sdk/ui";

export interface UiActionDispatch {
  /** Identificador de acción administrativa (allowlist del host). */
  actionId: string;
  /** Parámetros declarados por el plugin + valores del formulario/fila. */
  params: Record<string, string | number | boolean>;
  /** Origen del despacho: botón de acción, acción de fila o envío de form. */
  source: "action" | "rowAction" | "form";
  /** Id del formulario cuando source === "form". */
  formId?: string;
}

export interface UiRendererOptions {
  locale?: UiLocale;
  doc?: Document;
  /** Callback controlado del host para acciones con `actionId`. */
  onAction?: (dispatch: UiActionDispatch) => void;
}

export interface UiRenderResult {
  ok: boolean;
  errors: string[];
}

const ATTR_ALLOWLIST = new Set([
  "class",
  "href",
  "action",
  "method",
  "type",
  "name",
  "value",
  "placeholder",
  "for",
  "id",
  "role",
  "open",
  "data-admin-tier",
  "data-pua-action-id",
  "data-pua-form-id",
  "data-pua-field",
  "data-pua-surface",
  "data-pua-slot",
  "tabindex",
  "autocomplete",
  "aria-label",
  "aria-live",
  "colspan",
  "scope",
  "required",
  "checked",
  "maxlength",
]);

function setAttr(el: Element, name: string, value: string): void {
  if (!ATTR_ALLOWLIST.has(name)) return;
  el.setAttribute(name, value);
}

function resolve(text: UiLocalizedText | undefined, locale: UiLocale): string {
  if (text === undefined || text === null) return "";
  return resolveUiText(text, locale);
}

function applyTier(el: Element, tier: string | undefined): void {
  if (tier === "pro" || tier === "simple") {
    setAttr(el, "data-admin-tier", tier);
  }
}

function makeEl(doc: Document, tag: string, className?: string, text?: string): HTMLElement {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Callout de error estructurado: se renderiza con datos del validador, nunca con el payload inválido. */
export function renderUiError(
  container: HTMLElement,
  errors: string[],
  opts: { locale?: UiLocale; doc?: Document; title?: string } = {}
): void {
  const doc = opts.doc ?? container.ownerDocument;
  const locale = opts.locale ?? "en";
  const box = makeEl(doc, "div", "pua-callout pua-tone-err");
  setAttr(box, "role", "alert");
  const title = makeEl(
    doc,
    "p",
    "pua-callout-title",
    opts.title ??
      (locale === "es"
        ? "Superficie UI inválida (rechazada fail-closed)"
        : "Invalid UI surface (rejected fail-closed)")
  );
  box.appendChild(title);
  const list = makeEl(doc, "ul", "pua-error-list");
  for (const err of errors.slice(0, 12)) {
    list.appendChild(makeEl(doc, "li", undefined, err));
  }
  box.appendChild(list);
  container.replaceChildren(box);
}

function renderActionItem(
  doc: Document,
  item: UiActionItem,
  locale: UiLocale,
  source: "action" | "rowAction",
  onAction: UiRendererOptions["onAction"],
  extraParams: Record<string, string | number | boolean> = {}
): HTMLElement {
  const label = resolve(item.label, locale);
  const variant = item.variant ?? "ghost";
  if (item.actionId) {
    const btn = makeEl(doc, "button", `pua-btn pua-btn-${variant}`, label);
    setAttr(btn, "type", "button");
    setAttr(btn, "data-pua-action-id", item.actionId);
    btn.addEventListener("click", () => {
      onAction?.({
        actionId: item.actionId as string,
        params: { ...(item.params ?? {}), ...extraParams },
        source,
      });
    });
    return btn;
  }
  // href: solo se emite si el SDK lo declara seguro (doble chequeo fail-closed).
  const href = item.href;
  if (typeof href === "string" && isSafeUiHref(href)) {
    const a = makeEl(doc, "a", `pua-btn pua-btn-${variant}`, label);
    setAttr(a, "href", href);
    return a;
  }
  // Fail-closed: ni actionId ni href seguro → texto plano, nunca navegación.
  return makeEl(doc, "span", "pua-btn pua-btn-disabled", label);
}

function collectFormValues(form: HTMLFormElement): Record<string, string | number | boolean> {
  const params: Record<string, string | number | boolean> = {};
  const fields = form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    "[data-pua-field]"
  );
  for (const field of Array.from(fields)) {
    const name = field.getAttribute("name");
    if (!name) continue;
    const tag = field.tagName.toUpperCase();
    const type = (field.getAttribute("type") ?? "").toLowerCase();
    const value = (field as HTMLInputElement).value;
    if (tag === "INPUT" && type === "checkbox") {
      params[name] = Boolean((field as HTMLInputElement).checked);
    } else if (tag === "INPUT" && type === "number") {
      const num = Number(value);
      params[name] = value === "" || Number.isNaN(num) ? "" : num;
    } else {
      params[name] = value ?? "";
    }
  }
  return params;
}

function renderField(doc: Document, field: UiFieldSchema, locale: UiLocale): HTMLElement {
  const wrap = makeEl(doc, "label", "pua-field");
  const labelText = resolve(field.label, locale);
  const span = makeEl(doc, "span", "pua-field-label", labelText);
  wrap.appendChild(span);

  const name = field.name;
  const common: Array<[string, string]> = [["name", name]];
  if (field.required) common.push(["required", "required"]);
  if (typeof field.maxLength === "number" && field.maxLength > 0) {
    common.push(["maxlength", String(field.maxLength)]);
  }
  const placeholder = resolve(field.placeholder, locale);

  let input: HTMLElement;
  if (field.type === "textarea") {
    input = makeEl(doc, "textarea", "pua-input");
    if (placeholder) setAttr(input, "placeholder", placeholder);
  } else if (field.type === "select") {
    input = makeEl(doc, "select", "pua-input");
    for (const opt of field.options ?? []) {
      const option = makeEl(doc, "option", undefined, resolve(opt.label, locale));
      setAttr(option, "value", opt.value);
      input.appendChild(option);
    }
  } else {
    input = makeEl(doc, "input", "pua-input");
    const type = field.type === "hidden" ? "hidden" : field.type;
    setAttr(input, "type", type);
    if (placeholder && field.type !== "hidden") setAttr(input, "placeholder", placeholder);
    if (field.type === "checkbox") setAttr(input, "value", "1");
  }
  for (const [k, v] of common) setAttr(input, k, v);
  setAttr(input, "data-pua-field", "1");
  if (field.honeypot === true) {
    input.className = `${input.className} pua-hp`.trim();
    setAttr(input, "tabindex", "-1");
    setAttr(input, "autocomplete", "off");
  }
  wrap.appendChild(input);
  return wrap;
}

function renderBlock(
  doc: Document,
  block: UiBlock,
  locale: UiLocale,
  onAction: UiRendererOptions["onAction"],
  depth: number
): HTMLElement {
  switch (block.type) {
    case "heading": {
      const wrap = makeEl(doc, "div", "pua-block pua-block-heading");
      applyTier(wrap, block.tier);
      const el = makeEl(doc, block.level === 2 ? "h2" : "h3", "pua-heading", resolve(block.text, locale));
      wrap.appendChild(el);
      const subtitle = resolve(block.subtitle, locale);
      if (subtitle) wrap.appendChild(makeEl(doc, "p", "pua-heading-subtitle", subtitle));
      return wrap;
    }
    case "callout": {
      const el = makeEl(doc, "div", `pua-callout pua-tone-${block.tone}`);
      const title = resolve(block.title, locale);
      if (title) el.appendChild(makeEl(doc, "p", "pua-callout-title", title));
      el.appendChild(makeEl(doc, "p", "pua-callout-body", resolve(block.body, locale)));
      const wrap = makeEl(doc, "div", "pua-block pua-block-callout");
      applyTier(wrap, block.tier);
      wrap.appendChild(el);
      return wrap;
    }
    case "metrics": {
      const el = makeEl(doc, "dl", "pua-metrics");
      for (const item of block.items) {
        const row = makeEl(doc, "div", "pua-metric");
        row.appendChild(makeEl(doc, "dt", "pua-metric-label", resolve(item.label, locale)));
        const dd = makeEl(doc, "dd", "pua-metric-value pua-num");
        dd.textContent = item.unit ? `${item.value} ${item.unit}` : item.value;
        if (item.tone) dd.className = `pua-metric-value pua-num pua-tone-${item.tone}`;
        row.appendChild(dd);
        el.appendChild(row);
      }
      const wrap = makeEl(doc, "div", "pua-block pua-block-metrics");
      applyTier(wrap, block.tier);
      wrap.appendChild(el);
      return wrap;
    }
    case "badge": {
      const el = makeEl(
        doc,
        "span",
        `pua-badge pua-tone-${block.tone ?? "neutral"}${block.mono ? " pua-mono" : ""}`,
        resolve(block.label, locale)
      );
      const wrap = makeEl(doc, "div", "pua-block pua-block-badge");
      applyTier(wrap, block.tier);
      wrap.appendChild(el);
      return wrap;
    }
    case "keyValue": {
      const el = makeEl(doc, "dl", "pua-kv");
      for (const item of block.items) {
        const row = makeEl(doc, "div", "pua-kv-row");
        row.appendChild(makeEl(doc, "dt", "pua-kv-label", resolve(item.label, locale)));
        row.appendChild(
          makeEl(doc, "dd", `pua-kv-value${item.mono ? " pua-mono" : ""}`, item.value)
        );
        el.appendChild(row);
      }
      const wrap = makeEl(doc, "div", "pua-block pua-block-keyvalue");
      applyTier(wrap, block.tier);
      wrap.appendChild(el);
      return wrap;
    }
    case "table": {
      const el = makeEl(doc, "table", "pua-table");
      const caption = resolve(block.caption, locale);
      if (caption) el.appendChild(makeEl(doc, "caption", "pua-table-caption", caption));
      const thead = makeEl(doc, "thead");
      const headRow = makeEl(doc, "tr");
      for (const col of block.columns) {
        const th = makeEl(doc, "th", col.numeric ? "pua-num" : undefined, resolve(col.label, locale));
        setAttr(th, "scope", "col");
        headRow.appendChild(th);
      }
      if (block.rowActions && block.rowActions.length > 0) {
        const th = makeEl(doc, "th", "pua-col-actions");
        setAttr(th, "scope", "col");
        headRow.appendChild(th);
      }
      thead.appendChild(headRow);
      el.appendChild(thead);
      const tbody = makeEl(doc, "tbody");
      for (const row of block.rows) {
        const tr = makeEl(doc, "tr");
        const rowParams: Record<string, string | number | boolean> = {};
        for (const col of block.columns) {
          const raw = row[col.key];
          const text =
            raw === null || raw === undefined ? "" : String(raw);
          if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") {
            rowParams[col.key] = raw;
          }
          const td = makeEl(
            doc,
            "td",
            `${col.numeric ? "pua-num" : ""}${col.mono ? " pua-mono" : ""}`.trim() || undefined,
            text
          );
          tr.appendChild(td);
        }
        if (block.rowActions && block.rowActions.length > 0) {
          const td = makeEl(doc, "td", "pua-col-actions");
          for (const action of block.rowActions) {
            td.appendChild(renderActionItem(doc, action, locale, "rowAction", onAction, rowParams));
          }
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      el.appendChild(tbody);
      const wrap = makeEl(doc, "div", "pua-block pua-block-table");
      applyTier(wrap, block.tier);
      wrap.appendChild(el);
      return wrap;
    }
    case "disclosure": {
      const el = makeEl(doc, "details", "pua-disclosure");
      if (block.defaultOpen === true) setAttr(el, "open", "open");
      el.appendChild(makeEl(doc, "summary", "pua-disclosure-summary", resolve(block.summary, locale)));
      const body = makeEl(doc, "div", "pua-disclosure-body");
      for (const inner of block.blocks) {
        body.appendChild(renderBlock(doc, inner, locale, onAction, depth + 1));
      }
      el.appendChild(body);
      const wrap = makeEl(doc, "div", "pua-block pua-block-disclosure");
      applyTier(wrap, block.tier);
      wrap.appendChild(el);
      return wrap;
    }
    case "form": {
      const el = makeEl(doc, "form", "pua-form");
      setAttr(el, "data-pua-form-id", block.formId);
      if (block.actionId) setAttr(el, "data-pua-action-id", block.actionId);
      // F-08: formulario de envío HTTP real cuando hay `action` valida y NO
      // hay `actionId` — el navegador POSTea de forma nativa (0 JS de
      // cliente). Con `actionId` se conserva el despacho por callback.
      const httpAction =
        !block.actionId && typeof block.action === "string" && isSafeUiHref(block.action)
          ? block.action
          : null;
      if (httpAction) {
        setAttr(el, "action", httpAction);
        setAttr(el, "method", "post");
      }
      for (const field of block.fields) {
        el.appendChild(renderField(doc, field, locale));
      }
      if (block.honeypotField) {
        const hp = makeEl(doc, "input", "pua-hp");
        setAttr(hp, "type", "text");
        setAttr(hp, "name", block.honeypotField);
        setAttr(hp, "tabindex", "-1");
        setAttr(hp, "autocomplete", "off");
        setAttr(hp, "data-pua-field", "1");
        el.appendChild(hp);
      }
      const actions = makeEl(doc, "div", "pua-form-actions");
      const submit = makeEl(
        doc,
        "button",
        "pua-btn pua-btn-primary",
        resolve(block.submitLabel, locale)
      );
      setAttr(submit, "type", "submit");
      actions.appendChild(submit);
      el.appendChild(actions);
      el.addEventListener("submit", (event) => {
        // F-08: en un formulario de envío HTTP (action sin actionId) NO se
        // cancela el submit — el navegador hace el POST nativo.
        if (httpAction) return;
        event.preventDefault();
        const actionId = block.actionId;
        if (actionId && onAction) {
          onAction({
            actionId,
            params: collectFormValues(el as HTMLFormElement),
            source: "form",
            formId: block.formId,
          });
        }
      });
      const wrap = makeEl(doc, "div", "pua-block pua-block-form");
      applyTier(wrap, block.tier);
      wrap.appendChild(el);
      return wrap;
    }
    case "actions": {
      const el = makeEl(doc, "div", "pua-actions");
      for (const item of block.items) {
        el.appendChild(renderActionItem(doc, item, locale, "action", onAction));
      }
      const wrap = makeEl(doc, "div", "pua-block pua-block-actions");
      applyTier(wrap, block.tier);
      wrap.appendChild(el);
      return wrap;
    }
    case "empty": {
      const el = makeEl(doc, "div", "pua-empty");
      el.appendChild(makeEl(doc, "p", "pua-empty-title", resolve(block.title, locale)));
      el.appendChild(makeEl(doc, "p", "pua-empty-body", resolve(block.body, locale)));
      if (block.action) {
        el.appendChild(renderActionItem(doc, block.action, locale, "action", onAction));
      }
      const wrap = makeEl(doc, "div", "pua-block pua-block-empty");
      applyTier(wrap, block.tier);
      wrap.appendChild(el);
      return wrap;
    }
    default: {
      // Fail-closed: tipo desconocido nunca debería llegar tras validateUiSurface.
      const el = makeEl(doc, "div", "pua-callout pua-tone-err");
      el.textContent = "unknown_block_type";
      return el;
    }
  }
}

/**
 * Valida y renderiza una superficie `portaless-ui/v1` dentro de `container`.
 * Devuelve `{ ok: false, errors }` (y renderiza un callout de error
 * estructurado) cuando el payload no supera `validateUiSurface`.
 */
export function renderUiSurface(
  raw: unknown,
  container: HTMLElement,
  opts: UiRendererOptions = {}
): UiRenderResult {
  const doc = opts.doc ?? container.ownerDocument;
  const locale = opts.locale ?? "en";
  const validation = validateUiSurface(raw);
  if (!validation.valid) {
    renderUiError(container, validation.errors, { locale, doc });
    return { ok: false, errors: validation.errors };
  }
  const surface = raw as UiSurface;
  const root = makeEl(doc, "div", "pua-root");
  setAttr(root, "data-pua-surface", surface.surface);
  if (surface.slot) setAttr(root, "data-pua-slot", surface.slot);
  const title = resolve(surface.title, locale);
  if (title) root.appendChild(makeEl(doc, "h2", "pua-surface-title", title));
  const blocks = makeEl(doc, "div", "pua-blocks");
  for (const block of surface.blocks) {
    blocks.appendChild(renderBlock(doc, block, locale, opts.onAction, 0));
  }
  root.appendChild(blocks);
  container.replaceChildren(root);
  return { ok: true, errors: [] };
}
