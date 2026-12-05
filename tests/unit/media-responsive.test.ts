// v0.10.0 (Fase 1A — E3): media esencial.
//   - srcset/sizes por convencion `<base>-<ancho>.<ext>`, lazy + async.
//   - Fuente AVIF para <picture> con fallback a la original.
//   - Tarjetas PDF seguras (rel=noopener noreferrer, sin iframes).
//   - Rechazo de esquemas peligrosos (javascript:, data:, vbscript:, file:).
//   - Integracion: el renderer Markdown emite lazy + decoding async.

import { describe, expect, it } from "vitest";
import {
  avifSourceFor,
  buildImageAttributes,
  buildPdfCard,
  buildSrcset,
  isSafeMediaUrl,
  DEFAULT_IMAGE_SIZES,
} from "../../src/lib/media-responsive";
import { renderSafeMarkdown } from "../../src/lib/publications";

describe("E3 — URLs de media seguras", () => {
  it("acepta http(s), relativas y anclas; rechaza esquemas peligrosos", () => {
    expect(isSafeMediaUrl("https://cdn.example.com/foto.jpg")).toBe(true);
    expect(isSafeMediaUrl("http://example.com/foto.jpg")).toBe(true);
    expect(isSafeMediaUrl("/uploads/foto.jpg")).toBe(true);
    expect(isSafeMediaUrl("./foto.jpg")).toBe(true);
    expect(isSafeMediaUrl("#seccion")).toBe(true);
    expect(isSafeMediaUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeMediaUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBe(false);
    expect(isSafeMediaUrl("vbscript:evil")).toBe(false);
    expect(isSafeMediaUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeMediaUrl("//evil.com/foto.jpg")).toBe(false);
    expect(isSafeMediaUrl("")).toBe(false);
  });
});

describe("E3 — srcset responsivo", () => {
  it("genera srcset con la convencion `<base>-<ancho>.<ext>` para imagenes locales", () => {
    expect(buildSrcset("/uploads/foto.jpg", [480, 800, 1200])).toBe(
      "/uploads/foto-480.jpg 480w, /uploads/foto-800.jpg 800w, /uploads/foto-1200.jpg 1200w",
    );
    expect(buildSrcset("/a/b/imagen.png", [640])).toBe("/a/b/imagen-640.png 640w");
  });

  it("solo imagenes locales: una URL remota o insegura no genera variantes", () => {
    expect(buildSrcset("https://cdn.example.com/foto.jpg", [480])).toBeUndefined();
    expect(buildSrcset("javascript:alert(1)", [480])).toBeUndefined();
    expect(buildSrcset("/foto.jpg", [])).toBeUndefined();
  });

  it("buildImageAttributes emite lazy + async y srcset/sizes solo con widths", () => {
    const withVariants = buildImageAttributes({ src: "/uploads/foto.jpg", alt: "Foto", widths: [480, 800] });
    expect(withVariants).toMatchObject({
      src: "/uploads/foto.jpg",
      alt: "Foto",
      loading: "lazy",
      decoding: "async",
      srcset: "/uploads/foto-480.jpg 480w, /uploads/foto-800.jpg 800w",
      sizes: DEFAULT_IMAGE_SIZES,
    });
    const plain = buildImageAttributes({ src: "/uploads/foto.jpg", alt: "Foto" });
    expect(plain).toMatchObject({ loading: "lazy", decoding: "async" });
    expect(plain?.srcset).toBeUndefined();
    expect(plain?.sizes).toBeUndefined();
    // eager para above-the-fold
    expect(buildImageAttributes({ src: "/hero.jpg", alt: "H", eager: true })?.loading).toBe("eager");
    // dimensiones intrinsecas
    expect(buildImageAttributes({ src: "/foto.jpg", alt: "F", width: 800, height: 600 })).toMatchObject({
      width: 800,
      height: 600,
    });
  });

  it("rechaza atributos para URLs peligrosas", () => {
    expect(buildImageAttributes({ src: "javascript:alert(1)", alt: "x" })).toBeNull();
    expect(buildImageAttributes({ src: "data:text/html;base64,xx", alt: "x" })).toBeNull();
  });
});

describe("E3 — fuente AVIF con fallback", () => {
  it("deriva la fuente .avif de una imagen local", () => {
    expect(avifSourceFor("/uploads/foto.jpg")).toBe("/uploads/foto.avif");
    expect(avifSourceFor("/a/b/c.png")).toBe("/a/b/c.avif");
  });

  it("no deriva AVIF para remotas o inseguras", () => {
    expect(avifSourceFor("https://cdn.example.com/foto.jpg")).toBeUndefined();
    expect(avifSourceFor("javascript:alert(1)")).toBeUndefined();
  });
});

describe("E3 — tarjetas PDF seguras", () => {
  it("construye la tarjeta con rel=noopener noreferrer y download local", () => {
    const card = buildPdfCard({ href: "/docs/manual.pdf", label: "Manual", sizeLabel: "1.2 MB" });
    expect(card).toMatchObject({
      href: "/docs/manual.pdf",
      label: "Manual",
      sizeLabel: "1.2 MB",
      rel: "noopener noreferrer",
      download: true,
    });
  });

  it("PDF remoto: enlace seguro sin download", () => {
    const card = buildPdfCard({ href: "https://ejemplo.com/doc.pdf" });
    expect(card).toMatchObject({ rel: "noopener noreferrer", download: false });
  });

  it("rechaza esquemas peligrosos y extensiones no permitidas", () => {
    expect(buildPdfCard({ href: "javascript:alert(1)" })).toBeNull();
    expect(buildPdfCard({ href: "data:application/pdf;base64,xx" })).toBeNull();
    expect(buildPdfCard({ href: "/docs/exe.exe" })).toBeNull();
    expect(buildPdfCard({ href: "/docs/visor.html" })).toBeNull();
    expect(buildPdfCard({ href: "/docs/sin-extension" })).toBeNull();
  });
});

describe("E3 — integracion Markdown: lazy + decoding async", () => {
  it("el renderer de publicaciones emite decoding=async en imagenes locales", () => {
    const html = renderSafeMarkdown("![Foto](/uploads/foto.jpg)");
    expect(html).toContain('src="/uploads/foto.jpg"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('decoding="async"');
  });

  it("imagenes con URL peligrosa se degradan al alt, nunca al esquema", () => {
    const html = renderSafeMarkdown("![x](javascript:alert(1))");
    expect(html).not.toContain("javascript:");
  });
});
