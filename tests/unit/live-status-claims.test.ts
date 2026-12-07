import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "../..");
const read = (file: string) => readFileSync(join(root, file), "utf8");

// Superficies de estado PROPIAS de este repositorio. La copia del home del demo
// vive en el paquete externo `@portaless/templates` (repo
// geroiloyola/portaless-templates): la regla del proyecto es cero escrituras
// fuera de este repositorio, asi que ese paquete actualiza su copy en su propio
// release y aqui no se afirma nada sobre el.
const CURRENT_STATUS_FILES = [
  "README.md",
  "SECURITY.md",
  "src/components/BetaPage.astro",
];

const FORBIDDEN_STATUS = [
  /public Beta/i,
  /alpha\s*\/\s*MVP/i,
  /Status:\s*Alpha/i,
  /primer Beta publico/i,
  /Beta publico/i,
  /Beta p[uú]blica/i,
  // v1.1.1: el producto es abierto; ningun reclamo de producto cerrado.
  /invite[- ]only/i,
  /solo por invitaci[oó]n/i,
  /private beta/i,
  /closed beta/i,
  /beta privada/i,
  /join the waitlist/i,
  /on the waitlist/i,
  /en lista de espera/i,
];

describe("A2: el estado vivo es abierto (sin beta ni invite-only)", () => {
  it("no quedan 'public Beta', 'alpha/MVP' ni reclamos de producto cerrado", () => {
    const bad: string[] = [];
    for (const file of CURRENT_STATUS_FILES) {
      const content = read(file);
      for (const pattern of FORBIDDEN_STATUS) {
        if (pattern.test(content)) bad.push(`${file}: ${pattern}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("README, SECURITY y /beta dicen que cualquiera puede publicar hoy", () => {
    expect(read("README.md")).toContain("open to everyone");
    expect(read("SECURITY.md")).toContain("v1.2.1");
    expect(read("SECURITY.md")).toContain("is open:");
    expect(read("src/components/BetaPage.astro")).toContain("open to everyone");
    expect(read("src/components/BetaPage.astro")).toContain("abierto para todos");
  });

  it("el ROADMAP ya no anuncia una Beta pendiente como estado del producto", () => {
    const roadmap = read("ROADMAP.md");
    expect(roadmap).not.toMatch(/invite[- ]only/i);
    expect(roadmap).not.toMatch(/Roadmap to the official Beta/i);
    expect(roadmap).not.toMatch(/Beta readiness checklist/i);
  });

  it("el copy del demo vive en el paquete externo y este repo no lo reescribe", () => {
    // Cero escrituras fuera de este repositorio: el paquete publicado desde
    // geroiloyola/portaless-templates actualiza su copy en su propio release.
    const pkg = JSON.parse(read("node_modules/@portaless/templates/package.json"));
    expect(pkg.name).toBe("@portaless/templates");
  });

  it("'official Beta' no se usa como estado actual", () => {
    for (const file of CURRENT_STATUS_FILES) {
      expect(read(file), file).not.toMatch(/official Beta/i);
    }
  });
});

describe("A6: los snapshots de cobertura vivos están fechados/corregidos", () => {
  it("ROADMAP.md publica los pisos actuales", () => {
    const roadmap = read("ROADMAP.md");
    expect(roadmap).toContain("68 lines / 67 statements / 66 functions / 65 branches");
  });

  it("ROADMAP_es.md ya no afirma que los mínimos vigentes son 45/44/46/40", () => {
    const roadmapEs = read("docs/es/ROADMAP_es.md");
    expect(roadmapEs).toContain("68/67/66/65");
    expect(roadmapEs).not.toMatch(/minimos 45\/44\/46\/40/i);
    expect(roadmapEs).not.toMatch(/de 45\/44\/46\/40 hacia/i);
  });
});
