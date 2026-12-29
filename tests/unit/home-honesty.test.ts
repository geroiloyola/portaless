// El home (node_modules/@portaless/templates/demo/home.json + src/pages/index.astro) es la primera
// superficie publica del producto, asi que hereda las reglas de honestidad de
// la VISION: nada de metricas, testimonios ni logos fabricados, y la frase
// §12.4 (quien puede leer tu sitio, por escrito) presente. Tambien fija que el
// home sea 100% motor (renderPage) y que la lista de posts use el filtro
// canonico, no una copia propia.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "../..");
const homeJson = readFileSync(join(root, "node_modules/@portaless/templates/demo/home.json"), "utf8");
const indexSrc = readFileSync(join(root, "src/pages/index.astro"), "utf8");
const homeView = readFileSync(join(root, "src/components/HomePage.astro"), "utf8");

describe("home: honestidad (nada fabricado)", () => {
  const forbidden = [
    /\b92\b/, // el viejo "92 Veraciers"
    /32K\+/,
    /trusted by/i,
    /\b\d{2,}\s*%/,
    /\b\d{2,}(\.\d+)?\s*(stars|users|customers|sites|veraciers)\b/i,
  ];

  it("no contiene metricas, porcentajes ni 'trusted by' inventados", () => {
    for (const re of forbidden) {
      expect(homeJson, `home.json no debe contener ${re}`).not.toMatch(re);
    }
  });

  it("la frase §12.4 sigue en el home, en ingles", () => {
    expect(homeJson).toContain("who may read your site");
    expect(homeJson).toContain("in writing");
  });
});

describe("home: 100% motor", () => {
  it("se renderiza con renderPage, no con HTML a mano", () => {
    expect(homeView).toContain("renderPage(");
    // El contenido no se escribe a mano: ni la vista ni la ruta tienen <h1> de copy.
    expect(homeView).not.toMatch(/<h1[\s>]/);
    expect(indexSrc).not.toMatch(/<h1[\s>]/);
  });

  it("la ruta delega en la vista compartida", () => {
    expect(indexSrc).toContain("HomePage");
    expect(indexSrc).toContain('locale="en"');
  });

  it("la lista de posts usa el filtro canonico (publishedPosts), no una copia", () => {
    expect(homeView).toContain("publishedPosts(");
  });

  it("declara el theme pack del home", () => {
    // M-11: el pin obligatorio @portaless/templates v0.1.1 declara
    // "portaless-editorial" en demo/home.json (v0.1.0 declaraba
    // "portaless-nocturno"). Ambos themes existen en los builtins
    // (packages/visual-elements/src/themes/theme-pack.ts).
    expect(homeJson).toContain('"theme": "portaless-editorial"');
  });

  it("el theme pack portaless-nocturno existe en los builtins", () => {
    const themes = readFileSync(join(root, "packages/visual-elements/src/themes/theme-pack.ts"), "utf8");
    expect(themes).toContain('name: "portaless-nocturno"');
  });
});

describe("home: el acceso a docs es interno (las paginas /docs/, no GitHub)", () => {
  const esJson = readFileSync(join(root, "node_modules/@portaless/templates/demo/home.es.json"), "utf8");

  it("el boton Docs del home apunta a la pagina /docs/, no a GitHub", () => {
    expect(homeJson).toContain('"href": "/docs/"');
    expect(homeJson).not.toContain("github.com/geroiloyola/portaless/tree/main/docs");
  });

  it("Protocol APW apunta a la pagina del spec /docs/protocol-apw/", () => {
    expect(homeJson).toContain('"href": "/docs/protocol-apw/"');
  });

  it("la proyeccion espanola tambien es interna", () => {
    expect(esJson).toContain('"href": "/docs/"');
    expect(esJson).toContain('"href": "/docs/protocol-apw/"');
    expect(esJson).not.toContain("github.com/geroiloyola/portaless/tree/main/docs");
  });
});

describe("home es: la proyeccion de locale (i18n)", () => {
  const esJson = readFileSync(join(root, "node_modules/@portaless/templates/demo/home.es.json"), "utf8");

  it("existe la ruta /es/ y usa la vista compartida", () => {
    const esPage = readFileSync(join(root, "src/profile-pages/demo/es/index.astro"), "utf8");
    expect(esPage).toContain("HomePage");
    expect(esPage).toContain('locale="es"');
  });

  it("la proyeccion es en si misma un PageLayout del motor, con el mismo tema", () => {
    // M-11: mismo ajuste por el pin @portaless/templates v0.1.1 (ver arriba).
    expect(esJson).toContain('"theme": "portaless-editorial"');
    expect(esJson).toContain('"type": "Hero"');
  });

  it("tampoco inventa metricas y mantiene la frase §12.4 en espanol", () => {
    for (const re of [/\b92\b/, /32K\+/, /trusted by/i, /\b\d{2,}\s*%/]) {
      expect(esJson, `home.es.json no debe contener ${re}`).not.toMatch(re);
    }
    expect(esJson).toContain("quién puede leer tu sitio");
    expect(esJson).toContain("por escrito");
  });
});

describe("starter profile: guia practica limpia sin metricas inventadas ni imagenes externas", () => {
  const starterHome = readFileSync(join(root, "site-profiles/starter/home.json"), "utf8");
  const starterGuide = readFileSync(join(root, "site-profiles/starter/pages/starter-guide.json"), "utf8");

  it("starter home.json y starter-guide.json no contienen metricas inventadas ni imagenes externas", () => {
    for (const content of [starterHome, starterGuide]) {
      for (const re of [/\b92\b/, /32K\+/, /trusted by/i, /\b\d{2,}\s*%/]) {
        expect(content).not.toMatch(re);
      }
      expect(content).not.toMatch(/"src"\s*:\s*"https?:\/\//i);
      expect(content).toContain('"theme": "portaless-nocturno"');
    }
    expect(starterHome).toContain('"/pages/starter-guide/"');
    expect(starterHome).toContain('"/blog/"');
    expect(starterHome).toContain('"https://geroiloyola.github.io/portaless-templates/"');
    expect(starterHome).toContain('"type": "PostList"');
  });
});
