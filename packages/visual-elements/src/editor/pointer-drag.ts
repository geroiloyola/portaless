export interface PointerDragOptions {
  listEl: HTMLElement;
  onMove: (fromIndex: number, toIndex: number) => void;
}

/**
 * Optional native Pointer Events drag-and-drop initiated strictly from `.ad-handle`.
 * Disabled when `prefers-reduced-motion: reduce` is active. Zero inline styles.
 */
export function bindPointerDrag(opts: PointerDragOptions): () => void {
  const { listEl, onMove } = opts;
  let draggingIndex: number | null = null;
  let draggingEl: HTMLElement | null = null;
  let dropTargetIndex: number | null = null;
  let dropPosition: "before" | "after" = "after";

  function clearDropIndicators() {
    for (const item of Array.from(listEl.querySelectorAll<HTMLElement>("[data-drop]"))) {
      delete item.dataset.drop;
    }
  }

  function reset() {
    if (draggingEl) delete draggingEl.dataset.dragging;
    clearDropIndicators();
    draggingIndex = null;
    draggingEl = null;
    dropTargetIndex = null;
  }

  const onPointerDown = (event: PointerEvent) => {
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const target = event.target as HTMLElement | null;
    const handle = target?.closest<HTMLElement>(".ad-handle");
    if (!handle) return;
    const item = handle.closest<HTMLElement>("[data-index]");
    if (!item) return;

    const index = Number(item.dataset.index);
    if (!Number.isInteger(index)) return;

    event.preventDefault();
    draggingIndex = index;
    draggingEl = item;
    item.dataset.dragging = "true";
    if (typeof handle.setPointerCapture === "function") {
      try {
        handle.setPointerCapture(event.pointerId);
      } catch {
        // ignore synthetic pointer events without active pointerId
      }
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    if (draggingIndex === null) return;
    const items = Array.from(listEl.querySelectorAll<HTMLElement>("[data-index]"));
    clearDropIndicators();
    dropTargetIndex = null;

    for (const item of items) {
      const rect = item.getBoundingClientRect();
      if (event.clientY >= rect.top && event.clientY <= rect.bottom) {
        const idx = Number(item.dataset.index);
        if (!Number.isInteger(idx)) continue;
        const mid = rect.top + rect.height / 2;
        dropPosition = event.clientY < mid ? "before" : "after";
        item.dataset.drop = dropPosition;
        dropTargetIndex = idx;
        break;
      }
    }
  };

  const onPointerUp = () => {
    if (draggingIndex === null) return;
    const from = draggingIndex;
    let to = dropTargetIndex;
    const pos = dropPosition;
    reset();

    if (to === null || to === from) return;
    if (from < to && pos === "before") to -= 1;
    if (from > to && pos === "after") to += 1;
    if (to !== from && to >= 0) {
      onMove(from, to);
    }
  };

  listEl.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", reset);

  return () => {
    listEl.removeEventListener("pointerdown", onPointerDown);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", reset);
  };
}
