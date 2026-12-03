import type { BlockDefinition, CardsProps } from "./block-schema";
import { isExternalHttpUrl, isSafeUrl } from "./md-ast-to-dom";

const LAYOUTS = new Set(["grid", "bento"]);
const COLUMNS = new Set([2, 3, 4]);

export const cardsBlock: BlockDefinition<"cards"> = {
  type: "cards",
  label: "Tarjetas",
  description: "Rejilla o Bento editorial de hasta 12 tarjetas responsivas.",
  defaultProps: (): CardsProps => ({
    layout: "grid",
    columns: 3,
    items: [
      { title: "Primera idea", text: "Resumen breve y directo de este bloque." },
      { title: "Segunda idea", text: "Otro punto clave con enlace opcional." },
      { title: "Tercera idea", text: "Se adapta automáticamente a móvil." },
    ],
  }),
  validate(props) {
    const errors: string[] = [];
    if (!LAYOUTS.has(props.layout)) errors.push("Layout de tarjetas inválido.");
    if (!COLUMNS.has(props.columns)) errors.push("Las columnas deben ser 2, 3 o 4.");
    if (!Array.isArray(props.items)) {
      errors.push("items debe ser una lista.");
    } else {
      if (props.items.length > 12) errors.push("Máximo 12 tarjetas por bloque.");
      props.items.forEach((item, idx) => {
        if (!item.title || item.title.length > 80) {
          errors.push(`Tarjeta ${idx + 1}: título requerido (≤80).`);
        }
        if (item.text && item.text.length > 200) {
          errors.push(`Tarjeta ${idx + 1}: texto ≤200 caracteres.`);
        }
        if (item.href && !isSafeUrl(item.href)) {
          errors.push(`Tarjeta ${idx + 1}: URL inválida.`);
        }
        if (item.image) {
          if (!isSafeUrl(item.image.src)) errors.push(`Tarjeta ${idx + 1}: imagen inválida.`);
          if (!item.image.decorative && !item.image.alt.trim()) {
            errors.push(`Tarjeta ${idx + 1}: texto alternativo obligatorio.`);
          }
        }
        if (item.span !== undefined && item.span !== 1 && item.span !== 2) {
          errors.push(`Tarjeta ${idx + 1}: span debe ser 1 o 2.`);
        }
      });
    }
    return { valid: errors.length === 0, errors };
  },
  render(props, ctx = {}) {
    const doc = ctx.doc ?? document;
    const section = doc.createElement("section");
    section.className = "pl-block pl-cards";
    section.dataset.layout = LAYOUTS.has(props.layout) ? props.layout : "grid";
    section.dataset.columns = String(COLUMNS.has(props.columns) ? props.columns : 3);

    for (const item of (props.items || []).slice(0, 12)) {
      const card = doc.createElement("article");
      card.className = "pl-card";
      if (item.featured) card.dataset.featured = "true";
      if (item.span === 2) card.dataset.span = "2";

      if (item.image && isSafeUrl(item.image.src)) {
        const img = doc.createElement("img");
        img.className = "pl-card__img";
        img.setAttribute("src", item.image.src);
        img.setAttribute("alt", item.image.decorative ? "" : item.image.alt);
        if (item.image.decorative) img.setAttribute("aria-hidden", "true");
        img.setAttribute("loading", "lazy");
        card.appendChild(img);
      }

      const titleEl = doc.createElement("h3");
      titleEl.className = "pl-card__title";
      if (item.href && isSafeUrl(item.href)) {
        const a = doc.createElement("a");
        a.setAttribute("href", item.href);
        if (isExternalHttpUrl(item.href)) {
          a.setAttribute("target", "_blank");
          a.setAttribute("rel", "noopener noreferrer");
        }
        a.textContent = item.title;
        titleEl.appendChild(a);
      } else {
        titleEl.textContent = item.title;
      }
      card.appendChild(titleEl);

      if (item.text) {
        const p = doc.createElement("p");
        p.className = "pl-card__text";
        p.textContent = item.text;
        card.appendChild(p);
      }

      section.appendChild(card);
    }

    return section;
  },
};
