/**
 * F-09 / F-15 (v2.4.2) — flujo de instalación de Applins en /admin/plugins.
 *
 * Regresión del crash 200 de instalación: el handler de submit llamaba
 * `showToast(tAdmin("applins.installSuccess", lang))` con `lang` inexistente
 * (ReferenceError) y un string en vez de ShowToastOptions. Tras el fix, un
 * POST /admin/api/plugins/install -> 200 { ok: true } debe:
 *   - cerrar el diálogo,
 *   - emitir un toast de éxito (kind "success"),
 *   - recargar el listado de instalados,
 *   - dejar passwordInput.value === "" y totpInput.value === "" (0
 *     credenciales residuales en el DOM, también en error/red/caída).
 *
 * Cubre además F-15: BUILT_IN_CATALOG sincronizado con los 5 Applins
 * oficiales (versiones reales + entry real por item).
 *
 * DOM fake propio (mismo patrón que ui-surface-contract.test.ts y
 * plugins-installed-list.test.ts): el repo no tiene jsdom/happy-dom y
 * Vitest corre en entorno node.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  BUILT_IN_CATALOG,
  initAdminPluginsPage,
} from "../../src/lib/admin/plugins-controller";

type Listener = (event: any) => unknown;

class FakeElement {
  tagName: string;
  className = "";
  textContent = "";
  value = "";
  hidden = false;
  type = "";
  open = false;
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
    child.parent = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) this.appendChild(node);
  }

  parent: FakeElement | null = null;

  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  removeChild(child: FakeElement): void {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  async dispatch(type: string, event: any = {}): Promise<void> {
    for (const fn of this.listeners.get(type) ?? []) await fn(event);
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

  showModal(): void {
    this.open = true;
  }

  close(): void {
    this.open = false;
  }
}

class FakeDocument {
  body: FakeElement;
  private byId = new Map<string, FakeElement>();

  constructor() {
    this.body = new FakeElement(this, "body");
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(this, tag);
  }

  createTextNode(text: string): FakeElement {
    const node = new FakeElement(this, "#text");
    node.textContent = text;
    return node;
  }

  register(id: string, el: FakeElement): FakeElement {
    this.byId.set(id, el);
    return el;
  }

  getElementById(id: string): FakeElement | null {
    return this.byId.get(id) ?? null;
  }

  querySelector(selector: string): FakeElement | null {
    const attrMatch = selector.match(/^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i);
    if (!attrMatch) return null;
    const [, name, value] = attrMatch;
    const walk = (el: FakeElement): FakeElement | null => {
      for (const child of el.children) {
        if (child.attributes.has(name)) {
          if (value === undefined || child.attributes.get(name) === value) return child;
        }
        const found = walk(child);
        if (found) return found;
      }
      return null;
    };
    return walk(this.body);
  }
}

function findAll(el: FakeElement, tag?: string): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (node: FakeElement): void => {
    for (const child of node.children) {
      if (!tag || child.tagName === tag.toUpperCase()) out.push(child);
      walk(child);
    }
  };
  walk(el);
  return out;
}

interface InstallEnv {
  doc: FakeDocument;
  els: Record<string, FakeElement>;
  listCalls: () => number;
  installPosts: () => Array<{ url: string; body: any }>;
}

function setupInstallPage(): InstallEnv {
  const doc = new FakeDocument();
  const els: Record<string, FakeElement> = {};
  const ids = [
    "plg-root",
    "plg-repos-list",
    "plg-repo-form",
    "plg-repo-url",
    "plg-repo-name",
    "plg-repo-status",
    "plg-known-list",
    "plg-catalog-search",
    "plg-installed-list",
    "plg-installer-notice",
    "plg-install-dialog",
    "plg-install-form",
    "plg-install-manifest",
    "plg-install-signature",
    "plg-install-code",
    "plg-install-password",
    "plg-install-totp",
    "plg-install-status",
    "plg-install-cancel",
    "plg-verify-form",
    "plg-manifest-input",
    "plg-signature-input",
    "plg-clear-btn",
    "plg-verify-result",
    "plg-result-badge",
    "plg-result-title",
    "plg-result-desc",
    "plg-result-reasons",
  ];
  for (const id of ids) {
    const tag = id.includes("dialog") ? "dialog" : id.includes("form") ? "form" : "div";
    els[id] = doc.register(id, new FakeElement(doc, tag));
  }
  els["plg-root"].setAttribute("data-base", "/");

  let listCalls = 0;
  const installPosts: Array<{ url: string; body: any }> = [];

  const fetchMock = vi.fn(async (input: any, init?: any) => {
    const url = String(input);
    if (url.includes("/admin/api/plugins/install")) {
      installPosts.push({ url, body: init?.body ? JSON.parse(init.body) : null });
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (url.includes("/admin/api/plugins/list")) {
      listCalls += 1;
      return { ok: true, json: async () => ({ installerEnabled: true, plugins: [] }) };
    }
    // repositories: fallo controlado -> fallback estático con BUILT_IN_REPOSITORIES
    return { ok: false, json: async () => ({}) };
  });

  (globalThis as any).document = doc;
  (globalThis as any).window = { addEventListener: vi.fn() };
  (globalThis as any).fetch = fetchMock;

  return {
    doc,
    els,
    listCalls: () => listCalls,
    installPosts: () => installPosts,
  };
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("F-09: instalación de Applin en 200 no crashea y no deja credenciales en el DOM", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    delete (globalThis as any).document;
    delete (globalThis as any).window;
    delete (globalThis as any).fetch;
  });

  it("POST /admin/api/plugins/install -> 200 { ok: true }: diálogo cerrado, toast OK, listado recargado y inputs limpios", async () => {
    const { doc, els, listCalls, installPosts } = setupInstallPage();
    initAdminPluginsPage();
    await flushMicrotasks();

    const dialog = els["plg-install-dialog"];
    const form = els["plg-install-form"];
    const manifestInput = els["plg-install-manifest"];
    const codeInput = els["plg-install-code"];
    const passwordInput = els["plg-install-password"];
    const totpInput = els["plg-install-totp"];

    // El usuario abre el diálogo y rellena el formulario de instalación.
    dialog.showModal();
    expect(dialog.open).toBe(true);
    manifestInput.value = JSON.stringify({
      id: "portaless-reading-badge",
      name: "Portaless Reading Badge",
      version: "1.1.0",
      entry: "index.js",
      runtime: "javascript",
      requestedCapabilities: [{ id: "content:read", reason: "test" }],
    });
    codeInput.value = "return { ok: true };";
    passwordInput.value = "super-secret-password";
    totpInput.value = "123456";

    const listCallsBefore = listCalls();
    let prevented = false;
    await form.dispatch("submit", {
      preventDefault: () => {
        prevented = true;
      },
    });
    await flushMicrotasks();

    // 1. El submit se cancela (la instalación va por fetch, no por POST nativo).
    expect(prevented).toBe(true);

    // 2. Se hizo el POST al endpoint de instalación con las credenciales.
    expect(installPosts()).toHaveLength(1);
    expect(installPosts()[0].body).toMatchObject({
      password: "super-secret-password",
      totpCode: "123456",
    });

    // 3. Diálogo cerrado tras el éxito.
    expect(dialog.open).toBe(false);

    // 4. Toast de éxito emitido (kind "success", role="status").
    const toast = doc.querySelector('[data-ad-toast="success"]');
    expect(toast).not.toBeNull();
    expect(toast?.getAttribute("role")).toBe("status");

    // 5. Listado de instalados recargado tras la instalación.
    expect(listCalls()).toBeGreaterThan(listCallsBefore);

    // 6. CERO credenciales residuales en el DOM.
    expect(passwordInput.value).toBe("");
    expect(totpInput.value).toBe("");
  });

  it("F-09: en fallo de red también se limpian password y TOTP (finally)", async () => {
    const { els } = setupInstallPage();
    (globalThis as any).fetch = vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes("/admin/api/plugins/install")) throw new Error("network down");
      if (url.includes("/admin/api/plugins/list")) {
        return { ok: true, json: async () => ({ installerEnabled: true, plugins: [] }) };
      }
      return { ok: false, json: async () => ({}) };
    });
    initAdminPluginsPage();
    await flushMicrotasks();

    const form = els["plg-install-form"];
    els["plg-install-manifest"].value = JSON.stringify({ id: "x", name: "x", version: "1.0.0", entry: "index.js", runtime: "javascript", requestedCapabilities: [] });
    els["plg-install-code"].value = "return 1;";
    els["plg-install-password"].value = "secret";
    els["plg-install-totp"].value = "999999";

    await form.dispatch("submit", { preventDefault: () => {} });
    await flushMicrotasks();

    expect(els["plg-install-password"].value).toBe("");
    expect(els["plg-install-totp"].value).toBe("");
  });

  it("F-09: el botón cancelar también limpia las credenciales al cerrar el diálogo", async () => {
    const { els } = setupInstallPage();
    initAdminPluginsPage();
    await flushMicrotasks();

    els["plg-install-password"].value = "secret";
    els["plg-install-totp"].value = "111111";
    els["plg-install-dialog"].showModal();

    await els["plg-install-cancel"].dispatch("click");

    expect(els["plg-install-dialog"].open).toBe(false);
    expect(els["plg-install-password"].value).toBe("");
    expect(els["plg-install-totp"].value).toBe("");
  });
});

describe("F-15: BUILT_IN_CATALOG sincronizado con los 5 Applins oficiales", () => {
  it("lista los 5 Applins oficiales con versiones reales y entry real por item", () => {
    const official = BUILT_IN_CATALOG.filter((item) => item.source === "portaless-plugin-signature/v2");
    const byId = new Map(official.map((item) => [item.id, item]));

    expect([...byId.keys()].sort()).toEqual([
      "portaless-ecom-offer",
      "portaless-plugin-forms",
      "portaless-provenance-audit",
      "portaless-provenance-badge",
      "portaless-reading-badge",
    ]);

    expect(byId.get("portaless-reading-badge")).toMatchObject({ version: "1.1.0", entry: "index.js" });
    expect(byId.get("portaless-plugin-forms")).toMatchObject({ version: "0.2.1", entry: "dist/plugin-entry.js" });
    expect(byId.get("portaless-provenance-audit")).toMatchObject({ version: "0.2.1", entry: "index.js" });
    expect(byId.get("portaless-ecom-offer")).toMatchObject({
      version: "0.1.1",
      entry: "index.js",
      capabilities: ["commerce:read", "commerce:checkout"],
    });
    expect(byId.get("portaless-provenance-badge")).toMatchObject({
      version: "0.1.0",
      entry: "index.js",
      capabilities: ["site:identity:read"],
    });

    // Todos firma híbrida v2, sandbox isolated-vm y egress none.
    for (const item of official) {
      expect(item.signatureKind).toBe("v2_hybrid");
      expect(item.sandbox).toBe("isolated-vm");
      expect(item.egress).toBe("none");
      expect(item.tier).toBe("official");
    }
  });
});
