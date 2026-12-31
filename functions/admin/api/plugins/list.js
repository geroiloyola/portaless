// GET /admin/api/plugins/list -- listado de Applins instalados (v2.4.1).
//
// Protegido con sesión admin (mismo patrón que repositories.js / verify.js).
// Devuelve `{ installerEnabled, plugins: [...] }` leyendo el PluginRegistryStore
// y los grants activos del Centro de Permisos. CERO secretos ni material
// privado: solo metadatos públicos del registro (pluginId, displayName, DID del
// autor, version, estado, capacidades solicitadas y grants). Nunca codeHash,
// tokens, emails ni material de clave.
//
// En Modo $0 estático (sin functions desplegadas) la ruta no existe: el
// cliente degrada en silencio y solo muestra el catálogo built-in.

import { createPluginRegistryStore } from "@portaless/plugin-sandbox/store-factory";
import { createPermissionStore } from "@portaless/permissions/store-factory";
import { canManageNodeAdmin } from "../../../../src/lib/rbac.ts";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    })
  );
}

function installerEnabled(env) {
  const v = env?.PORTALESS_PLUGIN_INSTALLER;
  return v === true || v === "1" || v === "true";
}

function requireAdmin(context) {
  const user = context.data?.user;
  if (!user) return { error: json({ error: "unauthenticated" }, 401) };
  if (!canManageNodeAdmin(user.role)) {
    return {
      error: json(
        { error: "forbidden", message: "Only administrators can list installed Applins." },
        403
      ),
    };
  }
  return { user };
}

export async function onRequestGet(context) {
  const auth = requireAdmin(context);
  if (auth.error) return auth.error;

  const { env } = context;
  // F-14: distinguir catálogo vacío legítimo (200) de un error real de
  // apertura/lectura del store (503 fail-closed). Antes el catch convertía
  // cualquier error de BD en "catálogo vacío", ocultando la falla.
  let entries;
  try {
    const registry = await createPluginRegistryStore(env);
    entries = await registry.list(false); // incluye inactivos: el admin debe verlos
  } catch {
    return json({ error: "registry_unavailable", installerEnabled: installerEnabled(env) }, 503);
  }

  let permStore = null;
  try {
    permStore = await createPermissionStore(env);
  } catch {
    permStore = null;
  }

  const plugins = [];
  for (const entry of entries) {
    let grants = [];
    if (permStore) {
      try {
        const all = await permStore.getGrantsFor({
          type: "plugin",
          id: entry.pluginId,
          displayName: entry.displayName ?? entry.pluginId,
        });
        grants = all
          .filter((g) => g && typeof g.capabilityId === "string")
          .map((g) => ({ capabilityId: g.capabilityId, granted: g.granted === true }));
      } catch {
        grants = [];
      }
    }
    plugins.push({
      pluginId: entry.pluginId,
      displayName: entry.displayName ?? entry.pluginId,
      author: entry.author ?? null,
      version: entry.version ?? null,
      active: entry.active === true,
      sourceType: entry.sourceType ?? "closed",
      requestedCapabilities: Array.isArray(entry.requestedCapabilities)
        ? entry.requestedCapabilities
            .map((c) =>
              typeof c === "string"
                ? c
                : c && typeof c === "object" && typeof c.id === "string"
                  ? c.id
                  : undefined
            )
            .filter((id) => typeof id === "string")
        : [],
      grants,
      registeredAt: entry.registeredAt ?? null,
      installedAt: entry.installedAt ?? null,
    });
  }

  return json({ installerEnabled: installerEnabled(env), plugins });
}
