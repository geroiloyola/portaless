import type { BlockDefinition, ProseProps } from "./block-schema";
import { renderMarkdownToDom } from "./md-ast-to-dom";

const MEASURES = new Set(["narrow", "normal", "wide"]);

export const proseBlock: BlockDefinition<"prose"> = {
  type: "prose",
  label: "Prosa",
  description: "Texto editorial en Markdown con ancho de lectura controlado.",
  defaultProps: (): ProseProps => ({
    markdown: "Escribe tu texto aquí en **Markdown**.",
    measure: "normal",
  }),
  validate(props) {
    const errors: string[] = [];
    if (typeof props.markdown !== "string") {
      errors.push("El contenido Markdown debe ser texto.");
    } else if (props.markdown.length > 50_000) {
      errors.push("El bloque de prosa supera los 50 000 caracteres.");
    }
    if (!MEASURES.has(props.measure)) errors.push("Medida de prosa inválida.");
    return { valid: errors.length === 0, errors };
  },
  render(props, ctx = {}) {
    const doc = ctx.doc ?? document;
    const section = doc.createElement("section");
    section.className = "pl-block pl-prose";
    section.dataset.measure = MEASURES.has(props.measure) ? props.measure : "normal";
    section.appendChild(renderMarkdownToDom(props.markdown || "", doc));
    return section;
  },
};
