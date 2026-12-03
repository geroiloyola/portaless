import {
  BLOCK_REGISTRY,
  type AnyBlock,
  type BlockTone,
  type CardsColumns,
  type DividerSize,
  type DividerStyle,
  type ProfileLinkKind,
} from "../blocks/index";

export interface InspectorControllerOptions {
  containerEl: HTMLElement;
  onUpdate: (block: AnyBlock) => void;
  onDuplicate: (blockId: string) => void;
  onDelete: (blockId: string) => void;
}

export interface InspectorController {
  render(block: AnyBlock | null, blocks: readonly AnyBlock[]): void;
  focusFirstField(): void;
}

function createField(
  doc: Document,
  labelText: string,
  control: HTMLElement
): HTMLLabelElement {
  const label = doc.createElement("label");
  label.className = "ad-insp-field";
  const span = doc.createElement("span");
  span.className = "ad-insp-field__label";
  span.textContent = labelText;
  label.appendChild(span);
  label.appendChild(control);
  return label;
}

function createTextInput(
  doc: Document,
  value: string,
  maxLength: number,
  onInput: (val: string) => void,
  placeholder = ""
): HTMLInputElement {
  const input = doc.createElement("input");
  input.type = "text";
  input.className = "ad-insp-input";
  input.value = value;
  input.maxLength = maxLength;
  if (placeholder) input.placeholder = placeholder;
  input.addEventListener("input", () => onInput(input.value));
  return input;
}

function createSelect(
  doc: Document,
  value: string,
  options: ReadonlyArray<{ value: string; label: string }>,
  onChange: (val: string) => void
): HTMLSelectElement {
  const select = doc.createElement("select");
  select.className = "ad-insp-input";
  for (const opt of options) {
    const o = doc.createElement("option");
    o.value = opt.value;
    o.textContent = opt.label;
    if (opt.value === value) o.selected = true;
    select.appendChild(o);
  }
  select.addEventListener("change", () => onChange(select.value));
  return select;
}

