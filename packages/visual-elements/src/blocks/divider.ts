import type { BlockDefinition, DividerProps } from "./block-schema";

const STYLES = new Set(["rule", "space", "ornament"]);
const SIZES = new Set(["xs", "s", "m", "l", "xl"]);

export const dividerBlock: BlockDefinition<"divider"> = {
  type: "divider",
  label: "Separador",
  description: "Ritmo visual entre secciones mediante línea, espacio o adorno cuantizado.",
  defaultProps: (): DividerProps => ({
    style: "rule",
    size: "m",
  }),
  validate(props) {
    const errors: string[] = [];
    if (!STYLES.has(props.style)) errors.push("Estilo de separador inválido.");
    if (!SIZES.has(props.size)) errors.push("Tamaño de separador inválido.");
    return { valid: errors.length === 0, errors };
  },
  render(props, ctx = {}) {
    const doc = ctx.doc ?? document;
    const style = STYLES.has(props.style) ? props.style : "rule";
    const size = SIZES.has(props.size) ? props.size : "m";

    const div = doc.createElement("div");
    div.className = "pl-block pl-divider";
    div.dataset.style = style;
    div.dataset.size = size;
    div.setAttribute("role", "separator");

    if (style === "rule") {
      div.appendChild(doc.createElement("hr"));
    } else if (style === "ornament") {
      const span = doc.createElement("span");
      span.className = "pl-divider__ornament";
      span.setAttribute("aria-hidden", "true");
      span.textContent = "· · ·";
      div.appendChild(span);
    }

    return div;
  },
};
