// Los backends reales de capacidades no-red (Fase 14, §14.2). Fuente unica del
// CapabilityHostBridge que consumen el bridge HTTP (adaptadores edge) y el
// caller de produccion (adaptador self-hosted). Aqui se prueba el bridge en
// proceso: storage con namespace + cuotas, content, y el enrutado por id.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  dispatchCapability,
  hasCapabilityBackend,
  CAPABILITY_BACKENDS,
  notConfigured,
} from "../../packages/plugin-sandbox/src/capabilities/capability-backends";
import { createPortalessCapabilityHostBridge as createCapabilityHostBridge } from "../../server/plugins/capability-host-bridge";
import { __resetPluginStorageStoreForTests } from "../../packages/plugin-sandbox/src/registry/plugin-storage";
import { createUsageLedgerStore } from "@portaless/trust-storage-adapters";
import type { CapabilityError } from "../../packages/plugin-sandbox/src/capabilities/capability-backends";
import { applySchema } from "../../scripts/setup.mjs";
import { createPageStore } from "../../packages/visual-elements/src/persistence/store-factory";
import type { PageLayout } from "../../packages/visual-elements/src/types";

const tmp = mkdtempSync(join(tmpdir(), "portaless-cap-backends-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

beforeEach(() => __resetPluginStorageStoreForTests());

describe("createCapabilityHostBridge: storage", () => {
  it("write + read ida y vuelta", async () => {
    const bridge = createCapabilityHostBridge({});
    await bridge.storageWrite!("mi-plugin", { key: "config", value: { theme: "dark" } });
    const read = await bridge.storageRead!("mi-plugin", { key: "config" });
    expect(read).toMatchObject({ key: "config", value: { theme: "dark" }, found: true });
  });

  it("leer una clave que no existe devuelve found:false (no lanza)", async () => {
    const bridge = createCapabilityHostBridge({});
    expect(await bridge.storageRead!("mi-plugin", { key: "no-existe" })).toEqual({
      key: "no-existe",
      value: null,
      found: false,
    });
  });

  it("el pluginName es el namespace: el mismo key en otro plugin no se ve", async () => {
    const bridge = createCapabilityHostBridge({});
    await bridge.storageWrite!("plugin-a", { key: "k", value: "de-a" });
    const other = await bridge.storageRead!("plugin-b", { key: "k" });
    expect(other).toMatchObject({ found: false, value: null });
  });

  it("clave invalida propaga el PluginStorageError con su codigo", async () => {
    const bridge = createCapabilityHostBridge({});
    await expect(bridge.storageWrite!("mi-plugin", { key: "no vale!", value: 1 })).rejects.toMatchObject({
      code: "STORAGE_INVALID_KEY",
    });
  });

  it("args mal formados -> NOT_CONFIGURED", async () => {
    const bridge = createCapabilityHostBridge({});
    await expect(bridge.storageRead!("mi-plugin", {} as never)).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
    await expect(bridge.storageWrite!("mi-plugin", { key: "k" } as never)).rejects.toMatchObject({
      code: "NOT_CONFIGURED",
    });
  });
});

describe("createCapabilityHostBridge: content (validacion de forma)", () => {
  it("sin slug -> NOT_CONFIGURED (no toca ningun store)", async () => {
    const bridge = createCapabilityHostBridge({});
    await expect(bridge.contentRead!({})).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
    await expect(bridge.contentWrite!({})).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
  });

  it("pagina inexistente -> PAGE_NOT_FOUND, no NOT_CONFIGURED (el backend existe, la pagina no)", async () => {
    const bridge = createCapabilityHostBridge({ PORTALESS_SQLITE_PATH: join(tmp, "pages.sqlite") });
    await expect(bridge.contentRead!({ slug: "no-existe-jamas" })).rejects.toMatchObject({ code: "PAGE_NOT_FOUND" });
  });

  it("C06: content:read oculta draft/private y content:write no publica ni sobrescribe published", async () => {
    const dbPath = join(tmp, "publication-policy.sqlite");
    await applySchema(dbPath, { quiet: true });
    const env = { PORTALESS_SQLITE_PATH: dbPath };
    const pageStore = await createPageStore(env);
    const layout = (slug: string, status: PageLayout["status"]): PageLayout => ({
      version: "0.1", slug, title: slug, status, root: [],
    });
    await pageStore.save(layout("publica", "published"));
    await pageStore.save(layout("borrador", "draft"));
    await pageStore.save(layout("privada", "private"));
    const bridge = createCapabilityHostBridge(env);

    expect(await bridge.contentRead!({ slug: "publica" })).toMatchObject({ status: "published" });
    await expect(bridge.contentRead!({ slug: "borrador" })).rejects.toMatchObject({ code: "PAGE_NOT_FOUND" });
    await expect(bridge.contentRead!({ slug: "privada" })).rejects.toMatchObject({ code: "PAGE_NOT_FOUND" });
    await expect(bridge.contentWrite!(layout("nueva-publicada", "published"))).rejects.toMatchObject({
      code: "PUBLICATION_REQUIRES_ADMIN_APPROVAL",
    });
    await expect(bridge.contentWrite!(layout("publica", "draft"))).rejects.toMatchObject({
      code: "PUBLICATION_REQUIRES_ADMIN_APPROVAL",
    });
    await expect(bridge.contentWrite!(layout("nueva-draft", "draft"))).resolves.toMatchObject({ success: true });
    await expect(bridge.contentWrite!({ ...layout("nueva-draft", "draft"), title: "Second plugin edit" })).resolves.toMatchObject({ success: true });
    expect((await pageStore.load("nueva-draft"))?.title).toBe("Second plugin edit");
    pageStore.close?.();
  });
});

describe("createCapabilityHostBridge: agent:identify (ledger de uso)", () => {
  function currentPeriod(): string {
    const n = new Date();
    return `${n.getUTCFullYear()}-${String(n.getUTCMonth() + 1).padStart(2, "0")}`;
  }

  it("agrega por operador y devuelve solo campos publicos", async () => {
    const db = join(tmp, `ledger-${Math.random().toString(36).slice(2)}.db`);
    const ledger = await createUsageLedgerStore({ PORTALESS_SQLITE_PATH: db });
    const p = currentPeriod();
    await ledger.put(p, {
      period: p,
      generatedAt: new Date().toISOString(),
      agents: [
        { operatorKeyId: "ed25519:a", operatorNameClaimed: "A", readerDid: "did:apw:r.example", requestsTotal: 3, requestsCharged: 0, requestsFreeTier: 3, revenueUsd: 0, policyViolationsDetected: 0, firstSeen: "2026-10-01T00:00:00.000Z", lastSeen: "2026-10-02T00:00:00.000Z" },
        { operatorKeyId: "ed25519:b", requestsTotal: 9, requestsCharged: 0, requestsFreeTier: 9, revenueUsd: 0, policyViolationsDetected: 1, firstSeen: "2026-10-05T00:00:00.000Z", lastSeen: "2026-10-06T00:00:00.000Z" },
      ],
    });
    const bridge = createCapabilityHostBridge({ PORTALESS_SQLITE_PATH: db });
    const result = (await bridge.agentIdentify!({ months: 3, limit: 50 })) as any;
    // Ordenado por requestsTotal desc.
    expect(result.agents.map((a: any) => a.operatorKeyId)).toEqual(["ed25519:b", "ed25519:a"]);
    expect(result.agents[1]).toMatchObject({
      operatorKeyId: "ed25519:a",
      operatorNameClaimed: "A",
      readerDid: "did:apw:r.example",
      requestsTotal: 3,
    });
    // Allowlist: nunca mas campos que los ya publicos.
    expect(Object.keys(result.agents[0]).sort()).toEqual([
      "firstSeen",
      "lastSeen",
      "operatorKeyId",
      "policyViolationsDetected",
      "requestsCharged",
      "requestsFreeTier",
      "requestsTotal",
      "revenueUsd",
    ]);
    expect(result.periodsCovered).toHaveLength(3);
  });

  it("ledger vacio -> agents:[] (estado valido, no error)", async () => {
    const bridge = createCapabilityHostBridge({ PORTALESS_SQLITE_PATH: join(tmp, "ledger-empty.sqlite") });
    const result = (await bridge.agentIdentify!({})) as any;
    expect(result.agents).toEqual([]);
    expect(result.periodsCovered).toHaveLength(3);
  });

  it("args invalidos -> INVALID_ARGS", async () => {
    const bridge = createCapabilityHostBridge({});
    await expect(bridge.agentIdentify!({ months: 0 })).rejects.toMatchObject({ code: "INVALID_ARGS" });
    await expect(bridge.agentIdentify!({ limit: 999 })).rejects.toMatchObject({ code: "INVALID_ARGS" });
  });
});

describe("dispatchCapability: enruta por id al handler correcto", () => {
  it("storage:read pasa (pluginName, args) -- respeta el namespace", async () => {
    const bridge = createCapabilityHostBridge({});
    await dispatchCapability("storage:write", { key: "k", value: 7 }, bridge, "plugin-alpha");
    const read = await dispatchCapability("storage:read", { key: "k" }, bridge, "plugin-alpha");
    expect(read).toMatchObject({ key: "k", value: 7, found: true });
    const cross = await dispatchCapability("storage:read", { key: "k" }, bridge, "plugin-beta");
    expect(cross).toMatchObject({ found: false });
  });

  it("capacidad concedida sin backend real -> NOT_CONFIGURED (media:read)", async () => {
    const bridge = createCapabilityHostBridge({});
    await expect(dispatchCapability("media:read", {}, bridge, "p")).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
  });

  it("site:identity:read enruta al handler real (no NOT_CONFIGURED) y devuelve el snapshot fail-closed", async () => {
    const bridge = createCapabilityHostBridge({});
    const snapshot = await dispatchCapability("site:identity:read", {}, bridge, "p");
    expect(snapshot).toMatchObject({
      domain: null,
      did: null,
      txtVerified: false,
      revoked: false,
    });
  });
});

describe("CAPABILITY_BACKENDS es la fuente de verdad de que tiene backend", () => {
  it("incluye content:*/storage:*/agent:identify/site:identity:read/email:send/commerce:* y excluye las que siguen en 501", () => {
    expect(hasCapabilityBackend("storage:read")).toBe(true);
    expect(hasCapabilityBackend("storage:write")).toBe(true);
    expect(hasCapabilityBackend("content:read")).toBe(true);
    expect(hasCapabilityBackend("agent:identify")).toBe(true);
    expect(hasCapabilityBackend("site:identity:read")).toBe(true);
    expect(hasCapabilityBackend("email:send")).toBe(true);
    expect(hasCapabilityBackend("commerce:read")).toBe(true);
    expect(hasCapabilityBackend("commerce:checkout")).toBe(true);
    expect(hasCapabilityBackend("media:read")).toBe(false);
    expect(hasCapabilityBackend("media:write")).toBe(false);
    expect(hasCapabilityBackend("site:admin")).toBe(false);
    expect(CAPABILITY_BACKENDS.map((b) => b.id).sort()).toEqual([
      "agent:identify",
      "commerce:checkout",
      "commerce:read",
      "content:read",
      "content:write",
      "email:send",
      "site:identity:read",
      "storage:read",
      "storage:write",
    ]);
  });

  it("notConfigured produce un error con code NOT_CONFIGURED", () => {
    const err = notConfigured("x") as CapabilityError;
    expect(err.code).toBe("NOT_CONFIGURED");
  });
});
