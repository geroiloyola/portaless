import type { PageLayout } from "../types";
import type { PageStore } from "../persistence/page-store";
import {
  BLOCK_ORDER,
  BLOCK_REGISTRY,
  blocksToPageLayout,
  createBlock,
  createBlockId,
  pageLayoutToBlocks,
  serializeBlocksToMarkdown,
  type AnyBlock,
  type BlockType,
  type FeedSampleItem,
} from "../blocks/index";
import {
  createCanvasController,
  type StudioCanvasTheme,
  type StudioViewport,
} from "./canvas-controller";
import { createTreeController } from "./tree-controller";
import { createInspectorController } from "./inspector-controller";
import { bindBlockKeyboard } from "./block-keyboard";
import { bindPointerDrag } from "./pointer-drag";
import {
  createMobileQuickEditor,
  MOBILE_QUICK_EDITOR_NOTICE,
  summarizeBlock,
} from "./mobile-quick-editor";

export { MOBILE_QUICK_EDITOR_NOTICE, summarizeBlock };

export interface VisualStudioOptions {
  initialPage: PageLayout;
  store: PageStore;
  themePack: string;
  initialCanvasTheme?: StudioCanvasTheme;
  feedItems?: readonly FeedSampleItem[];
  onChange?: (layout: PageLayout) => void;
  onStatusChange?: (status: PageLayout["status"]) => void;
}

export interface VisualStudioHandle {
  save(): Promise<void>;
  exportJSON(): string;
  exportMarkdown(): string;
  setViewport(viewport: StudioViewport): void;
  setCanvasTheme(theme: StudioCanvasTheme): void;
  openMobilePreview(): void;
  addBlock(type: BlockType): void;
  getBlocks(): readonly AnyBlock[];
  destroy(): void;
}

function quickHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function mountVisualStudio(
  rootEl: HTMLElement,
  opts: VisualStudioOptions
): VisualStudioHandle {
  const doc = rootEl.ownerDocument;
  rootEl.replaceChildren();

  let pageMeta: PageLayout = { ...opts.initialPage };
  let blocks: AnyBlock[] = pageLayoutToBlocks(opts.initialPage);
  let selectedId: string | null = blocks[0]?.id ?? null;
  let dirty = false;
  let activeMobilePane: "structure" | "canvas" | "inspector" = "canvas";

  // Build 3-zone studio layout (100% safe DOM APIs, zero inline styles)
  const studio = doc.createElement("div");
  studio.className = "ad-studio";
  studio.dataset.mobilePane = activeMobilePane;
  studio.dataset.tabletTab = "structure";

  // --- Zone 1: Structure (Tree + Catalog) ---
  const structurePane = doc.createElement("aside");
  structurePane.className = "ad-studio-pane ad-studio-pane--structure";
  structurePane.setAttribute("aria-label", "Estructura de bloques");

  const structureHead = doc.createElement("div");
  structureHead.className = "ad-studio-pane__head";
  const structureTitle = doc.createElement("h2");
  structureTitle.className = "ad-studio-pane__title";
  structureTitle.textContent = "Estructura";
  structureHead.appendChild(structureTitle);
  structurePane.appendChild(structureHead);

  const treeEmpty = doc.createElement("p");
  treeEmpty.className = "ad-tree-empty";
  treeEmpty.textContent = "Una página en blanco.";
  structurePane.appendChild(treeEmpty);

  const treeList = doc.createElement("ul");
  treeList.className = "ad-tree-list";
  treeList.setAttribute("role", "listbox");
  treeList.setAttribute("aria-label", "Bloques de la página");
  structurePane.appendChild(treeList);

  const liveRegion = doc.createElement("div");
  liveRegion.className = "sr-only";
  liveRegion.setAttribute("aria-live", "polite");
  liveRegion.setAttribute("data-studio-live", "true");
  structurePane.appendChild(liveRegion);

  // Catalog of 7 V1 semantic blocks
  const catalogSection = doc.createElement("section");
  catalogSection.className = "ad-catalog";
  catalogSection.setAttribute("aria-label", "Añadir bloque");

  const catalogTitle = doc.createElement("h3");
  catalogTitle.className = "ad-catalog__title";
  catalogTitle.textContent = "Añadir bloque";
  catalogSection.appendChild(catalogTitle);

  const catalogFilter = doc.createElement("input");
  catalogFilter.type = "search";
  catalogFilter.className = "ad-insp-input ad-catalog__search";
  catalogFilter.placeholder = "Filtrar bloques…";
  catalogFilter.setAttribute("aria-label", "Filtrar bloques del catálogo");
  catalogSection.appendChild(catalogFilter);

  const catalogGrid = doc.createElement("div");
  catalogGrid.className = "ad-catalog__grid";
  catalogSection.appendChild(catalogGrid);

  const catalogEmpty = doc.createElement("p");
  catalogEmpty.className = "ad-catalog__empty";
  catalogEmpty.textContent = "Sin bloques coincidentes.";
  catalogEmpty.hidden = true;
  catalogSection.appendChild(catalogEmpty);

  structurePane.appendChild(catalogSection);

  // --- Zone 2: Live Canvas ---
  const canvasPane = doc.createElement("section");
  canvasPane.className = "ad-studio-pane ad-studio-pane--canvas";
  canvasPane.setAttribute("aria-label", "Lienzo en vivo");

  const canvasViewportEl = doc.createElement("div");
  canvasViewportEl.className = "ad-canvas";
  canvasViewportEl.setAttribute("data-ad-canvas", "");
  canvasViewportEl.dataset.themePack = opts.themePack;
  canvasViewportEl.dataset.theme = opts.initialCanvasTheme ?? "light";
  canvasViewportEl.dataset.viewport = "desktop";

  const canvasPageEl = doc.createElement("div");
  canvasPageEl.className = "ad-canvas__page";
  canvasViewportEl.appendChild(canvasPageEl);
  canvasPane.appendChild(canvasViewportEl);

  // --- Zone 3: Inspector ---
  const inspectorPane = doc.createElement("aside");
  inspectorPane.className = "ad-studio-pane ad-studio-pane--inspector";
  inspectorPane.setAttribute("aria-label", "Inspector de propiedades");

  // Page meta bar (title + status) inside Inspector top
  const metaGroup = doc.createElement("div");
  metaGroup.className = "ad-insp-meta";
  const pageTitleLabel = doc.createElement("label");
  pageTitleLabel.className = "ad-insp-field";
  const pageTitleSpan = doc.createElement("span");
  pageTitleSpan.className = "ad-insp-field__label";
  pageTitleSpan.textContent = "Título de la página";
  const pageTitleInput = doc.createElement("input");
  pageTitleInput.type = "text";
  pageTitleInput.className = "ad-insp-input";
  pageTitleInput.value = pageMeta.title || "";
  pageTitleInput.addEventListener("input", () => {
    pageMeta = { ...pageMeta, title: pageTitleInput.value };
    markDirty();
  });
  pageTitleLabel.appendChild(pageTitleSpan);
  pageTitleLabel.appendChild(pageTitleInput);
  metaGroup.appendChild(pageTitleLabel);

  const statusLabel = doc.createElement("label");
  statusLabel.className = "ad-insp-field";
  const statusSpan = doc.createElement("span");
  statusSpan.className = "ad-insp-field__label";
  statusSpan.textContent = "Estado";
  const statusSelect = doc.createElement("select");
  statusSelect.className = "ad-insp-input";
  for (const [val, txt] of [
    ["published", "Publicada"],
    ["draft", "Borrador"],
    ["private", "Privada"],
  ] as const) {
    const o = doc.createElement("option");
    o.value = val;
    o.textContent = txt;
    if ((pageMeta.status ?? "published") === val) o.selected = true;
    statusSelect.appendChild(o);
  }
  statusSelect.addEventListener("change", () => {
    const nextStatus = statusSelect.value as PageLayout["status"];
    pageMeta = { ...pageMeta, status: nextStatus };
    opts.onStatusChange?.(nextStatus);
    markDirty();
  });
  statusLabel.appendChild(statusSpan);
  statusLabel.appendChild(statusSelect);
  metaGroup.appendChild(statusLabel);
  inspectorPane.appendChild(metaGroup);

  const inspectorBody = doc.createElement("div");
  inspectorBody.className = "ad-insp-body";
  inspectorPane.appendChild(inspectorBody);

  // Mobile tab bar (<768px)
  const mobileTabs = doc.createElement("div");
  mobileTabs.className = "ad-studio-mobile-tabs";
  mobileTabs.setAttribute("role", "tablist");
  mobileTabs.setAttribute("aria-label", "Zonas del editor");

  const mobileTabDefs: ReadonlyArray<{ id: "structure" | "canvas" | "inspector"; label: string }> = [
    { id: "structure", label: "Estructura" },
    { id: "canvas", label: "Lienzo" },
    { id: "inspector", label: "Inspector" },
  ];
  const mobileTabBtns: HTMLButtonElement[] = [];
  for (const tab of mobileTabDefs) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.role = "tab";
    btn.className = "ad-studio-mobile-tab";
    btn.dataset.pane = tab.id;
    btn.setAttribute("aria-selected", tab.id === activeMobilePane ? "true" : "false");
    btn.textContent = tab.label;
    btn.addEventListener("click", () => {
      activeMobilePane = tab.id;
      studio.dataset.mobilePane = tab.id;
      for (const b of mobileTabBtns) {
        b.setAttribute("aria-selected", b.dataset.pane === tab.id ? "true" : "false");
      }
    });
    mobileTabBtns.push(btn);
    mobileTabs.appendChild(btn);
  }

  studio.appendChild(structurePane);
  studio.appendChild(canvasPane);
  studio.appendChild(inspectorPane);
  studio.appendChild(mobileTabs);
  rootEl.appendChild(studio);

  // --- Controllers ---
  function compileCurrentLayout(): PageLayout {
    return blocksToPageLayout(blocks, {
      ...pageMeta,
      slug: pageMeta.slug,
      title: pageMeta.title || pageMeta.slug,
    });
  }

  function emitChange(): void {
    const layout = compileCurrentLayout();
    const hash = quickHash(JSON.stringify(layout.root));
    opts.onChange?.(layout);
    window.dispatchEvent(
      new CustomEvent("portaless:editor-change", {
        detail: { dirty, blockCount: blocks.length, hash },
      })
    );
  }

  function markDirty(): void {
    dirty = true;
    emitChange();
  }

  function getSelectedBlock(): AnyBlock | null {
    if (!selectedId) return null;
    return blocks.find((b) => b.id === selectedId) ?? null;
  }

  const canvasCtrl = createCanvasController({
    canvasEl: canvasViewportEl,
    pageEl: canvasPageEl,
    feedItems: opts.feedItems,
    onSelect: (id) => selectBlock(id),
  });

  const treeCtrl = createTreeController({
    listEl: treeList,
    liveEl: liveRegion,
    emptyEl: treeEmpty,
    onSelect: (id) => selectBlock(id),
    onMove: (from, to) => moveBlock(from, to),
  });

  const inspectorCtrl = createInspectorController({
    containerEl: inspectorBody,
    onUpdate: (updatedBlock) => {
      canvasCtrl.updateBlock(updatedBlock, blocks, selectedId);
      treeCtrl.render(blocks, selectedId);
      mobileQuickCtrl.render(blocks, selectedId);
      markDirty();
    },
    onDuplicate: (id) => duplicateBlock(id),
    onDelete: (id) => deleteBlock(id),
  });

  const mobileQuickCtrl = createMobileQuickEditor({
    containerEl: studio,
    themePack: opts.themePack,
    initialCanvasTheme: opts.initialCanvasTheme ?? "light",
    feedItems: opts.feedItems,
    getBlocks: () => blocks,
    getPageMeta: () => ({
      title: pageMeta.title || "",
      status: pageMeta.status ?? "published",
    }),
    onPageTitleChange: (title) => {
      pageMeta = { ...pageMeta, title };
      if (pageTitleInput.value !== title) pageTitleInput.value = title;
      markDirty();
    },
    onPageStatusChange: (nextStatus) => {
      pageMeta = { ...pageMeta, status: nextStatus };
      if (statusSelect.value !== nextStatus) statusSelect.value = nextStatus;
      opts.onStatusChange?.(nextStatus);
      markDirty();
    },
    onSelect: (id) => selectBlock(id),
    onUpdateBlock: (updatedBlock) => {
      canvasCtrl.updateBlock(updatedBlock, blocks, selectedId);
      treeCtrl.render(blocks, selectedId);
      inspectorCtrl.render(getSelectedBlock(), blocks);
      markDirty();
    },
    onMoveBlock: (from, to) => moveBlock(from, to),
    onAddBlock: (type) => addBlock(type),
    onDuplicateBlock: (id) => duplicateBlock(id),
    onDeleteBlock: (id) => deleteBlock(id),
  });

  function renderAll(): void {
    treeCtrl.render(blocks, selectedId);
    canvasCtrl.renderAll(blocks, selectedId);
    inspectorCtrl.render(getSelectedBlock(), blocks);
    mobileQuickCtrl.render(blocks, selectedId);
  }

  function selectBlock(id: string | null): void {
    selectedId = id;
    canvasCtrl.setSelected(id);
    treeCtrl.render(blocks, selectedId);
    inspectorCtrl.render(getSelectedBlock(), blocks);
    mobileQuickCtrl.render(blocks, selectedId);
  }

  function addBlock(type: BlockType): AnyBlock {
    const block = createBlock(type);
    const selectedIdx = selectedId ? blocks.findIndex((b) => b.id === selectedId) : -1;
    if (selectedIdx >= 0) {
      blocks.splice(selectedIdx + 1, 0, block);
    } else {
      blocks.push(block);
    }
    selectedId = block.id;
    renderAll();
    treeCtrl.announce(`${BLOCK_REGISTRY[type].label} añadido`);
    markDirty();
    return block;
  }

  function moveBlock(fromIndex: number, toIndex: number): void {
    if (fromIndex < 0 || fromIndex >= blocks.length) return;
    if (toIndex < 0 || toIndex >= blocks.length || fromIndex === toIndex) return;
    const [moved] = blocks.splice(fromIndex, 1);
    blocks.splice(toIndex, 0, moved);
    selectedId = moved.id;
    renderAll();
    treeCtrl.focusOption(moved.id);
    markDirty();
  }

  function duplicateBlock(blockId: string): void {
    const idx = blocks.findIndex((b) => b.id === blockId);
    if (idx < 0) return;
    const orig = blocks[idx];
    const clone: AnyBlock = {
      id: createBlockId(orig.type),
      type: orig.type,
      props: structuredClone(orig.props) as never,
    } as AnyBlock;
    blocks.splice(idx + 1, 0, clone);
    selectedId = clone.id;
    renderAll();
    treeCtrl.announce(`${BLOCK_REGISTRY[orig.type].label} duplicado`);
    markDirty();
  }

  function deleteBlock(blockId: string): void {
    const idx = blocks.findIndex((b) => b.id === blockId);
    if (idx < 0) return;
    const label = BLOCK_REGISTRY[blocks[idx].type].label;
    if (typeof window.confirm === "function" && !window.confirm(`¿Eliminar el bloque "${label}"?`)) {
      return;
    }
    blocks.splice(idx, 1);
    selectedId = blocks[Math.min(idx, blocks.length - 1)]?.id ?? null;
    renderAll();
    treeCtrl.announce(`${label} eliminado`);
    markDirty();
  }

  // Render catalog buttons
  function renderCatalog(query = ""): void {
    catalogGrid.replaceChildren();
    const q = query.trim().toLowerCase();
    let count = 0;
    for (const type of BLOCK_ORDER) {
      const def = BLOCK_REGISTRY[type];
      if (q && !`${def.label} ${def.description} ${type}`.toLowerCase().includes(q)) {
        continue;
      }
      count += 1;
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "ad-catalog__btn";
      btn.dataset.addBlock = type;
      btn.textContent = `+ ${def.label}`;
      btn.title = def.description;
      btn.addEventListener("click", () => addBlock(type));
      catalogGrid.appendChild(btn);
    }
    catalogEmpty.hidden = count > 0;
  }

  catalogFilter.addEventListener("input", () => renderCatalog(catalogFilter.value));
  renderCatalog();

  const unbindKeyboard = bindBlockKeyboard({
    listEl: treeList,
    getBlocks: () => blocks,
    getSelectedId: () => selectedId,
    onSelect: (id) => {
      selectBlock(id);
      treeCtrl.focusOption(id);
    },
    onMove: (from, to) => moveBlock(from, to),
    onFocusInspector: () => inspectorCtrl.focusFirstField(),
    onDuplicate: (id) => duplicateBlock(id),
    onDelete: (id) => deleteBlock(id),
    onAnnounce: (msg) => treeCtrl.announce(msg),
  });

  const unbindDrag = bindPointerDrag({
    listEl: treeList,
    onMove: (from, to) => {
      const moved = blocks[from];
      moveBlock(from, to);
      if (moved) {
        treeCtrl.announce(
          `${BLOCK_REGISTRY[moved.type].label} movido a la posición ${to + 1} de ${blocks.length}`
        );
      }
    },
  });

  renderAll();
  emitChange();

  return {
    async save() {
      const layout = dirty ? compileCurrentLayout() : pageMeta;
      await opts.store.save(layout);
      dirty = false;
      emitChange();
    },
    exportJSON() {
      return JSON.stringify(dirty ? compileCurrentLayout() : pageMeta, null, 2);
    },
    exportMarkdown() {
      return serializeBlocksToMarkdown(blocks);
    },
    setViewport(viewport: StudioViewport) {
      canvasCtrl.setViewport(viewport);
    },
    setCanvasTheme(theme: StudioCanvasTheme) {
      canvasCtrl.setTheme(theme);
      mobileQuickCtrl.setTheme(theme);
    },
    openMobilePreview() {
      mobileQuickCtrl.openPreviewDialog();
    },
    addBlock,
    getBlocks: () => blocks,
    destroy() {
      unbindKeyboard();
      unbindDrag();
      mobileQuickCtrl.destroy();
    },
  };
}
