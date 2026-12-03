import type { BlockDefinition, HeroProps } from "./block-schema";
import { isExternalHttpUrl, isSafeUrl } from "./md-ast-to-dom";

const TONES = new Set(["paper", "ink", "accent"]);
const ALIGNS = new Set(["start", "center"]);

export const heroBlock: BlockDefinition<"hero"> = {
  type: "hero",
  label: "Hero",
  description: "Portada o cabecera editorial con título, subtítulo y acción opcional.",
  defaultProps: (): HeroProps => ({
    eyebrow: "",
    title: "Título de tu página",
    lede: "Una frase clara que resume el propósito de esta página.",
    tone: "paper",
    align: "start",
  }),
  validate(props) {
    const errors: string[] = [];
    if (!props.title || props.title.trim().length === 0) {
      errors.push("El título del Hero es obligatorio.");
    }
    if (props.title && props.title.length > 120) {
      errors.push("El título del Hero admite como máximo 120 caracteres.");
    }
    if (props.eyebrow && props.eyebrow.length > 40) {
      errors.push("El antetítulo admite como máximo 40 caracteres.");
    }
    if (props.lede && props.lede.length > 280) {
      errors.push("La entradilla admite como máximo 280 caracteres.");
    }
    if (props.cta) {
      if (!props.cta.label || props.cta.label.length > 32) {
        errors.push("La etiqueta del CTA debe tener entre 1 y 32 caracteres.");
      }
      if (!isSafeUrl(props.cta.href)) {
        errors.push("La URL del CTA no es válida.");
      }
    }
    if (!TONES.has(props.tone)) errors.push("Tono de Hero inválido.");
    if (!ALIGNS.has(props.align)) errors.push("Alineación de Hero inválida.");
    return { valid: errors.length === 0, errors };
  },
  render(props, ctx = {}) {
    const doc = ctx.doc ?? document;
    const section = doc.createElement("section");
    section.className = "pl-block pl-hero";
    section.dataset.tone = TONES.has(props.tone) ? props.tone : "paper";
    section.dataset.align = ALIGNS.has(props.align) ? props.align : "start";

    if (props.eyebrow && props.eyebrow.trim()) {
      const eyebrow = doc.createElement("p");
      eyebrow.className = "pl-hero__eyebrow";
      eyebrow.textContent = props.eyebrow.trim();
      section.appendChild(eyebrow);
    }

    const heading = doc.createElement((ctx.heroIndex ?? 0) > 0 ? "h2" : "h1");
    heading.className = "pl-hero__title";
    heading.textContent = props.title || "Título de tu página";
    section.appendChild(heading);

    if (props.lede && props.lede.trim()) {
      const lede = doc.createElement("p");
      lede.className = "pl-hero__lede";
      lede.textContent = props.lede.trim();
      section.appendChild(lede);
    }

    if (props.cta && props.cta.label.trim() && isSafeUrl(props.cta.href)) {
      const actions = doc.createElement("div");
      actions.className = "pl-hero__actions";
      const a = doc.createElement("a");
      a.className = "pl-btn pl-btn--primary";
      a.setAttribute("href", props.cta.href.trim());
      if (isExternalHttpUrl(props.cta.href)) {
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
      }
      a.textContent = props.cta.label.trim();
      actions.appendChild(a);
      section.appendChild(actions);
    }

    return section;
  },
};
