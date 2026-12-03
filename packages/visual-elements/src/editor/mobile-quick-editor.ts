import {
  BLOCK_ORDER,
  BLOCK_REGISTRY,
  type AnyBlock,
  type BlockType,
  type FeedSampleItem,
} from "../blocks/index";
import {
  createCanvasController,
  type StudioCanvasTheme,
} from "./canvas-controller";
import { createInspectorController } from "./inspector-controller";

export const MOBILE_QUICK_EDITOR_NOTICE =
  "Modo móvil: edita textos, bloques y publica al instante. Para diseño visual en vivo, abre tu panel en escritorio.";

/**
 * Pure helper that produces a concise 1-line summary for a block card
 * in the mobile Quick Content Editor (<768px).
 */
export function summarizeBlock(block: AnyBlock): string {
  switch (block.type) {
    case "hero":
      return block.props.title.trim() || block.props.lede?.trim() || "Portada sin título";
    case "prose": {
      const firstLine = block.props.markdown
        .split(/\r?\n/)
        .map((line) => line.replace(/^#+\s*/, "").trim())
        .find((line) => line.length > 0);
      return firstLine ? firstLine.slice(0, 90) : "Texto vacío";
    }
    case "cards": {
      const count = block.props.items.length;
      const first = block.props.items[0]?.title?.trim();
      return first ? `${count} tarjetas · ${first}` : `${count} tarjetas`;
    }
    case "feed":
      return `Últimas ${block.props.limit} · ${block.props.order === "top" ? "Destacados" : "Recientes"}`;
    case "profile":
      return block.props.name.trim() || "Perfil sin nombre";
    case "cta":
      return block.props.title.trim() || block.props.primary.label || "Llamada a la acción";
    case "divider": {
      const styles: Record<string, string> = {
        rule: "Línea",
        space: "Espacio",
        ornament: "Adorno",
      };
      return `${styles[block.props.style] ?? block.props.style} · ${block.props.size.toUpperCase()}`;
    }
  }
}

export interface MobileQuickEditorOptions {
  containerEl: HTMLElement;
  themePack: string;
  initialCanvasTheme: StudioCanvasTheme;
  feedItems?: readonly FeedSampleItem[];
  getBlocks: () => readonly AnyBlock[];
  getPageMeta: () => { title: string; status: string };
  onPageTitleChange: (title: string) => void;
  onPageStatusChange: (status: "published" | "draft" | "private") => void;
  onSelect: (blockId: string | null) => void;
  onUpdateBlock: (block: AnyBlock) => void;
  onMoveBlock: (fromIndex: number, toIndex: number) => void;
  onAddBlock: (type: BlockType) => AnyBlock | void;
  onDuplicateBlock: (blockId: string) => void;
  onDeleteBlock: (blockId: string) => void;
}

export interface MobileQuickEditorController {
  render(blocks: readonly AnyBlock[], selectedId: string | null): void;
  syncPageMeta(title: string, status: string): void;
  openEditDialog(blockId: string): void;
  openPreviewDialog(): void;
  openCatalogDialog(): void;
  setTheme(theme: StudioCanvasTheme): void;
  destroy(): void;
}

function showDialogModal(dialog: HTMLDialogElement): void {
  if (typeof dialog.showModal === "function") {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute("open", "");
  }
}

function closeDialogModal(dialog: HTMLDialogElement): void {
  if (typeof dialog.close === "function") {
    if (dialog.open) dialog.close();
  } else {
    dialog.removeAttribute("open");
  }
}

export function createMobileQuickEditor(
  opts: MobileQuickEditorOptions
): MobileQuickEditorController {
  const doc = opts.containerEl.ownerDocument;
  let previewTheme: StudioCanvasTheme = opts.initialCanvasTheme;
  let editingBlockId: string | null = null;

  const root = doc.createElement("section");
  root.className = "ad-mobile-quick";
  root.setAttribute("aria-label", "Editor rápido de contenido móvil");
  root.dataset.mobileQuickEditor = "true";

  // 1. Honest discrete notice banner
  const notice = doc.createElement("p");
  notice.className = "ad-mobile-notice";
  notice.setAttribute("role", "note");
  notice.dataset.mobileQuickNotice = "true";
  notice.textContent = MOBILE_QUICK_EDITOR_NOTICE;
  root.appendChild(notice);

  // 2. Quick Page Meta card (title + status)
  const metaCard = doc.createElement("div");
  metaCard.className = "ad-mobile-meta-card";
  const metaTitleLabel = doc.createElement("label");
  metaTitleLabel.className = "ad-insp-field";
  const metaTitleSpan = doc.createElement("span");
  metaTitleSpan.className = "ad-insp-field__label";
  metaTitleSpan.textContent = "Título de la página";
  const metaTitleInput = doc.createElement("input");
  metaTitleInput.type = "text";
  metaTitleInput.className = "ad-insp-input";
  metaTitleInput.value = opts.getPageMeta().title;
  metaTitleInput.dataset.mobilePageTitle = "true";
  metaTitleInput.addEventListener("input", () => {
    opts.onPageTitleChange(metaTitleInput.value);
  });
  metaTitleLabel.appendChild(metaTitleSpan);
  metaTitleLabel.appendChild(metaTitleInput);

  const metaStatusLabel = doc.createElement("label");
  metaStatusLabel.className = "ad-insp-field";
  const metaStatusSpan = doc.createElement("span");
  metaStatusSpan.className = "ad-insp-field__label";
  metaStatusSpan.textContent = "Estado";
  const metaStatusSelect = doc.createElement("select");
  metaStatusSelect.className = "ad-insp-input";
  metaStatusSelect.dataset.mobilePageStatus = "true";
  for (const [val, label] of [
    ["published", "Publicada"],
    ["draft", "Borrador"],
    ["private", "Privada"],
  ] as const) {
    const opt = doc.createElement("option");
    opt.value = val;
    opt.textContent = label;
    if (opts.getPageMeta().status === val) opt.selected = true;
    metaStatusSelect.appendChild(opt);
  }
  metaStatusSelect.addEventListener("change", () => {
    const next = metaStatusSelect.value as "published" | "draft" | "private";
    opts.onPageStatusChange(next);
  });
  metaStatusLabel.appendChild(metaStatusSpan);
  metaStatusLabel.appendChild(metaStatusSelect);

  metaCard.appendChild(metaTitleLabel);
  metaCard.appendChild(metaStatusLabel);
  root.appendChild(metaCard);

  // 3. Vertical list of touchable block cards
  const cardsEmpty = doc.createElement("p");
  cardsEmpty.className = "ad-tree-empty";
  cardsEmpty.textContent = "Una página en blanco. Pulsa «+ Añadir bloque» para empezar.";
  cardsEmpty.hidden = true;
  root.appendChild(cardsEmpty);

  const cardsList = doc.createElement("ul");
  cardsList.className = "ad-mobile-cards";
  cardsList.setAttribute("role", "list");
  cardsList.dataset.mobileBlockList = "true";
  root.appendChild(cardsList);

  // 4. "+ Añadir bloque" button
  const addBlockBtn = doc.createElement("button");
  addBlockBtn.type = "button";
  addBlockBtn.className = "ad-btn ad-btn--primary ad-mobile-add-btn";
  addBlockBtn.dataset.mobileAddBlockBtn = "true";
  addBlockBtn.textContent = "+ Añadir bloque";
  addBlockBtn.addEventListener("click", () => openCatalogDialog());
  root.appendChild(addBlockBtn);

  // 5. Fullscreen Edit <dialog> (100dvh, fixed header, smooth internal scroll, no bottom bar)
  const editDialog = doc.createElement("dialog");
  editDialog.className = "ad-mobile-dialog ad-mobile-dialog--edit";
  editDialog.dataset.mobileEditDialog = "true";
  editDialog.setAttribute("aria-label", "Editar bloque");

  const editHead = doc.createElement("header");
  editHead.className = "ad-mobile-dialog__head";
  const editTitle = doc.createElement("h2");
  editTitle.className = "ad-mobile-dialog__title";
  editTitle.dataset.mobileEditTitle = "true";
  editTitle.textContent = "Editar bloque";
  const editDoneBtn = doc.createElement("button");
  editDoneBtn.type = "button";
  editDoneBtn.className = "ad-btn ad-btn--primary";
  editDoneBtn.dataset.mobileEditDone = "true";
  editDoneBtn.textContent = "Listo";
  editDoneBtn.addEventListener("click", () => {
    editingBlockId = null;
    closeDialogModal(editDialog);
  });
  editHead.appendChild(editTitle);
  editHead.appendChild(editDoneBtn);

  const editBody = doc.createElement("div");
  editBody.className = "ad-mobile-dialog__body";
  editDialog.appendChild(editHead);
  editDialog.appendChild(editBody);
  const dialogHost = doc.body ?? opts.containerEl;
  dialogHost.appendChild(editDialog);

  const mobileInspector = createInspectorController({
    containerEl: editBody,
    onUpdate: (updated) => {
      opts.onUpdateBlock(updated);
      render(opts.getBlocks(), updated.id);
    },
    onDuplicate: (id) => {
      opts.onDuplicateBlock(id);
      closeDialogModal(editDialog);
    },
    onDelete: (id) => {
      opts.onDeleteBlock(id);
      editingBlockId = null;
      closeDialogModal(editDialog);
    },
  });

  // 6. Compact Catalog <dialog> (7 V1 semantic blocks)
  const catalogDialog = doc.createElement("dialog");
  catalogDialog.className = "ad-mobile-dialog ad-mobile-dialog--catalog";
  catalogDialog.dataset.mobileCatalogDialog = "true";
  catalogDialog.setAttribute("aria-label", "Añadir bloque");

  const catalogHead = doc.createElement("header");
  catalogHead.className = "ad-mobile-dialog__head";
  const catalogTitle = doc.createElement("h2");
  catalogTitle.className = "ad-mobile-dialog__title";
  catalogTitle.textContent = "Añadir bloque";
  const catalogCloseBtn = doc.createElement("button");
  catalogCloseBtn.type = "button";
  catalogCloseBtn.className = "ad-btn ad-btn--ghost";
  catalogCloseBtn.textContent = "Cerrar";
  catalogCloseBtn.addEventListener("click", () => closeDialogModal(catalogDialog));
  catalogHead.appendChild(catalogTitle);
  catalogHead.appendChild(catalogCloseBtn);

  const catalogBody = doc.createElement("div");
  catalogBody.className = "ad-mobile-dialog__body ad-mobile-catalog-list";
  for (const type of BLOCK_ORDER) {
    const def = BLOCK_REGISTRY[type];
    const itemBtn = doc.createElement("button");
    itemBtn.type = "button";
    itemBtn.className = "ad-mobile-catalog-item";
    itemBtn.dataset.mobileAddType = type;

    const itemTitle = doc.createElement("span");
    itemTitle.className = "ad-mobile-catalog-item__title";
    itemTitle.textContent = def.label;

    const itemDesc = doc.createElement("span");
    itemDesc.className = "ad-mobile-catalog-item__desc";
    itemDesc.textContent = def.description;

    itemBtn.appendChild(itemTitle);
    itemBtn.appendChild(itemDesc);
    itemBtn.addEventListener("click", () => {
      const created = opts.onAddBlock(type);
      closeDialogModal(catalogDialog);
      if (created && created.id) {
        openEditDialog(created.id);
      }
    });
    catalogBody.appendChild(itemBtn);
  }
  catalogDialog.appendChild(catalogHead);
  catalogDialog.appendChild(catalogBody);
  catalogDialog.addEventListener("click", (event) => {
    if (event.target === catalogDialog) closeDialogModal(catalogDialog);
  });
  dialogHost.appendChild(catalogDialog);

  // 7. Live Preview <dialog> (ecosystemTheme + Móvil/Tablet/Laptop device frames + Light/Dark toggle)
  // Mounted on document.body (outside .ad-mobile-quick) so it is NEVER trapped inside
  // display:none on desktop >=768px or orientation changes (VA6).
  type PreviewDeviceFrame = "mobile" | "tablet" | "laptop";
  let previewDevice: PreviewDeviceFrame = "mobile";
  let lastPreviewTrigger: HTMLElement | null = null;
  const previewDialog = doc.createElement("dialog");
  previewDialog.className = "ad-mobile-dialog ad-mobile-dialog--preview";
  previewDialog.dataset.mobilePreviewDialog = "true";
  previewDialog.setAttribute("aria-label", "Vista previa en vivo");

  const previewHead = doc.createElement("header");
  previewHead.className = "ad-mobile-dialog__head ad-preview-dialog__head";
  const previewTitle = doc.createElement("h2");
  previewTitle.className = "ad-mobile-dialog__title";
  previewTitle.textContent = "Vista previa";

  const deviceGroup = doc.createElement("div");
  deviceGroup.className = "ad-segmented ad-preview-device-group";
  deviceGroup.setAttribute("role", "radiogroup");
  deviceGroup.setAttribute("aria-label", "Dispositivo de vista previa");
  deviceGroup.dataset.previewDeviceGroup = "true";

  const deviceDefs: ReadonlyArray<{ id: PreviewDeviceFrame; label: string }> = [
    { id: "mobile", label: "Móvil" },
    { id: "tablet", label: "Tablet" },
    { id: "laptop", label: "Laptop" },
  ];
  const deviceButtons: HTMLButtonElement[] = [];

  const previewActions = doc.createElement("div");
  previewActions.className = "ad-mobile-dialog__actions";

  const previewThemeBtn = doc.createElement("button");
  previewThemeBtn.type = "button";
  previewThemeBtn.className = "ad-btn ad-btn--ghost";
  previewThemeBtn.dataset.mobilePreviewTheme = "true";
  const syncPreviewThemeBtn = () => {
    previewThemeBtn.setAttribute("aria-pressed", previewTheme === "dark" ? "true" : "false");
    previewThemeBtn.textContent = previewTheme === "dark" ? "Oscuro" : "Claro";
  };
  syncPreviewThemeBtn();

  const previewCloseBtn = doc.createElement("button");
  previewCloseBtn.type = "button";
  previewCloseBtn.className = "ad-btn ad-btn--primary";
  previewCloseBtn.dataset.mobilePreviewClose = "true";
  previewCloseBtn.textContent = "Volver a editar";
  previewCloseBtn.addEventListener("click", () => closeDialogModal(previewDialog));

  previewActions.appendChild(previewThemeBtn);
  previewActions.appendChild(previewCloseBtn);
  previewHead.appendChild(previewTitle);
  previewHead.appendChild(deviceGroup);
  previewHead.appendChild(previewActions);

  const previewBody = doc.createElement("div");
  previewBody.className = "ad-mobile-dialog__body ad-mobile-preview-body";

  const previewStage = doc.createElement("div");
  previewStage.className = "ad-preview-stage";

  const previewFrame = doc.createElement("div");
  previewFrame.className = "ad-preview-device-frame";
  previewFrame.dataset.deviceFrame = previewDevice;

  const previewScreen = doc.createElement("div");
  previewScreen.className = "ad-preview-device-screen";

  const previewCanvasEl = doc.createElement("div");
  previewCanvasEl.className = "ad-canvas ad-canvas--mobile-preview";
  previewCanvasEl.dataset.themePack = opts.themePack;
  previewCanvasEl.dataset.theme = previewTheme;
  previewCanvasEl.dataset.viewport = "mobile";

  const previewPageEl = doc.createElement("div");
  previewPageEl.className = "ad-canvas__page";
  previewCanvasEl.appendChild(previewPageEl);
  previewScreen.appendChild(previewCanvasEl);
  previewFrame.appendChild(previewScreen);
  previewStage.appendChild(previewFrame);

  function setPreviewDevice(next: PreviewDeviceFrame): void {
    previewDevice = next;
    previewFrame.dataset.deviceFrame = next;
    previewCanvasEl.dataset.viewport = next === "laptop" ? "desktop" : next;
    for (const btn of deviceButtons) {
      btn.setAttribute("aria-checked", btn.dataset.previewDevice === next ? "true" : "false");
    }
  }

  for (const def of deviceDefs) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.setAttribute("role", "radio");
    btn.className = "ad-segmented__btn";
    btn.dataset.previewDevice = def.id;
    btn.setAttribute("aria-checked", def.id === previewDevice ? "true" : "false");
    btn.textContent = def.label;
    btn.addEventListener("click", () => setPreviewDevice(def.id));
    deviceButtons.push(btn);
    deviceGroup.appendChild(btn);
  }

  previewDialog.appendChild(previewHead);
  previewDialog.appendChild(previewBody);
  dialogHost.appendChild(previewDialog);

  previewDialog.addEventListener("click", (event) => {
    if (event.target === previewDialog) closeDialogModal(previewDialog);
  });

  previewDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeDialogModal(previewDialog);
  });

  previewDialog.addEventListener("close", () => {
    previewCanvasEl.removeAttribute("data-ad-canvas");
    previewBody.replaceChildren();
    lastPreviewTrigger?.focus();
    lastPreviewTrigger = null;
  });

  const previewCanvasCtrl = createCanvasController({
    canvasEl: previewCanvasEl,
    pageEl: previewPageEl,
    feedItems: opts.feedItems,
    onSelect: () => {
      // Read-only live preview inside preview dialog
    },
  });

  previewThemeBtn.addEventListener("click", () => {
    previewTheme = previewTheme === "dark" ? "light" : "dark";
    previewCanvasCtrl.setTheme(previewTheme);
    syncPreviewThemeBtn();
  });

  opts.containerEl.appendChild(root);

  function openEditDialog(blockId: string): void {
    const blocks = opts.getBlocks();
    const block = blocks.find((b) => b.id === blockId);
    if (!block) return;
    editingBlockId = blockId;
    opts.onSelect(blockId);
    editTitle.textContent = `Editar ${BLOCK_REGISTRY[block.type].label}`;
    mobileInspector.render(block, blocks);
    showDialogModal(editDialog);
  }

  function openPreviewDialog(): void {
    lastPreviewTrigger = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
    const viewportW = doc.defaultView?.innerWidth ?? 390;
    const defaultDevice: PreviewDeviceFrame =
      viewportW < 768 ? "mobile" : viewportW < 1024 ? "tablet" : "laptop";
    setPreviewDevice(defaultDevice);
    previewCanvasEl.setAttribute("data-ad-canvas", "");
    if (!previewStage.isConnected) {
      previewBody.replaceChildren(previewStage);
    }
    previewCanvasCtrl.setTheme(previewTheme);
    previewCanvasCtrl.renderAll(opts.getBlocks(), null);
    showDialogModal(previewDialog);
    previewCloseBtn.focus();
  }

  function openCatalogDialog(): void {
    showDialogModal(catalogDialog);
  }

  function render(blocks: readonly AnyBlock[], selectedId: string | null): void {
    cardsList.replaceChildren();
    cardsEmpty.hidden = blocks.length > 0;

    blocks.forEach((block, index) => {
      const def = BLOCK_REGISTRY[block.type];
      const li = doc.createElement("li");
      li.className = "ad-mobile-card";
      li.dataset.blockId = block.id;
      li.dataset.blockType = block.type;
      if (block.id === selectedId) {
        li.dataset.selected = "true";
      }

      const mainBtn = doc.createElement("button");
      mainBtn.type = "button";
      mainBtn.className = "ad-mobile-card__body";
      mainBtn.dataset.mobileCardTap = block.id;

      const typeBadge = doc.createElement("span");
      typeBadge.className = "ad-mobile-card__type";
      typeBadge.textContent = def.label;

      const summary = doc.createElement("span");
      summary.className = "ad-mobile-card__summary";
      summary.textContent = summarizeBlock(block);

      mainBtn.appendChild(typeBadge);
      mainBtn.appendChild(summary);
      mainBtn.addEventListener("click", () => openEditDialog(block.id));

      const actions = doc.createElement("div");
      actions.className = "ad-mobile-card__actions";

      const upBtn = doc.createElement("button");
      upBtn.type = "button";
      upBtn.className = "ad-btn ad-btn--ghost ad-mobile-card__btn";
      upBtn.dataset.mobileMoveUp = block.id;
      upBtn.setAttribute("aria-label", `Subir ${def.label}`);
      upBtn.textContent = "↑ Subir";
      upBtn.disabled = index === 0;
      upBtn.addEventListener("click", () => opts.onMoveBlock(index, index - 1));

      const downBtn = doc.createElement("button");
      downBtn.type = "button";
      downBtn.className = "ad-btn ad-btn--ghost ad-mobile-card__btn";
      downBtn.dataset.mobileMoveDown = block.id;
      downBtn.setAttribute("aria-label", `Bajar ${def.label}`);
      downBtn.textContent = "↓ Bajar";
      downBtn.disabled = index === blocks.length - 1;
      downBtn.addEventListener("click", () => opts.onMoveBlock(index, index + 1));

      const editBtn = doc.createElement("button");
      editBtn.type = "button";
      editBtn.className = "ad-btn ad-btn--ghost ad-mobile-card__btn";
      editBtn.dataset.mobileEditBtn = block.id;
      editBtn.textContent = "Editar";
      editBtn.addEventListener("click", () => openEditDialog(block.id));

      const delBtn = doc.createElement("button");
      delBtn.type = "button";
      delBtn.className = "ad-btn ad-btn--ghost ad-mobile-card__btn ad-mobile-card__btn--danger";
      delBtn.dataset.mobileDeleteBtn = block.id;
      delBtn.textContent = "Eliminar";
      delBtn.addEventListener("click", () => opts.onDeleteBlock(block.id));

      actions.appendChild(upBtn);
      actions.appendChild(downBtn);
      actions.appendChild(editBtn);
      actions.appendChild(delBtn);

      li.appendChild(mainBtn);
      li.appendChild(actions);
      cardsList.appendChild(li);
    });

    if (previewDialog.open) {
      previewCanvasCtrl.renderAll(blocks, null);
    }
    if (editDialog.open && editingBlockId) {
      const stillExists = blocks.some((b) => b.id === editingBlockId);
      if (!stillExists) {
        editingBlockId = null;
        closeDialogModal(editDialog);
      }
    }
  }

  function syncPageMeta(title: string, status: string): void {
    if (metaTitleInput.value !== title) metaTitleInput.value = title;
    if (metaStatusSelect.value !== status) metaStatusSelect.value = status;
  }

  function setTheme(theme: StudioCanvasTheme): void {
    previewTheme = theme;
    previewCanvasCtrl.setTheme(theme);
    syncPreviewThemeBtn();
  }

  return {
    render,
    syncPageMeta,
    openEditDialog,
    openPreviewDialog,
    openCatalogDialog,
    setTheme,
    destroy() {
      closeDialogModal(editDialog);
      closeDialogModal(catalogDialog);
      closeDialogModal(previewDialog);
      editDialog.remove();
      catalogDialog.remove();
      previewDialog.remove();
      root.remove();
    },
  };
}
