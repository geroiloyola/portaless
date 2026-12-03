import { BLOCK_REGISTRY, type AnyBlock } from "../blocks/index";

export interface TreeControllerOptions {
  listEl: HTMLUListElement;
  liveEl: HTMLElement;
  emptyEl: HTMLElement;
  onSelect: (blockId: string) => void;
  onMove: (fromIndex: number, toIndex: number) => void;
}

export interface TreeController {
  render(blocks: readonly AnyBlock[], selectedId: string | null): void;
  announce(message: string): void;
  focusOption(blockId: string): void;
}

function summaryForBlock(block: AnyBlock): string {
  switch (block.type) {
    case "hero":
      return block.props.title || "Hero";
    case "prose": {
      const firstLine = (block.props.markdown || "").split("\n")[0]?.replace(/^#+\s*/, "").trim();
      return firstLine ? firstLine.slice(0, 36) : "Prosa";
    }
    case "cards":
      return `${block.props.items.length} tarjetas`;
    case "feed":
      return `Publicaciones (${block.props.limit})`;
    case "profile":
      return block.props.name || "Perfil";
    case "cta":
      return block.props.title || "Llamada a la acción";
    case "divider":
      return `Separador (${block.props.size})`;
  }
}

export function createTreeController(opts: TreeControllerOptions): TreeController {
  const { listEl, liveEl, emptyEl, onSelect, onMove } = opts;

  function announce(message: string): void {
    liveEl.textContent = "";
    // Force screen-reader re-announcement on identical successive messages
    window.setTimeout(() => {
      liveEl.textContent = message;
    }, 10);
  }

  function render(blocks: readonly AnyBlock[], selectedId: string | null): void {
    listEl.replaceChildren();
    const doc = listEl.ownerDocument;
    emptyEl.hidden = blocks.length > 0;
    listEl.hidden = blocks.length === 0;

    blocks.forEach((block, index) => {
      const def = BLOCK_REGISTRY[block.type];
      const li = doc.createElement("li");
      li.className = "ad-tree-item";
      li.setAttribute("role", "option");
      li.id = `ad-tree-opt-${block.id}`;
      li.dataset.blockId = block.id;
      li.dataset.index = String(index);
      const isSelected = block.id === selectedId;
      li.setAttribute("aria-selected", isSelected ? "true" : "false");
      li.tabIndex = isSelected ? 0 : -1;

      const handle = doc.createElement("span");
      handle.className = "ad-handle";
      handle.setAttribute("aria-hidden", "true");
      handle.setAttribute("title", "Arrastrar para reordenar");
      handle.textContent = "⋮⋮";

      const info = doc.createElement("span");
      info.className = "ad-tree-item__info";
      const typeSpan = doc.createElement("span");
      typeSpan.className = "ad-tree-item__type";
      typeSpan.textContent = def.label;
      const previewSpan = doc.createElement("span");
      previewSpan.className = "ad-tree-item__preview";
      previewSpan.textContent = summaryForBlock(block);
      info.appendChild(typeSpan);
      info.appendChild(previewSpan);

      const controls = doc.createElement("span");
      controls.className = "ad-tree-item__controls";

      const upBtn = doc.createElement("button");
      upBtn.type = "button";
      upBtn.className = "ad-tree-move-btn";
      upBtn.textContent = "↑";
      upBtn.setAttribute("aria-label", `Subir ${def.label} (posición ${index + 1} de ${blocks.length})`);
      upBtn.disabled = index === 0;
      upBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        if (index > 0) {
          onMove(index, index - 1);
          announce(`${def.label} movido a la posición ${index} de ${blocks.length}`);
        }
      });

      const downBtn = doc.createElement("button");
      downBtn.type = "button";
      downBtn.className = "ad-tree-move-btn";
      downBtn.textContent = "↓";
      downBtn.setAttribute("aria-label", `Bajar ${def.label} (posición ${index + 1} de ${blocks.length})`);
      downBtn.disabled = index === blocks.length - 1;
      downBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        if (index < blocks.length - 1) {
          onMove(index, index + 1);
          announce(`${def.label} movido a la posición ${index + 2} de ${blocks.length}`);
        }
      });

      controls.appendChild(upBtn);
      controls.appendChild(downBtn);

      li.appendChild(handle);
      li.appendChild(info);
      li.appendChild(controls);

      li.addEventListener("click", () => onSelect(block.id));
      listEl.appendChild(li);
    });
  }

  function focusOption(blockId: string): void {
    const opt = listEl.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(blockId)}"]`);
    opt?.focus();
  }

  return { render, announce, focusOption };
}
