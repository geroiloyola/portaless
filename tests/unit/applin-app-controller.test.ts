/**
 * v2.4.1 — Unwrap del SandboxExecutionResult en applin-app-controller.
 *
 * POST /admin/api/plugins/run devuelve el resultado crudo del sandbox:
 * `{ success, output, error, deniedCapabilityAttempts, durationMs, provider }`.
 * `unwrapRunResult()` es la función pura que decide qué renderiza la consola:
 *
 *   - { success: true, output: { ui } }        → kind "ui" (superficie anidada)
 *   - { success: true, output: <UiSurface> }   → kind "ui" (output ES la superficie)
 *   - { success: true, ui: <UiSurface> }       → kind "ui" (fallback retrocompat)
 *   - { success: false, error: "..." }          → kind "error" (fail-closed:
 *     gana sobre cualquier `ui` que viniera en el mismo sobre)
 *   - output plano / sin superficie            → kind "json" (tarjeta <details>)
 *
 * La decisión final de renderizar una superficie además exige que pase
 * validateUiSurface (lo aplica el controlador, no este unwrap).
 */
import { describe, expect, it } from "vitest";
import { unwrapRunResult } from "../../src/lib/admin/applin-app-controller";

const UI_SURFACE = {
  schema: "portaless-ui/v1",
  surface: "admin",
  blocks: [{ type: "heading", level: 2, text: "Hola" }],
};

describe("unwrapRunResult — SandboxExecutionResult de /admin/api/plugins/run", () => {
  it("{ success: true, output: { ui } } → kind ui con la superficie anidada", () => {
    const result = unwrapRunResult({
      success: true,
      output: { ui: UI_SURFACE, extra: "dato" },
      deniedCapabilityAttempts: [],
      durationMs: 3,
      provider: "isolated-vm",
    });
    expect(result.kind).toBe("ui");
    expect((result as { surface: unknown }).surface).toEqual(UI_SURFACE);
  });

  it("{ success: true, output: <UiSurface> } → kind ui (el output ES la superficie)", () => {
    const result = unwrapRunResult({
      success: true,
      output: UI_SURFACE,
      deniedCapabilityAttempts: [],
      durationMs: 3,
      provider: "isolated-vm",
    });
    expect(result.kind).toBe("ui");
    expect((result as { surface: unknown }).surface).toEqual(UI_SURFACE);
  });

  it("{ success: true, ui: <UiSurface> } → kind ui (fallback retrocompat de primer nivel)", () => {
    const result = unwrapRunResult({
      success: true,
      ui: UI_SURFACE,
      deniedCapabilityAttempts: [],
      durationMs: 3,
      provider: "isolated-vm",
    });
    expect(result.kind).toBe("ui");
    expect((result as { surface: unknown }).surface).toEqual(UI_SURFACE);
  });

  it("{ success: false, error: \"...\" } → kind error con el mensaje (fail-closed)", () => {
    const result = unwrapRunResult({
      success: false,
      error: "capability_denied: content:read",
      deniedCapabilityAttempts: ["content:read"],
      durationMs: 1,
      provider: "isolated-vm",
    });
    expect(result).toEqual({ kind: "error", message: "capability_denied: content:read" });
  });

  it("success === false gana sobre un `ui` presente en el mismo sobre (fail-closed)", () => {
    const result = unwrapRunResult({
      success: false,
      error: "boom",
      ui: UI_SURFACE,
      output: { ui: UI_SURFACE },
    });
    expect(result.kind).toBe("error");
    expect((result as { message: string }).message).toBe("boom");
  });

  it("success === false sin error legible → mensaje de error desconocido", () => {
    const result = unwrapRunResult({ success: false });
    expect(result).toEqual({ kind: "error", message: "unknown_sandbox_error" });
  });

  it("output plano (número/string) → kind json con el sobre completo", () => {
    const data = { success: true, output: 42, deniedCapabilityAttempts: [], durationMs: 1, provider: "x" };
    const result = unwrapRunResult(data);
    expect(result.kind).toBe("json");
    expect((result as { data: unknown }).data).toEqual(data);
  });

  it("output objeto sin ui ni schema ui → kind json", () => {
    const data = { success: true, output: { version: "1.0.0" } };
    const result = unwrapRunResult(data);
    expect(result.kind).toBe("json");
  });

  it("payload no objeto (null, array, string) → kind json sin romper", () => {
    expect(unwrapRunResult(null).kind).toBe("json");
    expect(unwrapRunResult([1, 2]).kind).toBe("json");
    expect(unwrapRunResult("texto").kind).toBe("json");
    expect(unwrapRunResult(undefined).kind).toBe("json");
  });

  it("Prioridad del unwrap: output.ui antes que output-schema antes que ui de primer nivel", () => {
    const nested = { schema: "portaless-ui/v1", surface: "admin", blocks: [] };
    const direct = { schema: "portaless-ui/v1", surface: "slot", slot: "post.meta", blocks: [] };
    const topLevel = { schema: "portaless-ui/v1", surface: "admin", blocks: [{ type: "empty", title: "t", body: "b" }] };
    const result = unwrapRunResult({
      success: true,
      output: { ui: nested, schema: "portaless-ui/v1", ...direct },
      ui: topLevel,
    });
    expect(result.kind).toBe("ui");
    // output.ui gana sobre todo lo demás
    expect((result as { surface: unknown }).surface).toEqual(nested);

    const withoutNestedUi = unwrapRunResult({
      success: true,
      output: direct,
      ui: topLevel,
    });
    expect((withoutNestedUi as { surface: unknown }).surface).toEqual(direct);
  });
});
