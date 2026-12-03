import { BLOCK_REGISTRY, type AnyBlock } from "../blocks/index";

export interface BlockKeyboardOptions {
  listEl: HTMLElement;
  getBlocks: () => readonly AnyBlock[];
  getSelectedId: () => string | null;
  onSelect: (blockId: string) => void;
  onMove: (fromIndex: number, toIndex: number) => void;
  onFocusInspector: () => void;
  onDuplicate: (blockId: string) => void;
  onDelete: (blockId: string) => void;
  onAnnounce: (message: string) => void;
}

export function bindBlockKeyboard(opts: BlockKeyboardOptions): () => void {
  const handler = (event: KeyboardEvent) => {
    const blocks = opts.getBlocks();
    if (blocks.length === 0) return;

    const selectedId = opts.getSelectedId();
    const currentIndex = selectedId ? blocks.findIndex((b) => b.id === selectedId) : 0;
    const idx = currentIndex >= 0 ? currentIndex : 0;
    const block = blocks[idx];
    if (!block) return;

    if (event.altKey && event.key === "ArrowUp") {
      event.preventDefault();
      if (idx > 0) {
        opts.onMove(idx, idx - 1);
        const label = BLOCK_REGISTRY[block.type].label;
        opts.onAnnounce(`${label} movido a la posición ${idx} de ${blocks.length}`);
      }
      return;
    }

    if (event.altKey && event.key === "ArrowDown") {
      event.preventDefault();
      if (idx < blocks.length - 1) {
        opts.onMove(idx, idx + 1);
        const label = BLOCK_REGISTRY[block.type].label;
        opts.onAnnounce(`${label} movido a la posición ${idx + 2} de ${blocks.length}`);
      }
      return;
    }

    if (!event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.key === "ArrowUp") {
        event.preventDefault();
        const prev = blocks[Math.max(0, idx - 1)];
        if (prev) opts.onSelect(prev.id);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        const next = blocks[Math.min(blocks.length - 1, idx + 1)];
        if (next) opts.onSelect(next.id);
      } else if (event.key === "Enter") {
        event.preventDefault();
        opts.onFocusInspector();
      } else if (event.key === "d" || event.key === "D") {
        event.preventDefault();
        opts.onDuplicate(block.id);
      } else if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        opts.onDelete(block.id);
      }
    }
  };

  opts.listEl.addEventListener("keydown", handler);
  return () => opts.listEl.removeEventListener("keydown", handler);
}
