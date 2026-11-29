// Admin/Editor Header & Explore configuration API:
//   GET /admin/api/header-config -> { config, persisted, updatedAt }
//   PUT /admin/api/header-config -> { config, persisted, updatedAt }
//
// Persists in existing `site_settings` table (key = "header_config") on D1 or
// SQLite (zero schema migrations). Returns explicit 501 NOT_CONFIGURED when
// no database backend is configured.

import { openSqlite } from "@portaless/sqlite-driver";
import { canManagePagesAndProposals } from "../../../src/lib/rbac.ts";
import {
  cleanNavHref,
  DEFAULT_HEADER_CONFIG,
  MAX_HEADER_NAV_LINKS,
  normalizeHeaderConfig,
} from "../../../src/lib/header-config.ts";
import { withSecurityHeaders } from "../../_shared/security-headers.js";

const SETTING_KEY = "header_config";
const TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS site_settings (" +
  "key TEXT PRIMARY KEY, " +
  "value TEXT NOT NULL DEFAULT '', " +
  "updated_at TEXT NOT NULL)";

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

async function openHeaderStore(env) {
  if (env?.DB) {
    const db = env.DB;
    await db.prepare(TABLE_DDL).bind().run();
    return {
      async get() {
        const row = await db
          .prepare("SELECT value, updated_at FROM site_settings WHERE key = ?")
          .bind(SETTING_KEY)
          .first();
        return row ? { value: row.value, updatedAt: row.updated_at || null } : null;
      },
      async set(serialized) {
        const now = new Date().toISOString();
        await db
          .prepare(
            "INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, ?) " +
              "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
          )
          .bind(SETTING_KEY, serialized, now)
          .run();
        return now;
      },
      close() {},
    };
  }

  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    db.exec(TABLE_DDL);
    return {
      async get() {
        const row = db
          .prepare("SELECT value, updated_at FROM site_settings WHERE key = ?")
          .get(SETTING_KEY);
        return row ? { value: row.value, updatedAt: row.updated_at || null } : null;
      },
      async set(serialized) {
        const now = new Date().toISOString();
        db.prepare(
          "INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, ?) " +
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
        ).run(SETTING_KEY, serialized, now);
        return now;
      },
      close() {
        db.close();
      },
    };
  }

  return null;
}

export async function onRequestGet(context) {
  const { data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManagePagesAndProposals(user.role)) {
    return json(
      { error: "forbidden", message: "Se requiere rol 'editor' o 'admin' para configurar el header." },
      403
    );
  }

  const store = await openHeaderStore(env);
  if (!store) {
    return json(
      { error: "NOT_CONFIGURED", message: "Almacenamiento de configuración del header no configurado." },
      501
    );
  }

  try {
    const row = await store.get();
    if (!row) {
      return json({ config: DEFAULT_HEADER_CONFIG, persisted: false, updatedAt: null }, 200);
    }
    let parsed = {};
    try {
      parsed = JSON.parse(row.value);
    } catch {
      parsed = {};
    }
    return json({ config: normalizeHeaderConfig(parsed), persisted: true, updatedAt: row.updatedAt }, 200);
  } finally {
    store.close();
  }
}

export async function onRequestPut(context) {
  const { request, data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManagePagesAndProposals(user.role)) {
    return json(
      { error: "forbidden", message: "Se requiere rol 'editor' o 'admin' para configurar el header." },
      403
    );
  }

  const store = await openHeaderStore(env);
  if (!store) {
    return json(
      { error: "NOT_CONFIGURED", message: "Almacenamiento de configuración del header no configurado." },
      501
    );
  }

  try {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "invalid_json_body", message: "El cuerpo debe ser JSON válido." }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({ error: "invalid_json_body", message: "El cuerpo debe ser un objeto JSON." }, 400);
    }

    for (const field of ["navLinks", "navLinksEn"]) {
      if (body[field] !== undefined) {
        if (!Array.isArray(body[field])) {
          return json({ error: "invalid_nav_links", message: `${field} debe ser una lista.` }, 400);
        }
        if (body[field].length > MAX_HEADER_NAV_LINKS) {
          return json(
            { error: "too_many_nav_links", message: `Máximo ${MAX_HEADER_NAV_LINKS} enlaces permitidos.` },
            400
          );
        }
        for (const item of body[field]) {
          const label = typeof item?.label === "string" ? item.label.trim() : "";
          const href = cleanNavHref(item?.href);
          if (!label || !href) {
            return json(
              {
                error: "invalid_nav_links",
                message: "Cada enlace debe tener etiqueta y una ruta relativa (/...) o URL https:// pública válida.",
              },
              400
            );
          }
        }
      }
    }

    const config = normalizeHeaderConfig(body);
    const updatedAt = await store.set(JSON.stringify(config));
    return json({ config, persisted: true, updatedAt }, 200);
  } finally {
    store.close();
  }
}
