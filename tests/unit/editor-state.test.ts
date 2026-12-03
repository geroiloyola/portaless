import { describe, expect, it, vi } from "vitest";
import {
  EditorStateMachine,
  getActiveEditorMachineCount,
  stableHash,
} from "../../src/lib/admin/editor-state";

function createMockWindow() {
  const listeners = new Map<string, Set<EventListener>>();
  const dispatched: CustomEvent[] = [];
  return {
    addEventListener(type: string, fn: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt: Event) {
      dispatched.push(evt as CustomEvent);
      for (const fn of listeners.get(evt.type) ?? []) {
        fn(evt);
      }
      return true;
    },
    getListenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
    dispatched,
  };
}

describe("EditorStateMachine", () => {
  it("tracks dirty via stable hash and returns to clean when undone back to baseline", () => {
    const mockBody = { dataset: {} as DOMStringMap } as HTMLElement;
    const mockWin = createMockWindow();
    const machine = new EditorStateMachine({
      initialState: "loading",
      body: mockBody,
      win: mockWin as unknown as Window,
    });

    expect(machine.getState()).toBe("loading");
    expect(mockBody.dataset.editorState).toBe("loading");

    machine.setBaseline("contenido inicial", "clean");
    expect(machine.getState()).toBe("clean");
    expect(machine.isDirty()).toBe(false);

    machine.updateContent("contenido editado");
    expect(machine.getState()).toBe("dirty");
    expect(machine.isDirty()).toBe(true);
    expect(mockBody.dataset.editorState).toBe("dirty");

    // Undo back to original -> clean
    machine.updateContent("contenido inicial");
    expect(machine.getState()).toBe("clean");
    expect(machine.isDirty()).toBe(false);
    expect(mockBody.dataset.editorState).toBe("clean");

    machine.destroy();
  });

  it("registers a single module-level beforeunload listener active only when dirty", () => {
    const mockWin = createMockWindow();
    const m1 = new EditorStateMachine({ body: null, win: mockWin as unknown as Window });
    const m2 = new EditorStateMachine({ body: null, win: mockWin as unknown as Window });

    expect(getActiveEditorMachineCount()).toBe(2);
    expect(mockWin.getListenerCount("beforeunload")).toBe(1);

    m1.setBaseline("a", "clean");
    m2.setBaseline("b", "clean");

    const cleanEvt = { type: "beforeunload", preventDefault: vi.fn(), returnValue: undefined as unknown };
    mockWin.dispatchEvent(cleanEvt as unknown as Event);
    expect(cleanEvt.preventDefault).not.toHaveBeenCalled();

    m2.updateContent("b-modificado");
    const dirtyEvt = { type: "beforeunload", preventDefault: vi.fn(), returnValue: undefined as unknown };
    mockWin.dispatchEvent(dirtyEvt as unknown as Event);
    expect(dirtyEvt.preventDefault).toHaveBeenCalledTimes(1);
    expect(dirtyEvt.returnValue).toBe("");

    m1.destroy();
    expect(mockWin.getListenerCount("beforeunload")).toBe(1);
    m2.destroy();
    expect(getActiveEditorMachineCount()).toBe(0);
    expect(mockWin.getListenerCount("beforeunload")).toBe(0);
  });

  it("handles saving, offline, conflict, error, empty, and dispatches portaless:editor-saved", () => {
    const mockBody = { dataset: {} as DOMStringMap } as HTMLElement;
    const mockWin = createMockWindow();
    const states: string[] = [];
    const machine = new EditorStateMachine({
      body: mockBody,
      win: mockWin as unknown as Window,
    });
    const unsub = machine.subscribe((s) => states.push(s));

    machine.markEmpty();
    expect(machine.getState()).toBe("empty");

    machine.startSaving();
    expect(machine.getState()).toBe("saving");

    machine.markOffline();
    expect(machine.getState()).toBe("offline");

    machine.markConflict();
    expect(machine.getState()).toBe("conflict");

    machine.markError("fallo 500");
    expect(machine.getState()).toBe("error");
    expect(machine.getErrorMessage()).toBe("fallo 500");

    machine.markSaved("final", {
      slug: "mi-nota",
      mode: "github",
      shaOrEtag: "sha-123",
      provenance: { type: "revisada", dids: [], display: true },
    });
    expect(machine.getState()).toBe("clean");
    expect(machine.isDirty()).toBe(false);
    expect(mockWin.dispatched.some((e) => e.type === "portaless:editor-saved")).toBe(true);
    const savedEvent = mockWin.dispatched.find((e) => e.type === "portaless:editor-saved")!;
    expect(savedEvent.detail.slug).toBe("mi-nota");
    expect(savedEvent.detail.shaOrEtag).toBe("sha-123");

    unsub();
    machine.destroy();
    expect(stableHash("abc")).toBe(stableHash("abc"));
    expect(stableHash("abc")).not.toBe(stableHash("abd"));
    expect(states).toContain("saving");
  });
});
