// GET /admin/api/plugins/list (v2.4.1): sesión admin obligatoria, listado del
// registro real (con el seed demo de store-factory) y mapeo defensivo de
// requestedCapabilities (strings u objetos {id}).
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as list from "../../functions/admin/api/plugins/list";

const tmp = mkdtempSync(join(tmpdir(), "portaless-list-"));
let seq = 0;
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function env(withFlag = false) {
  seq += 1;
  const e: Record<string, unknown> = { PORTALESS_SQLITE_PATH: join(tmp, `list-${seq}.db`) };
  if (withFlag) e.PORTALESS_PLUGIN_INSTALLER = "1";
  return e;
}

function ctx(envv: Record<string, unknown>, user: unknown = { username: "admin", role: "admin" }) {
  return {
    request: new Request("https://portaless.example/admin/api/plugins/list"),
    data: user ? { user } : {},
    env: envv,
  } as any;
}

describe("GET /admin/api/plugins/list", () => {
  it("requiere sesión: 401 sin usuario y 403 para rol no admin", async () => {
    const anon = await list.onRequestGet(ctx(env(), null));
    expect(anon.status).toBe(401);
    const viewer = await list.onRequestGet(ctx(env(), { username: "v", role: "viewer" }));
    expect(viewer.status).toBe(403);
  });

  it("devuelve el registro real con el seed demo y capabilities en forma string", async () => {
    const res = await list.onRequestGet(ctx(env()));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.installerEnabled).toBe(false);
    expect(body.plugins.map((p: any) => p.pluginId).sort()).toEqual([
      "commerce-plugin",
      "hello-plugin",
    ]);
    for (const p of body.plugins) {
      // El seed de store-factory registra ["network:fetch"] como strings:
      // el endpoint debe mappelas sin descartarlas.
      expect(p.requestedCapabilities).toEqual(["network:fetch"]);
      expect(p.author).toBe("Portaless");
      expect(p.active).toBe(true);
      // Cero material privado en la respuesta.
      expect(p).not.toHaveProperty("codeHash");
      expect(JSON.stringify(p)).not.toMatch(/token|secret|email/i);
    }
  });

  it("refleja installerEnabled cuando el flag está activo", async () => {
    const res = await list.onRequestGet(ctx(env(true)));
    const body = await res.json();
    expect(body.installerEnabled).toBe(true);
  });

  it("F-14: error real de apertura de BD responde 503 fail-closed (no 200 vacío)", async () => {
    // PORTALESS_SQLITE_PATH apuntando a un DIRECTORIO: better-sqlite3 no puede
    // abrirlo y el store lanza; el endpoint debe responder 503, no disfrazarlo
    // de catálogo vacío.
    const res = await list.onRequestGet(ctx({ PORTALESS_SQLITE_PATH: tmp }));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe("registry_unavailable");
    expect(body.installerEnabled).toBe(false);
  });
});
