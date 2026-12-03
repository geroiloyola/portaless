import type { BlockDefinition, FeedProps, FeedSampleItem } from "./block-schema";

const ORDERS = new Set(["recents", "top"]);

const SAMPLE_ITEMS: readonly FeedSampleItem[] = [
  { title: "Notas sobre publicación abierta", date: "Reciente", provenance: "manual", sample: true },
  { title: "Diseño editorial sin peso extra", date: "Esta semana", provenance: "revisada", sample: true },
  { title: "Cómo funciona el protocolo APW", date: "Este mes", provenance: "manual", sample: true },
];

const PROV_LABELS: Record<string, string> = {
  manual: "Autoría humana",
  revisada: "Revisada",
  auto: "Asistida por IA",
};

export const feedBlock: BlockDefinition<"feed"> = {
  type: "feed",
  label: "Publicaciones",
  description: "Lista automática de tus publicaciones con filtro opcional por tema.",
  defaultProps: (): FeedProps => ({
    source: "publications",
    limit: 5,
    flair: "",
    showProvenance: true,
    order: "recents",
  }),
  validate(props) {
    const errors: string[] = [];
    if (props.source !== "publications") errors.push("source debe ser 'publications'.");
    if (!Number.isInteger(props.limit) || props.limit < 1 || props.limit > 12) {
      errors.push("El límite debe ser un entero entre 1 y 12.");
    }
    if (!ORDERS.has(props.order)) errors.push("Orden inválido.");
    return { valid: errors.length === 0, errors };
  },
  render(props, ctx = {}) {
    const doc = ctx.doc ?? document;
    const section = doc.createElement("section");
    section.className = "pl-block pl-feed";
    section.dataset.order = ORDERS.has(props.order) ? props.order : "recents";

    const items =
      ctx.feedItems && ctx.feedItems.length > 0
        ? ctx.feedItems.slice(0, props.limit)
        : SAMPLE_ITEMS.slice(0, Math.min(3, Math.max(1, props.limit)));

    const list = doc.createElement("ul");
    list.className = "pl-feed__list";

    for (const item of items) {
      const li = doc.createElement("li");
      li.className = "pl-feed__item";

      const title = doc.createElement("span");
      title.className = "pl-feed__title";
      title.textContent = item.title;
      li.appendChild(title);

      const meta = doc.createElement("span");
      meta.className = "pl-feed__meta";

      if (item.sample) {
        const badge = doc.createElement("span");
        badge.className = "pl-feed__sample";
        badge.textContent = "Ejemplo";
        meta.appendChild(badge);
      }

      if (props.showProvenance && item.provenance) {
        const prov = doc.createElement("span");
        prov.className = "pl-feed__prov";
        prov.dataset.provenance = item.provenance;
        prov.textContent = PROV_LABELS[item.provenance] ?? item.provenance;
        meta.appendChild(prov);
      }

      if (item.date) {
        const dateEl = doc.createElement("span");
        dateEl.className = "pl-feed__date";
        dateEl.textContent = item.date;
        meta.appendChild(dateEl);
      }

      li.appendChild(meta);
      list.appendChild(li);
    }

    section.appendChild(list);
    return section;
  },
};
