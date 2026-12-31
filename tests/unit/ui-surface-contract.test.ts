/**
 * Contrato del renderizador `portaless-ui/v1` (cliente, CSP A-07).
 *
 * Vitest corre en entorno node (sin jsdom/happy-dom en el repo), asi que el
 * test usa un DOM fake minimo que implementa solo lo que el renderizador
 * toca: createElement, className, textContent, setAttribute/getAttribute,
 * appendChild, replaceChildren, addEventListener/dispatch y
 * querySelectorAll("[data-pua-field]').
 */
import { describe, expect, it } from "vitest";
import { renderUiSurface, type UiActionDispatch } from "../../src/lib/admin/ui-surface-renderer";

type Listener = (event: { preventDefault?: () => void }) => void;

class FakeElement {
  tagName: string;
  className = "";
  textContent = "";
  value = "";
  checked = false;
  hidden = false;
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
  listeners = new Map<string, Listener[]>();
  ownerDocument: FakeDocument;

  constructor(doc: FakeDocument, tag: string) {
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? (this.attributes.get(name) as string) : null;
  }

  appendChild(child: FakeElement): FakeElement {
    this.children.push(child);
    return child;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children = [...nodes];
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatch(type: string, event: { preventDefault?: () => void } = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const attrMatch = selector.match(/^\[([a-z0-9-]+)\]$/i);
    const walk = (el: FakeElement): void => {
      for (const child of el.children) {
        if (attrMatch && child.attributes.has(attrMatch[1])) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

class FakeDocument {
  createElement(tag: string): FakeElement {
    return new FakeElement(this, tag);
  }
}

function makeContainer(): { doc: FakeDocument; container: FakeElement } {
  const doc = new FakeDocument();
  const container = new FakeElement(doc, "div");
  return { doc, container };
}

/** Recorre el arbol y concatena todo el texto (equivalente a textContent real). */
function textOf(el: FakeElement): string {
  return el.textContent + el.children.map(textOf).join("");
}

/** Busca descendientes por tag y/o clase. */
function findAll(el: FakeElement, tag?: string, classPart?: string): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (node: FakeElement): void => {
    for (const child of node.children) {
      const tagOk = !tag || child.tagName === tag.toUpperCase();
      const classOk = !classPart || child.className.split(/\s+/).includes(classPart);
      if (tagOk && classOk) out.push(child);
      walk(child);
    }
  };
  walk(el);
  return out;
}

function fullSurface(): Record<string, unknown> {
  return {
    schema: "portaless-ui/v1",
    surface: "admin",
    pluginId: "com-example",
    title: { en: "Console", es: "Consola", zh: "控制台", pt: "Console" },
    blocks: [
      { type: "heading", level: 2, text: "Head", subtitle: "Sub", tier: "pro" },
      { type: "callout", tone: "warn", title: "C", body: "B" },
      { type: "metrics", items: [{ label: "M", value: "42", unit: "ms", tone: "ok" }] },
      { type: "badge", label: "B", tone: "trust", mono: true },
      { type: "keyValue", items: [{ label: "K", value: "V", mono: true }] },
      {
        type: "table",
        caption: "Cap",
        columns: [
          { key: "name", label: "Name" },
          { key: "n", label: "N", numeric: true },
        ],
        rows: [{ name: "a", n: 1 }],
        rowActions: [{ label: "Row", actionId: "row-act", params: { x: 1 } }],
      },
      {
        type: "disclosure",
        summary: "More",
        defaultOpen: true,
        blocks: [{ type: "badge", label: "Inner" }],
      },
      {
        type: "form",
        formId: "f1",
        actionId: "submit-f1",
        fields: [
          { name: "email", type: "email", label: "Email", required: true },
          {
            name: "plan",
            type: "select",
            label: "Plan",
            options: [{ value: "a", label: "A" }],
          },
          { name: "bio", type: "textarea", label: "Bio" },
          { name: "age", type: "number", label: "Age" },
          { name: "opt", type: "checkbox", label: "Opt" },
          { name: "hid", type: "hidden", label: "Hid" },
        ],
        submitLabel: "Send",
        honeypotField: "website",
      },
      {
        type: "actions",
        items: [
          { label: "Go", variant: "primary", actionId: "do-it", params: { a: 1 } },
          { label: "Link", href: "https://example.com" },
          { label: "Rel", href: "/blog/x" },
        ],
      },
      {
        type: "empty",
        title: "Nothing",
        body: "Empty body",
        action: { label: "Create", actionId: "create-it" },
      },
    ],
  };
}

describe("ui-surface-renderer: contrato portaless-ui/v1", () => {
  it("renderiza las 10 primitivas de un payload valido", () => {
    const { doc, container } = makeContainer();
    const result = renderUiSurface(fullSurface(), container as unknown as HTMLElement, {
      doc: doc as unknown as Document,
      locale: "en",
    });
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);

    const expected = [
      "pua-block-heading",
      "pua-block-callout",
      "pua-block-metrics",
      "pua-block-badge",
      "pua-block-keyvalue",
      "pua-block-table",
      "pua-block-disclosure",
      "pua-block-form",
      "pua-block-actions",
      "pua-block-empty",
    ];
    for (const cls of expected) {
      expect(findAll(container, undefined, cls).length, `missing ${cls}`).toBeGreaterThanOrEqual(1);
    }
    // disclosure anidado renderiza sus bloques internos
    expect(textOf(container)).toContain("Inner");
    // metrics con unidad y tabular-nums
    const metricValues = findAll(container, "dd", "pua-num");
    expect(metricValues.some((el) => textOf(el).includes("42 ms"))).toBe(true);
  });

  it("rechaza fail-closed payloads invalidos sin renderizar sus datos", () => {
    const { doc, container } = makeContainer();
    const evil = {
      schema: "portaless-ui/v1",
      surface: "admin",
      blocks: [{ type: "heading", level: 9, text: "SECRET-LEAK" }],
    };
    const result = renderUiSurface(evil, container as unknown as HTMLElement, {
      doc: doc as unknown as Document,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
    // El callout de error se renderiza, pero el texto del payload NO.
    expect(findAll(container, undefined, "pua-tone-err").length).toBeGreaterThanOrEqual(1);
    expect(textOf(container)).not.toContain("SECRET-LEAK");
  });

  it("rechaza claves desconocidas y prototype pollution", () => {
    const { doc, container } = makeContainer();
    const polluted = JSON.parse(
      '{"schema":"portaless-ui/v1","surface":"admin","__proto__":{"polluted":true},"blocks":[]}'
    );
    const r1 = renderUiSurface(polluted, container as unknown as HTMLElement, {
      doc: doc as unknown as Document,
    });
    expect(r1.ok).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const r2 = renderUiSurface(
      { schema: "portaless-ui/v1", surface: "admin", evil: 1, blocks: [] },
      container as unknown as HTMLElement,
      { doc: doc as unknown as Document }
    );
    expect(r2.ok).toBe(false);
  });

  it("bloquea javascript:/data: en href (fail-closed) y emite https:/relativos seguros", () => {
    const { doc, container } = makeContainer();
    const bad = {
      schema: "portaless-ui/v1",
      surface: "admin",
      blocks: [
        { type: "actions", items: [{ label: "x", href: "javascript:alert(1)" }] },
        { type: "actions", items: [{ label: "y", href: "data:text/html;base64,x" }] },
      ],
    };
    const result = renderUiSurface(bad, container as unknown as HTMLElement, {
      doc: doc as unknown as Document,
    });
    expect(result.ok).toBe(false);
    const anchors = findAll(container, "a");
    for (const a of anchors) {
      const href = a.getAttribute("href") ?? "";
      expect(href.startsWith("javascript:")).toBe(false);
      expect(href.startsWith("data:")).toBe(false);
    }

    // Payload valido con https y ruta relativa: si emiten href.
    const { doc: doc2, container: container2 } = makeContainer();
    const good = renderUiSurface(fullSurface(), container2 as unknown as HTMLElement, {
      doc: doc2 as unknown as Document,
    });
    expect(good.ok).toBe(true);
    const hrefs = findAll(container2, "a").map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("https://example.com");
    expect(hrefs).toContain("/blog/x");
  });

  it("cero inyeccion HTML/XSS: el texto se emite como texto, nunca como marcado", () => {
    const { doc, container } = makeContainer();
    const xss = {
      schema: "portaless-ui/v1",
      surface: "admin",
      blocks: [
        {
          type: "callout",
          tone: "neutral",
          body: "<img src=x onerror=alert(1)><script>alert(2)</script>",
        },
        { type: "heading", level: 3, text: "\"><script>alert(3)</script>" },
      ],
    };
    const result = renderUiSurface(xss, container as unknown as HTMLElement, {
      doc: doc as unknown as Document,
    });
    expect(result.ok).toBe(true);
    // No se creo ningun elemento img/script a partir del texto.
    expect(findAll(container, "img")).toEqual([]);
    expect(findAll(container, "script")).toEqual([]);
    // El payload vive solo como texto literal.
    expect(textOf(container)).toContain("<img src=x onerror=alert(1)>");
    // Ningun atributo propaga manejadores.
    const walk = (el: FakeElement): void => {
      for (const [k, v] of el.attributes) {
        expect(k.startsWith("on")).toBe(false);
        expect(v).not.toContain("javascript:");
      }
      el.children.forEach(walk);
    };
    walk(container);
  });

  it("localizacion en/es/zh/pt con fallback del SDK", () => {
    const surface = {
      schema: "portaless-ui/v1",
      surface: "admin",
      title: { en: "Console", es: "Consola", zh: "控制台", pt: "Consola PT" },
      blocks: [
        {
          type: "heading",
          level: 2,
          text: { en: "Hello", es: "Hola", zh: "你好", pt: "Olá" },
        },
        { type: "badge", label: { es: "Solo ES" } },
      ],
    };
    const cases: Array<[string, string, string]> = [
      ["en", "Hello", "Console"],
      ["es", "Hola", "Consola"],
      ["zh", "你好", "控制台"],
      ["pt", "Olá", "Consola PT"],
    ];
    for (const [locale, headingText, titleText] of cases) {
      const { doc, container } = makeContainer();
      const result = renderUiSurface(surface, container as unknown as HTMLElement, {
        doc: doc as unknown as Document,
        locale: locale as "en" | "es" | "zh" | "pt",
      });
      expect(result.ok).toBe(true);
      expect(textOf(container)).toContain(headingText);
      expect(textOf(container)).toContain(titleText);
      // fallback: clave solo en es resuelve en cualquier locale
      expect(textOf(container)).toContain("Solo ES");
    }
  });

  it("respeta tier: pro como data-admin-tier en el bloque", () => {
    const { doc, container } = makeContainer();
    const result = renderUiSurface(fullSurface(), container as unknown as HTMLElement, {
      doc: doc as unknown as Document,
    });
    expect(result.ok).toBe(true);
    const proBlocks = findAll(container, "div", "pua-block-heading").filter(
      (el) => el.getAttribute("data-admin-tier") === "pro"
    );
    expect(proBlocks.length).toBe(1);
    // Los bloques sin tier no llevan el atributo.
    const plainBlocks = findAll(container, "div", "pua-block-callout").filter(
      (el) => el.getAttribute("data-admin-tier") !== null
    );
    expect(plainBlocks).toEqual([]);
  });

  it("dispara onAction controlado para actions, rowActions y forms (sin ejecutar codigo del plugin)", () => {
    const { doc, container } = makeContainer();
    const dispatches: UiActionDispatch[] = [];
    const result = renderUiSurface(fullSurface(), container as unknown as HTMLElement, {
      doc: doc as unknown as Document,
      onAction: (d) => dispatches.push(d),
    });
    expect(result.ok).toBe(true);

    // Action simple
    const actionBtn = findAll(container, "button").find(
      (b) => b.getAttribute("data-pua-action-id") === "do-it"
    );
    expect(actionBtn).toBeDefined();
    actionBtn?.dispatch("click");
    expect(dispatches[0]).toMatchObject({ actionId: "do-it", source: "action", params: { a: 1 } });

    // Row action con params de la fila
    const rowBtn = findAll(container, "button").find(
      (b) => b.getAttribute("data-pua-action-id") === "row-act"
    );
    rowBtn?.dispatch("click");
    expect(dispatches[1]).toMatchObject({
      actionId: "row-act",
      source: "rowAction",
      params: { x: 1, name: "a", n: 1 },
    });

    // Form: submit recolecta los valores de los campos
    const form = findAll(container, "form")[0];
    expect(form).toBeDefined();
    const fields = form.querySelectorAll("[data-pua-field]");
    const byName = (name: string): FakeElement | undefined =>
      fields.find((f) => f.getAttribute("name") === name);
    (byName("email") as FakeElement).value = "ana@example.com";
    (byName("age") as FakeElement).value = "42";
    (byName("opt") as FakeElement).checked = true;
    (byName("plan") as FakeElement).value = "a";
    form.dispatch("submit", { preventDefault: () => {} });
    const formDispatch = dispatches.find((d) => d.source === "form");
    expect(formDispatch).toMatchObject({
      actionId: "submit-f1",
      formId: "f1",
      params: { email: "ana@example.com", age: 42, opt: true, plan: "a" },
    });
  });

  it("disclosure nativo con <details>/<summary> y defaultOpen", () => {
    const { doc, container } = makeContainer();
    renderUiSurface(fullSurface(), container as unknown as HTMLElement, {
      doc: doc as unknown as Document,
    });
    const details = findAll(container, "details")[0];
    expect(details).toBeDefined();
    expect(details.getAttribute("open")).toBe("open");
    expect(findAll(details, "summary").length).toBe(1);
  });

  it("F-08: UiFormBlock con action valida (sin actionId) emite form[action][method=post] + button[type=submit] y NO cancela el submit", () => {
    const { doc, container } = makeContainer();
    const surface = {
      schema: "portaless-ui/v1",
      surface: "admin",
      pluginId: "com-example",
      blocks: [
        {
          type: "form",
          formId: "contact",
          action: "/api/forms/submit",
          fields: [{ name: "email", type: "email", label: "Email", required: true }],
          submitLabel: "Send",
        },
      ],
    };
    const dispatches: UiActionDispatch[] = [];
    const result = renderUiSurface(surface, container as unknown as HTMLElement, {
      doc: doc as unknown as Document,
      onAction: (d) => dispatches.push(d),
    });
    expect(result.ok).toBe(true);

    const form = findAll(container, "form")[0];
    expect(form).toBeDefined();
    expect(form.getAttribute("action")).toBe("/api/forms/submit");
    expect(form.getAttribute("method")).toBe("post");
    expect(form.getAttribute("data-pua-action-id")).toBeNull();

    const submit = findAll(form, "button")[0];
    expect(submit.getAttribute("type")).toBe("submit");

    // El submit NO se cancela: el navegador hace el POST nativo (0 JS).
    let prevented = false;
    form.dispatch("submit", {
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented).toBe(false);
    expect(dispatches).toEqual([]);
  });

  it("F-08: action javascript: se rechaza fail-closed (contrato invalido, nada se renderiza)", () => {
    const { doc, container } = makeContainer();
    const surface = {
      schema: "portaless-ui/v1",
      surface: "admin",
      pluginId: "com-example",
      blocks: [
        {
          type: "form",
          formId: "contact",
          action: "javascript:alert(1)",
          fields: [{ name: "email", type: "email", label: "Email" }],
          submitLabel: "Send",
        },
      ],
    };
    const result = renderUiSurface(surface, container as unknown as HTMLElement, {
      doc: doc as unknown as Document,
    });
    expect(result.ok).toBe(false);
    expect(findAll(container, "form")).toEqual([]);
  });

  it("F-08: form con actionId conserva el despacho controlado por callback (comportamiento previo intacto)", () => {
    const { doc, container } = makeContainer();
    const surface = {
      schema: "portaless-ui/v1",
      surface: "admin",
      pluginId: "com-example",
      blocks: [
        {
          type: "form",
          formId: "f9",
          actionId: "submit-f9",
          fields: [{ name: "email", type: "email", label: "Email" }],
          submitLabel: "Send",
        },
      ],
    };
    const dispatches: UiActionDispatch[] = [];
    const result = renderUiSurface(surface, container as unknown as HTMLElement, {
      doc: doc as unknown as Document,
      onAction: (d) => dispatches.push(d),
    });
    expect(result.ok).toBe(true);
    const form = findAll(container, "form")[0];
    // sin action HTTP: no se emiten action/method
    expect(form.getAttribute("action")).toBeNull();
    expect(form.getAttribute("method")).toBeNull();
    expect(form.getAttribute("data-pua-action-id")).toBe("submit-f9");
    // el submit SI se cancela y despacha por callback
    let prevented = false;
    form.dispatch("submit", {
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented).toBe(true);
    expect(dispatches).toHaveLength(1);
    expect(dispatches[0]).toMatchObject({ actionId: "submit-f9", source: "form", formId: "f9" });
  });
});
