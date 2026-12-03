import type { BlockDefinition, CtaProps } from "./block-schema";
import { isExternalHttpUrl, isSafeUrl } from "./md-ast-to-dom";

const TONES = new Set(["paper", "ink", "accent"]);

export const ctaBlock: BlockDefinition<"cta"> = {
  type: "cta",
  label: "Llamada a la acción",
  description: "Bloque destacado con título, texto breve y hasta dos botones.",
  defaultProps: (): CtaProps => ({
    title: "¿Te gustó lo que leíste?",
    text: "Sigue las próximas publicaciones o ponte en contacto.",
    primary: { label: "Explorar", href: "/explore/" },
    tone: "accent",
  }),
  validate(props) {
    const errors: string[] = [];
    if (!props.title || props.title.trim().length === 0 || props.title.length > 100) {
      errors.push("El título del CTA es obligatorio (≤100 caracteres).");
    }
    if (props.text && props.text.length > 200) {
      errors.push("El texto del CTA admite como máximo 200 caracteres.");
    }
    if (!props.primary || !props.primary.label.trim() || !isSafeUrl(props.primary.href)) {
      errors.push("El botón primario es obligatorio con URL válida.");
    }
    if (props.secondary && (!props.secondary.label.trim() || !isSafeUrl(props.secondary.href))) {
      errors.push("El botón secundario requiere etiqueta y URL válida.");
    }
    if (!TONES.has(props.tone)) errors.push("Tono de CTA inválido.");
    return { valid: errors.length === 0, errors };
  },
  render(props, ctx = {}) {
    const doc = ctx.doc ?? document;
    const section = doc.createElement("section");
    section.className = "pl-block pl-cta";
    section.dataset.tone = TONES.has(props.tone) ? props.tone : "accent";

    const title = doc.createElement("h2");
    title.className = "pl-cta__title";
    title.textContent = props.title || "Llamada a la acción";
    section.appendChild(title);

    if (props.text && props.text.trim()) {
      const p = doc.createElement("p");
      p.className = "pl-cta__text";
      p.textContent = props.text.trim();
      section.appendChild(p);
    }

    const actions = doc.createElement("div");
    actions.className = "pl-cta__actions";

    if (props.primary && props.primary.label.trim() && isSafeUrl(props.primary.href)) {
      const a = doc.createElement("a");
      a.className = "pl-btn pl-btn--primary";
      a.setAttribute("href", props.primary.href.trim());
      if (isExternalHttpUrl(props.primary.href)) {
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
      }
      a.textContent = props.primary.label.trim();
      actions.appendChild(a);
    }

    if (props.secondary && props.secondary.label.trim() && isSafeUrl(props.secondary.href)) {
      const a = doc.createElement("a");
      a.className = "pl-btn pl-btn--secondary";
      a.setAttribute("href", props.secondary.href.trim());
      if (isExternalHttpUrl(props.secondary.href)) {
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
      }
      a.textContent = props.secondary.label.trim();
      actions.appendChild(a);
    }

    section.appendChild(actions);
    return section;
  },
};