export function createInspectorController(opts: InspectorControllerOptions): InspectorController {
  const { containerEl, onUpdate, onDuplicate, onDelete } = opts;

  function render(block: AnyBlock | null, blocks: readonly AnyBlock[]): void {
    const doc = containerEl.ownerDocument;
    containerEl.replaceChildren();

    if (!block) {
      const empty = doc.createElement("p");
      empty.className = "ad-insp-empty";
      empty.textContent = "Selecciona un bloque para editar sus propiedades.";
      containerEl.appendChild(empty);
      return;
    }

    const def = BLOCK_REGISTRY[block.type];
    const head = doc.createElement("div");
    head.className = "ad-insp-head";
    const h2 = doc.createElement("h2");
    h2.className = "ad-insp-title";
    h2.textContent = def.label;
    const actions = doc.createElement("div");
    actions.className = "ad-insp-head-actions";

    const dupBtn = doc.createElement("button");
    dupBtn.type = "button";
    dupBtn.className = "ad-btn ad-btn--ghost";
    dupBtn.textContent = "Duplicar";
    dupBtn.addEventListener("click", () => onDuplicate(block.id));

    const delBtn = doc.createElement("button");
    delBtn.type = "button";
    delBtn.className = "ad-btn ad-btn--ghost";
    delBtn.textContent = "Eliminar";
    delBtn.addEventListener("click", () => onDelete(block.id));

    actions.appendChild(dupBtn);
    actions.appendChild(delBtn);
    head.appendChild(h2);
    head.appendChild(actions);
    containerEl.appendChild(head);

    const form = doc.createElement("div");
    form.className = "ad-insp-form";

    if (block.type === "hero") {
      const heroIndex = blocks.filter((b) => b.type === "hero").findIndex((b) => b.id === block.id);
      if (heroIndex > 0) {
        const note = doc.createElement("p");
        note.className = "ad-insp-note";
        note.textContent = "Este Hero secundario se renderiza como H2 para mantener un único H1 en la página.";
        form.appendChild(note);
      }
      form.appendChild(
        createField(
          doc,
          "Antetítulo (≤40)",
          createTextInput(doc, block.props.eyebrow ?? "", 40, (v) => {
            block.props.eyebrow = v;
            onUpdate(block);
          })
        )
      );
      form.appendChild(
        createField(
          doc,
          "Título (≤120)",
          createTextInput(doc, block.props.title, 120, (v) => {
            block.props.title = v;
            onUpdate(block);
          })
        )
      );
      const ledeArea = doc.createElement("textarea");
      ledeArea.className = "ad-insp-textarea";
      ledeArea.rows = 3;
      ledeArea.maxLength = 280;
      ledeArea.value = block.props.lede ?? "";
      ledeArea.addEventListener("input", () => {
        block.props.lede = ledeArea.value;
        onUpdate(block);
      });
      form.appendChild(createField(doc, "Entradilla (≤280)", ledeArea));

      form.appendChild(
        createField(
          doc,
          "Tono",
          createSelect(
            doc,
            block.props.tone,
            [
              { value: "paper", label: "Papel" },
              { value: "ink", label: "Tinta" },
              { value: "accent", label: "Acento" },
            ],
            (v) => {
              block.props.tone = v as BlockTone;
              onUpdate(block);
            }
          )
        )
      );
      form.appendChild(
        createField(
          doc,
          "Alineación",
          createSelect(
            doc,
            block.props.align,
            [
              { value: "start", label: "Izquierda" },
              { value: "center", label: "Centrado" },
            ],
            (v) => {
              block.props.align = v === "center" ? "center" : "start";
              onUpdate(block);
            }
          )
        )
      );
      form.appendChild(
        createField(
          doc,
          "Botón CTA — etiqueta (opcional)",
          createTextInput(doc, block.props.cta?.label ?? "", 32, (v) => {
            if (!v.trim()) {
              delete block.props.cta;
            } else {
              block.props.cta = { label: v, href: block.props.cta?.href || "/" };
            }
            onUpdate(block);
          })
        )
      );
      form.appendChild(
        createField(
          doc,
          "Botón CTA — enlace",
          createTextInput(doc, block.props.cta?.href ?? "", 240, (v) => {
            if (block.props.cta) {
              block.props.cta.href = v;
              onUpdate(block);
            }
          }, "/explore/")
        )
      );
    } else if (block.type === "prose") {
      const toolbar = doc.createElement("div");
      toolbar.className = "ad-prose-toolbar";
      const area = doc.createElement("textarea");
      area.className = "ad-insp-textarea ad-insp-textarea--prose";
      area.rows = 8;
      area.value = block.props.markdown;
      area.setAttribute("data-insp-prose-input", "true");
      area.addEventListener("input", () => {
        block.props.markdown = area.value;
        onUpdate(block);
      });

      const wrapSelection = (before: string, after: string, fallback: string) => {
        const start = area.selectionStart ?? area.value.length;
        const end = area.selectionEnd ?? area.value.length;
        const selected = area.value.slice(start, end) || fallback;
        area.value = area.value.slice(0, start) + before + selected + after + area.value.slice(end);
        block.props.markdown = area.value;
        onUpdate(block);
        area.focus();
      };

      const boldBtn = doc.createElement("button");
      boldBtn.type = "button";
      boldBtn.className = "ad-btn ad-btn--ghost";
      boldBtn.textContent = "Negrita";
      boldBtn.addEventListener("click", () => wrapSelection("**", "**", "texto"));

      const linkBtn = doc.createElement("button");
      linkBtn.type = "button";
      linkBtn.className = "ad-btn ad-btn--ghost";
      linkBtn.textContent = "Enlace";
      linkBtn.addEventListener("click", () => wrapSelection("[", "](https://)", "enlace"));

      const listBtn = doc.createElement("button");
      listBtn.type = "button";
      listBtn.className = "ad-btn ad-btn--ghost";
      listBtn.textContent = "Lista";
      listBtn.addEventListener("click", () => wrapSelection("\n- ", "", "elemento"));

      toolbar.appendChild(boldBtn);
      toolbar.appendChild(linkBtn);
      toolbar.appendChild(listBtn);
      form.appendChild(toolbar);
      form.appendChild(createField(doc, "Contenido Markdown", area));
      form.appendChild(
        createField(
          doc,
          "Medida de lectura",
          createSelect(
            doc,
            block.props.measure,
            [
              { value: "narrow", label: "Estrecha" },
              { value: "normal", label: "Normal" },
              { value: "wide", label: "Ancha" },
            ],
            (v) => {
              block.props.measure = v === "narrow" || v === "wide" ? v : "normal";
              onUpdate(block);
            }
          )
        )
      );
    } else if (block.type === "cards") {
      form.appendChild(
        createField(
          doc,
          "Diseño",
          createSelect(
            doc,
            block.props.layout,
            [
              { value: "grid", label: "Rejilla" },
              { value: "bento", label: "Bento" },
            ],
            (v) => {
              block.props.layout = v === "bento" ? "bento" : "grid";
              onUpdate(block);
            }
          )
        )
      );
      form.appendChild(
        createField(
          doc,
          "Columnas",
          createSelect(
            doc,
            String(block.props.columns),
            [
              { value: "2", label: "2 columnas" },
              { value: "3", label: "3 columnas" },
              { value: "4", label: "4 columnas" },
            ],
            (v) => {
              block.props.columns = Number(v) as CardsColumns;
              onUpdate(block);
            }
          )
        )
      );

      block.props.items.forEach((item, idx) => {
        const cardGroup = doc.createElement("fieldset");
        cardGroup.className = "ad-insp-group";
        const legend = doc.createElement("legend");
        legend.textContent = `Tarjeta ${idx + 1}`;
        cardGroup.appendChild(legend);
        cardGroup.appendChild(
          createField(
            doc,
            "Título",
            createTextInput(doc, item.title, 80, (v) => {
              item.title = v;
              onUpdate(block);
            })
          )
        );
        cardGroup.appendChild(
          createField(
            doc,
            "Texto",
            createTextInput(doc, item.text, 200, (v) => {
              item.text = v;
              onUpdate(block);
            })
          )
        );
        form.appendChild(cardGroup);
      });

      if (block.props.items.length < 12) {
        const addCardBtn = doc.createElement("button");
        addCardBtn.type = "button";
        addCardBtn.className = "ad-btn";
        addCardBtn.textContent = "+ Añadir tarjeta";
        addCardBtn.addEventListener("click", () => {
          block.props.items.push({ title: "Nueva tarjeta", text: "Descripción breve." });
          onUpdate(block);
          render(block, blocks);
        });
        form.appendChild(addCardBtn);
      }
    } else if (block.type === "feed") {
      const limitInput = doc.createElement("input");
      limitInput.type = "number";
      limitInput.min = "1";
      limitInput.max = "12";
      limitInput.className = "ad-insp-input";
      limitInput.value = String(block.props.limit);
      limitInput.addEventListener("input", () => {
        const n = Math.min(12, Math.max(1, Number(limitInput.value) || 1));
        block.props.limit = n;
        onUpdate(block);
      });
      form.appendChild(createField(doc, "Cantidad (1–12)", limitInput));
      form.appendChild(
        createField(
          doc,
          "Filtrar por flair (opcional)",
          createTextInput(doc, block.props.flair ?? "", 32, (v) => {
            block.props.flair = v;
            onUpdate(block);
          })
        )
      );
      form.appendChild(
        createField(
          doc,
          "Orden",
          createSelect(
            doc,
            block.props.order,
            [
              { value: "recents", label: "Más recientes" },
              { value: "top", label: "Destacados" },
            ],
            (v) => {
              block.props.order = v === "top" ? "top" : "recents";
              onUpdate(block);
            }
          )
        )
      );
    } else if (block.type === "profile") {
      form.appendChild(
        createField(
          doc,
          "Nombre (≤60)",
          createTextInput(doc, block.props.name, 60, (v) => {
            block.props.name = v;
            onUpdate(block);
          })
        )
      );
      form.appendChild(
        createField(
          doc,
          "Rol / subtítulo",
          createTextInput(doc, block.props.role ?? "", 80, (v) => {
            block.props.role = v;
            onUpdate(block);
          })
        )
      );
      const bioArea = doc.createElement("textarea");
      bioArea.className = "ad-insp-textarea";
      bioArea.rows = 3;
      bioArea.maxLength = 400;
      bioArea.value = block.props.bio;
      bioArea.addEventListener("input", () => {
        block.props.bio = bioArea.value;
        onUpdate(block);
      });
      form.appendChild(createField(doc, "Biografía (≤400)", bioArea));

      block.props.links.forEach((link, idx) => {
        const linkGroup = doc.createElement("fieldset");
        linkGroup.className = "ad-insp-group";
        const legend = doc.createElement("legend");
        legend.textContent = `Enlace ${idx + 1}`;
        linkGroup.appendChild(legend);
        linkGroup.appendChild(
          createField(
            doc,
            "Etiqueta",
            createTextInput(doc, link.label, 40, (v) => {
              link.label = v;
              onUpdate(block);
            })
          )
        );
        linkGroup.appendChild(
          createField(
            doc,
            "URL",
            createTextInput(doc, link.href, 240, (v) => {
              link.href = v;
              onUpdate(block);
            })
          )
        );
        linkGroup.appendChild(
          createField(
            doc,
            "Tipo",
            createSelect(
              doc,
              link.kind,
              [
                { value: "web", label: "Web" },
                { value: "github", label: "GitHub (rel=me)" },
                { value: "mastodon", label: "Mastodon (rel=me)" },
                { value: "email", label: "Email" },
                { value: "rss", label: "RSS" },
              ],
              (v) => {
                link.kind = v as ProfileLinkKind;
                onUpdate(block);
              }
            )
          )
        );
        form.appendChild(linkGroup);
      });
    } else if (block.type === "cta") {
      form.appendChild(
        createField(
          doc,
          "Título (≤100)",
          createTextInput(doc, block.props.title, 100, (v) => {
            block.props.title = v;
            onUpdate(block);
          })
        )
      );
      form.appendChild(
        createField(
          doc,
          "Texto (≤200)",
          createTextInput(doc, block.props.text ?? "", 200, (v) => {
            block.props.text = v;
            onUpdate(block);
          })
        )
      );
      form.appendChild(
        createField(
          doc,
          "Botón primario — etiqueta",
          createTextInput(doc, block.props.primary.label, 32, (v) => {
            block.props.primary.label = v;
            onUpdate(block);
          })
        )
      );
      form.appendChild(
        createField(
          doc,
          "Botón primario — enlace",
          createTextInput(doc, block.props.primary.href, 240, (v) => {
            block.props.primary.href = v;
            onUpdate(block);
          })
        )
      );
      form.appendChild(
        createField(
          doc,
          "Tono",
          createSelect(
            doc,
            block.props.tone,
            [
              { value: "paper", label: "Papel" },
              { value: "ink", label: "Tinta" },
              { value: "accent", label: "Acento" },
            ],
            (v) => {
              block.props.tone = v as BlockTone;
              onUpdate(block);
            }
          )
        )
      );
    } else if (block.type === "divider") {
      form.appendChild(
        createField(
          doc,
          "Estilo",
          createSelect(
            doc,
            block.props.style,
            [
              { value: "rule", label: "Línea" },
              { value: "space", label: "Espacio" },
              { value: "ornament", label: "Adorno" },
            ],
            (v) => {
              block.props.style = v as DividerStyle;
              onUpdate(block);
            }
          )
        )
      );
      form.appendChild(
        createField(
          doc,
          "Tamaño",
          createSelect(
            doc,
            block.props.size,
            [
              { value: "xs", label: "XS" },
              { value: "s", label: "S" },
              { value: "m", label: "M" },
              { value: "l", label: "L" },
              { value: "xl", label: "XL" },
            ],
            (v) => {
              block.props.size = v as DividerSize;
              onUpdate(block);
            }
          )
        )
      );
    }

    containerEl.appendChild(form);
  }

  function focusFirstField(): void {
    const el = containerEl.querySelector<HTMLElement>("input, textarea, select, button");
    el?.focus();
  }

  return { render, focusFirstField };
}
