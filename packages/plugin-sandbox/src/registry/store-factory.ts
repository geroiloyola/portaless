// Factory del registro dinamico de plugins -- cierra el hueco que
// ROADMAP.md y PERMISSIONS_CENTER.md dejaron documentado desde el PR #21:
// "conectar functions/admin/permissions/index.js a este registro real en
// vez del catalogo hardcodeado (hello-plugin, commerce-plugin) que sigue
// usando hoy".
//
// v0.0.9.10: conecta functions/admin/permissions/index.js al registro
// (InMemoryPluginRegistryStore, seedeado). v0.0.9.11: agrega persistencia
// real (D1PluginRegistryStore / SqlitePluginRegistryStore), mismo patron
// exacto que packages/permissions/src/store-factory.ts -- env.DB primero
// (Cloudflare D1), despues env.PORTALESS_SQLITE_PATH (self-hosted),
// cayendo a InMemoryPluginRegistryStore solo si ninguno de los dos esta
// configurado. El seed de hello-plugin/commerce-plugin sigue aplicandose
// siempre que el store este vacio, sin importar el backend, para no
// perder el catalogo minimo funcional en un despliegue nuevo.
//
// v0.0.9.27: SQLite via SqlitePluginRegistryStore.open() (better-sqlite3).
// Si PORTALESS_SQLITE_PATH esta definido y SQLite no abre, se LANZA el
// error. Antes caia a un InMemory seedeado: el Centro de Permisos seguia
// mostrando los 2 plugins demo como si todo funcionara, y cualquier plugin
// registrado despues se perdia al reiniciar.

import {
  InMemoryPluginRegistryStore,
  type PluginRegistryStore,
} from "./plugin-registry";

export interface PluginRegistryStoreFactoryEnv {
  DB?: unknown;
  PORTALESS_SQLITE_PATH?: string;
  PORTALESS_PLUGIN_DIR?: string;
}

let cachedStore: PluginRegistryStore | null = null;

// SEC-05 (v1.3.2): los plugins de ejemplo que viven en disco llevan su
// codeHash registrado para que el fallback a disco de plugins/run.js verifique
// la integridad fail-closed. Solo se puede calcular con filesystem (Node
// self-host); en workerd no hay fs y el fallback a disco no existe alli.
// Prefiere PORTALESS_PLUGIN_DIR (el mismo directorio que lee run.js) y cae al
// directorio examples/ del paquete.
async function exampleCodeHash(pluginId: string, env: PluginRegistryStoreFactoryEnv): Promise<string | undefined> {
  try {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const here = path.dirname(fileURLToPath(import.meta.url));
    const baseDir = env.PORTALESS_PLUGIN_DIR || path.resolve(here, "../../examples");
    const pluginDir = path.resolve(baseDir, pluginId);
    const manifest = JSON.parse(await fs.readFile(path.join(pluginDir, "manifest.json"), "utf8"));
    const entry = typeof manifest?.entry === "string" && manifest.entry.length > 0 ? manifest.entry : "index.js";
    const code = await fs.readFile(path.resolve(pluginDir, entry));
    const digest = await crypto.subtle.digest("SHA-256", code as unknown as ArrayBuffer);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return undefined;
  }
}

async function seedKnownPluginsIfEmpty(store: PluginRegistryStore, env: PluginRegistryStoreFactoryEnv): Promise<void> {
  const existing = await store.list(false);
  if (existing.length > 0) return;

  const nowIso = new Date().toISOString();
  const helloHash = await exampleCodeHash("hello-plugin", env);
  const commerceHash = await exampleCodeHash("commerce-plugin", env);

  await store.register({
    pluginId: "hello-plugin",
    displayName: "Hello Plugin (demo)",
    author: "Portaless",
    ...(helloHash ? { codeHash: helloHash } : {}),
    sourceType: "open",
    requestedCapabilities: ["network:fetch"],
    registeredAt: nowIso,
    installedAt: nowIso,
    active: true,
  });

  await store.register({
    pluginId: "commerce-plugin",
    displayName: "Commerce Plugin (Medusa/Mercur)",
    author: "Portaless",
    ...(commerceHash ? { codeHash: commerceHash } : {}),
    sourceType: "open",
    requestedCapabilities: ["network:fetch"],
    registeredAt: nowIso,
    installedAt: nowIso,
    active: true,
  });
}

export async function createPluginRegistryStore(
  env: PluginRegistryStoreFactoryEnv = {},
): Promise<PluginRegistryStore> {
  if (env.DB) {
    const { D1PluginRegistryStore } = await import("./stores/d1-plugin-registry-store");
    const store = new D1PluginRegistryStore(env.DB as any);
    await seedKnownPluginsIfEmpty(store, env);
    return store;
  }

  if (env.PORTALESS_SQLITE_PATH) {
    const { SqlitePluginRegistryStore } = await import("./stores/sqlite-plugin-registry-store");
    const store = await SqlitePluginRegistryStore.open(env.PORTALESS_SQLITE_PATH);
    await seedKnownPluginsIfEmpty(store, env);
    return store;
  }

  console.warn("[Portaless PluginRegistry] Sin DB ni PORTALESS_SQLITE_PATH. Usando memoria.");
  if (!cachedStore) {
    cachedStore = new InMemoryPluginRegistryStore();
    await seedKnownPluginsIfEmpty(cachedStore, env);
  }
  return cachedStore;
}
