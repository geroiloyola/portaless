export type EditorState =
  | "loading"
  | "clean"
  | "dirty"
  | "saving"
  | "offline"
  | "conflict"
  | "empty"
  | "error";

export interface EditorSavedDetail {
  slug: string;
  mode: string;
  shaOrEtag?: string | null;
  provenance?: unknown;
}

export type EditorStateListener = (state: EditorState, dirty: boolean) => void;

/**
 * Deterministic fast hash (dual FNV-1a 32-bit -> 16 hex chars) for dirty tracking.
 * Zero external dependencies; works identically in browser and Node.
 */
export function stableHash(input: string): string {
  const str = String(input ?? "");
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

const activeMachines = new Set<EditorStateMachine>();
let beforeUnloadAttached = false;

function handleGlobalBeforeUnload(event: BeforeUnloadEvent): string | undefined {
  for (const machine of activeMachines) {
    if (machine.isDirty()) {
      event.preventDefault();
      event.returnValue = "";
      return "";
    }
  }
  return undefined;
}

function attachGlobalBeforeUnload(win?: Window | null): void {
  if (beforeUnloadAttached) return;
  const target = win ?? (typeof window !== "undefined" ? window : null);
  if (!target || typeof target.addEventListener !== "function") return;
  target.addEventListener("beforeunload", handleGlobalBeforeUnload);
  beforeUnloadAttached = true;
}

function detachGlobalBeforeUnloadIfEmpty(win?: Window | null): void {
  if (!beforeUnloadAttached || activeMachines.size > 0) return;
  const target = win ?? (typeof window !== "undefined" ? window : null);
  if (target && typeof target.removeEventListener === "function") {
    target.removeEventListener("beforeunload", handleGlobalBeforeUnload);
  }
  beforeUnloadAttached = false;
}

export interface EditorStateMachineOptions {
  initialState?: EditorState;
  body?: HTMLElement | null;
  win?: Window | null;
}

export class EditorStateMachine {
  private state: EditorState;
  private lastSavedHash: string | null = null;
  private currentHash: string | null = null;
  private errorMessage: string | null = null;
  private listeners = new Set<EditorStateListener>();
  private readonly bodyEl: HTMLElement | null;
  private readonly winObj: Window | null;
  private destroyed = false;

  constructor(options: EditorStateMachineOptions = {}) {
    this.state = options.initialState ?? "loading";
    this.bodyEl =
      options.body !== undefined
        ? options.body
        : typeof document !== "undefined"
          ? document.body
          : null;
    this.winObj =
      options.win !== undefined
        ? options.win
        : typeof window !== "undefined"
          ? window
          : null;

    activeMachines.add(this);
    attachGlobalBeforeUnload(this.winObj);
    this.syncBodyDataset();
  }

  getState(): EditorState {
    return this.state;
  }

  getErrorMessage(): string | null {
    return this.errorMessage;
  }

  isDirty(): boolean {
    if (this.lastSavedHash === null || this.currentHash === null) return false;
    return this.currentHash !== this.lastSavedHash;
  }

  private syncBodyDataset(): void {
    if (this.bodyEl?.dataset) {
      this.bodyEl.dataset.editorState = this.state;
    }
  }

  private emit(): void {
    this.syncBodyDataset();
    const dirty = this.isDirty();
    for (const fn of this.listeners) {
      fn(this.state, dirty);
    }
  }

  subscribe(listener: EditorStateListener): () => void {
    this.listeners.add(listener);
    listener(this.state, this.isDirty());
    return () => {
      this.listeners.delete(listener);
    };
  }

  setBaseline(serialized: string, state: "clean" | "empty" = "clean"): void {
    const hash = stableHash(serialized);
    this.lastSavedHash = hash;
    this.currentHash = hash;
    this.errorMessage = null;
    this.state = state;
    this.emit();
  }

  updateContent(serialized: string): void {
    const hash = stableHash(serialized);
    this.currentHash = hash;
    if (this.lastSavedHash === null) {
      this.lastSavedHash = hash;
      if (this.state === "loading") {
        this.state = "clean";
      }
      this.emit();
      return;
    }
    const dirty = hash !== this.lastSavedHash;
    if (!dirty) {
      if (this.state === "dirty" || this.state === "error" || this.state === "conflict") {
        this.state = "clean";
        this.errorMessage = null;
      }
    } else if (this.state !== "saving") {
      this.state = "dirty";
      this.errorMessage = null;
    }
    this.emit();
  }

  startSaving(): void {
    this.errorMessage = null;
    this.state = "saving";
    this.emit();
  }

  markSaved(serialized: string, detail?: EditorSavedDetail): void {
    const hash = stableHash(serialized);
    this.lastSavedHash = hash;
    this.currentHash = hash;
    this.errorMessage = null;
    this.state = "clean";
    this.emit();

    if (detail && this.winObj && typeof this.winObj.dispatchEvent === "function") {
      const EventCtor =
        typeof CustomEvent === "function"
          ? CustomEvent
          : (this.winObj as unknown as { CustomEvent?: typeof CustomEvent }).CustomEvent;
      if (EventCtor) {
        this.winObj.dispatchEvent(new EventCtor("portaless:editor-saved", { detail }));
      }
    }
  }

  markOffline(): void {
    this.state = "offline";
    this.emit();
  }

  markConflict(): void {
    this.state = "conflict";
    this.emit();
  }

  markEmpty(): void {
    this.errorMessage = null;
    this.state = "empty";
    this.emit();
  }

  markError(message: string): void {
    this.errorMessage = message;
    this.state = "error";
    this.emit();
  }

  setState(next: EditorState, errorMessage?: string): void {
    this.state = next;
    this.errorMessage = next === "error" ? (errorMessage ?? this.errorMessage) : null;
    this.emit();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.listeners.clear();
    activeMachines.delete(this);
    detachGlobalBeforeUnloadIfEmpty(this.winObj);
  }
}

export function getActiveEditorMachineCount(): number {
  return activeMachines.size;
}
