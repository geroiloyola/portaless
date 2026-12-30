// M-18 (v2.3.4) — Guardas fail-closed de dependencias nativas opcionales.
//
// better-sqlite3 e isolated-vm pasaron a optionalDependencies para que los
// despliegues estáticos $0 (GitHub Pages) instalen con `npm ci --omit=optional`
// sin compilar C++. El Modo Nodo las NECESITA: si faltan (porque se instaló
// omitiendo opcionales, o porque el binario nativo no compila en la plataforma),
// este módulo aborta con exit 1 y un mensaje claro en vez de fallar crípticamente
// más adelante al primer acceso a SQLite o al sandbox de plugins.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const OMIT_HINT =
  "Se instaló omitiendo optionalDependencies (npm ci --omit=optional) o el binario nativo no está disponible en esta plataforma. " +
  "Ejecuta `npm ci` completo (sin --omit=optional) para instalar los módulos nativos.";

/**
 * ¿Hay plugins activos que requieran el sandbox isolated-vm?
 * Activo si PORTALESS_PLUGINS_ENABLED=true, si plugins-registry/ contiene
 * manifiestos *.json, o si existe plugins/<subdir>/manifest.json (plugins de usuario).
 */
export function hasActivePlugins(rootDir, env = process.env) {
  if (String(env?.PORTALESS_PLUGINS_ENABLED ?? "").trim().toLowerCase() === "true") return true;
  try {
    const registryDir = join(rootDir, "plugins-registry");
    if (existsSync(registryDir) && readdirSync(registryDir).some((f) => f.endsWith(".json"))) return true;
  } catch {
    /* sin registro legible: no cuenta como plugins activos */
  }
  try {
    const pluginsDir = join(rootDir, "plugins");
    if (existsSync(pluginsDir)) {
      const stack = [pluginsDir];
      while (stack.length > 0) {
        const dir = stack.pop();
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) stack.push(full);
          else if (entry.name === "manifest.json") return true;
        }
      }
    }
  } catch {
    /* ídem */
  }
  return false;
}

/**
 * Verifica que las dependencias nativas del Modo Nodo cargan correctamente.
 * Lanza Error con mensaje claro si faltan (el caller decide exit 1).
 * @param {{ requireIsolatedVm?: boolean }} opts
 */
export async function assertNativeDepsForNodeMode({ requireIsolatedVm = false } = {}) {
  try {
    await import("better-sqlite3");
  } catch (error) {
    throw new Error(
      `better-sqlite3 no está disponible en Modo Nodo. ${OMIT_HINT} Detalle: ${error?.message ?? error}`
    );
  }
  if (requireIsolatedVm) {
    try {
      await import("isolated-vm");
    } catch (error) {
      throw new Error(
        `isolated-vm no está disponible y hay plugins activos que lo requieren. ${OMIT_HINT} Detalle: ${error?.message ?? error}`
      );
    }
  }
}
