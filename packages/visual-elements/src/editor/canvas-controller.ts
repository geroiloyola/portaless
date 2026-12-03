import {
  BLOCK_REGISTRY,
  type AnyBlock,
  type BlockDefinition,
  type FeedSampleItem,
} from "../blocks/index";

export type StudioViewport = "desktop" | "tablet" | "mobile";
export type StudioCanvasTheme = "light" | "dark";

export interface CanvasControllerOptions {
  canvasEl: HTMLElement;
  pageEl: HTMLElement;
  onSelect: (blockId: string) => void;
  feedItems?: readonly FeedSampleItem[];
}

export interface CanvasController {
  renderAll(blocks: readonly AnyBlock[], selectedId: string | null): void;
  updateBlock(block: AnyBlock, blocks: readonly AnyBlock[], selectedId: string | null): void;
  setSelected(selectedId: string | null): void;
  setViewport(viewport: StudioViewport): void;
  setTheme(theme: StudioCanvasTheme): void;
  getTheme(): StudioCanvasTheme;
  getViewport(): StudioViewport;
}

export function createCanvasController(opts: CanvasControllerOptions): CanvasController {
  const { canvasEl, pageEl, onSelect } = opts;
  const nodeMap = new Map<string, HTMLElement>();
  let pendingRaf: number | null = null;
  let queuedUpdate: (() => void) | null = null;

  function heroIndexFor(blockId: string, blocks: readonly AnyBlock[]): number {
    let idx = 0;
    for (const b of blocks) {
      if (b.id === blockId) return idx;
      if (b.type === "hero") idx += 1;
    }
    return 0;
  }

  function buildWrapper(block: AnyBlock, blocks: readonly AnyBlock[], selectedId: string | null): HTMLElement {
    const doc = pageEl.ownerDocument;
    const wrap = doc.createElement("div");
    wrap.className = "ad-canvas-block";
    wrap.dataset.blockId = block.id;
    wrap.dataset.blockType = block.type;
    if (block.id === selectedId) {
      wrap.dataset.selected = "true";
    }

    const def = BLOCK_REGISTRY[block.type] as BlockDefinition<typeof block.type>;
    const rendered = def.render(block.props as never, {
      doc,
      heroIndex: block.type === "hero" ? heroIndexFor(block.id, blocks) : 0,
      feedItems: opts.feedItems,
    });
    wrap.appendChild(rendered);

    wrap.addEventListener("click", (event) => {
      // Prevent navigating away when clicking links inside the live studio canvas
      const anchor = (event.target as HTMLElement | null)?.closest("a");
      if (anchor) event.preventDefault();
      onSelect(block.id);
    });

    return wrap;
  }

  function renderAll(blocks: readonly AnyBlock[], selectedId: string | null): void {
    nodeMap.clear();
    pageEl.replaceChildren();
    const doc = pageEl.ownerDocument;

    if (blocks.length === 0) {
      const empty = doc.createElement("div");
      empty.className = "ad-canvas-empty";
      const title = doc.createElement("p");
      title.className = "ad-canvas-empty__title";
      title.textContent = "Una página en blanco.";
      const body = doc.createElement("p");
      body.className = "ad-canvas-empty__body";
      body.textContent = "Añade un bloque desde la estructura para empezar a componer tu página.";
      empty.appendChild(title);
      empty.appendChild(body);
      pageEl.appendChild(empty);
      return;
    }

    for (const block of blocks) {
      const wrap = buildWrapper(block, blocks, selectedId);
      nodeMap.set(block.id, wrap);
      pageEl.appendChild(wrap);
    }
  }

  function updateBlock(block: AnyBlock, blocks: readonly AnyBlock[], selectedId: string | null): void {
    const apply = () => {
      const existing = nodeMap.get(block.id);
      if (!existing || !existing.isConnected) {
        renderAll(blocks, selectedId);
        return;
      }
      const next = buildWrapper(block, blocks, selectedId);
      existing.replaceWith(next);
      nodeMap.set(block.id, next);
    };

    queuedUpdate = apply;
    if (pendingRaf !== null) return;
    if (typeof requestAnimationFrame === "function") {
      pendingRaf = requestAnimationFrame(() => {
        pendingRaf = null;
        const fn = queuedUpdate;
        queuedUpdate = null;
        fn?.();
      });
    } else {
      const fn = queuedUpdate;
      queuedUpdate = null;
      fn?.();
    }
  }

  function setSelected(selectedId: string | null): void {
    for (const [id, el] of nodeMap.entries()) {
      if (id === selectedId) {
        el.dataset.selected = "true";
      } else {
        delete el.dataset.selected;
      }
    }
  }

  function setViewport(viewport: StudioViewport): void {
    canvasEl.dataset.viewport = viewport;
  }

  function setTheme(theme: StudioCanvasTheme): void {
    canvasEl.dataset.theme = theme;
  }

  return {
    renderAll,
    updateBlock,
    setSelected,
    setViewport,
    setTheme,
    getTheme: () => (canvasEl.dataset.theme === "dark" ? "dark" : "light"),
    getViewport: () => {
      const v = canvasEl.dataset.viewport;
      return v === "tablet" || v === "mobile" ? v : "desktop";
    },
  };
}
