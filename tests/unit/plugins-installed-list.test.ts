/**
 * v2.4.1 — renderInstalledList (seccion "Installed Applins" de /admin/plugins).
 *
 * Cubre con DOM fake (mismo patron que ui-surface-contract.test.ts):
 * - mensaje editorial de vacío cuando no hay plugins;
 * - articulos con titulo, badge de estado (activo/inactivo), meta id@version,
 *   chips de capacidades con ✓ para grants concedidos;
 * - P2: enlace a la consola SOLO cuando el pluginId pasa isSafeUiIdentifier
 *   (un id con '@' de scope npm no genera enlace roto);
 * - i18n en/es del badge de estado y del mensaje vacío;
 * - CSP: ningun atributo style ni manejadores inline en el arbol generado.
 */
import { describe, expect, it } from "vitest";
import {
  renderInstalledList,
  type InstalledPluginInfo,
} from "../../src/lib/admin/plugins-controller";

class FakeElement {
  tagName: string;
  className = "";
  textContent = "";
  href = "";
  hidden = false;
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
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

  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  removeChild(child: FakeElement): void {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
  }
}

class FakeDocument {
  createElement(tag: string): FakeElement {
    return new FakeElement(this, tag);
  }
}

function makeContainer(): FakeElement {
  const doc = new FakeDocument();
  return new FakeElement(doc, "div");
}

function textOf(el: FakeElement): string {
  return el.textContent + el.children.map(textOf).join("");
}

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

const PLUGINS: InstalledPluginInfo[] = [
  {
    pluginId: "portaless-reading-badge",
    displayName: "Portaless Reading Badge",
    author: "did:key:zTEST-publisher-fixture",
    version: "1.0.0",
    active: true,
    requestedCapabilities: ["content:read", "storage:read"],
    grants: [{ capabilityId: "content:read", granted: true }],
  },
  {
    pluginId: "@portaless/core-module",
    displayName: "Core Module",
    author: null,
    version: null,
    active: false,
    requestedCapabilities: [],
    grants: [],
  },
];

describe("renderInstalledList — seccion Installed Applins (v2.4.1)", () => {
  it("mensaje editorial de vacío cuando no hay plugins instalados", () => {
    const container = makeContainer();
    renderInstalledList(container as unknown as HTMLElement, [], { lang: "en", base: "/" });
    expect(findAll(container, "article")).toEqual([]);
    const paragraphs = findAll(container, "p");
    expect(paragraphs.length).toBe(1);
    expect(textOf(paragraphs[0])).toContain("No Applins installed yet");
  });

  it("renderiza articulos con titulo, badge de estado, meta y chips de capacidades", () => {
    const container = makeContainer();
    renderInstalledList(container as unknown as HTMLElement, PLUGINS, { lang: "en", base: "/" });

    const articles = findAll(container, "article");
    expect(articles.length).toBe(2);

    // Primer plugin: activo, con versión y grants
    const first = articles[0];
    expect(first.getAttribute("data-applin-id")).toBe("portaless-reading-badge");
    expect(textOf(findAll(first, "strong")[0])).toBe("Portaless Reading Badge");
    const badges = findAll(first, "span", "plg-badge");
    expect(badges[0].className).toContain("plg-badge-certified");
    expect(textOf(badges[0])).toBe("active");
    expect(textOf(first)).toContain("portaless-reading-badge@1.0.0");
    // Chips: content:read concedido (✓), storage:read pendiente
    const chips = findAll(first, "span", "plg-cap-chip").map(textOf);
    expect(chips).toContain("content:read ✓");
    expect(chips).toContain("storage:read");

    // Segundo plugin: inactivo, sin versión
    const second = articles[1];
    const secondBadges = findAll(second, "span", "plg-badge");
    expect(secondBadges[0].className).toContain("plg-badge-neutral");
    expect(textOf(secondBadges[0])).toBe("inactive");
    expect(textOf(second)).toContain("@portaless/core-module");
  });

  it("P2: enlace a la consola solo con pluginId seguro (isSafeUiIdentifier)", () => {
    const container = makeContainer();
    renderInstalledList(container as unknown as HTMLElement, PLUGINS, { lang: "en", base: "/" });

    const links = findAll(container, "a");
    // Solo el plugin con id canónico seguro genera enlace
    expect(links.length).toBe(1);
    expect(links[0].href).toBe("/admin/plugins/app/?id=portaless-reading-badge");
    // El id con '@' de scope npm NO genera enlace roto
    const secondArticle = findAll(container, "article")[1];
    expect(findAll(secondArticle, "a")).toEqual([]);
  });

  it("respeta base con subpath y i18n es en badges y vacío", () => {
    const container = makeContainer();
    renderInstalledList(container as unknown as HTMLElement, PLUGINS, { lang: "es", base: "/portaless/" });
    const links = findAll(container, "a");
    expect(links[0].href).toBe("/portaless/admin/plugins/app/?id=portaless-reading-badge");
    const badges = findAll(container, "span", "plg-badge").map(textOf);
    expect(badges).toContain("activo");
    expect(badges).toContain("inactivo");

    const empty = makeContainer();
    renderInstalledList(empty as unknown as HTMLElement, [], { lang: "es", base: "/" });
    expect(textOf(empty)).toContain("Aún no hay Applins instalados");
  });

  it("CSP A-07: el arbol generado no tiene style ni manejadores inline", () => {
    const container = makeContainer();
    renderInstalledList(container as unknown as HTMLElement, PLUGINS, { lang: "en", base: "/" });
    const walk = (el: FakeElement): void => {
      for (const [k, v] of el.attributes) {
        expect(k.toLowerCase()).not.toBe("style");
        expect(k.toLowerCase().startsWith("on")).toBe(false);
        expect(v).not.toContain("javascript:");
      }
      expect(el.className).not.toContain("javascript:");
      el.children.forEach(walk);
    };
    walk(container);
  });
});
