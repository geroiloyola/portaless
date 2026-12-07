// Authenticated Node-mode backup restore endpoint (v1.2.0).
//
// POST /admin/api/backups/restore
//   Body: { backup: { schema, entries: [{ path, content, category }] }, categories?: string[], dryRun?: boolean }
//   - Requires authenticated admin session (401 / 403).
//   - Strictly re-validates every entry server-side (blocks path traversal, absolute paths,
//     null bytes, disallowed extensions, and any path outside userOwnedPaths / inside corePaths).
//   - Supports dryRun: true (returns validated summary without writing).
//   - When dryRun is false and no DB is configured, responds 503 with configErrorPayload("storage_not_configured").

import { configErrorPayload } from "../../../_shared/config-errors.js";

const BACKUP_SCHEMA = "portaless-backup/v1";
const ALLOWED_CATEGORIES = new Set(["posts", "pages", "appearance"]);
const ALLOWED_EXTENSIONS = new Set([".md", ".mdx", ".json", ".css"]);
const ALLOWED_USER_OWNED_PREFIXES = ["src/content/"];
const ALLOWED_USER_OWNED_EXACT = new Set([
  "src/config/site-skin.json",
  "src/config/header.json",
  "src/config/redirects.json",
  "src/styles/custom.css",
]);
const CORE_PROTECTED_PREFIXES = [
  "src/components/",
  "src/layouts/",
  "src/lib/",
  "src/pages/",
  "src/styles/admin/",
  "functions/",
  "packages/",
  "scripts/",
  "tests/",
  "public/",
  ".github/",
  "core-manifest.json",
  "package.json",
  "package-lock.json",
  "src/content.config.ts",
];
const MAX_ENTRIES = 500;
const MAX_ENTRY_BYTES = 512 * 1024;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function validatePath(rawPath) {
  if (typeof rawPath !== "string") return "path_not_string";
  const path = rawPath.trim();
  if (!path) return "path_empty";
  if (path.includes("\0") || /[\r\n\t]/.test(path)) return "path_control_chars";
  if (path.startsWith("/") || path.startsWith("\\") || /^[a-zA-Z]:/.test(path)) {
    return "path_absolute_rejected";
  }
  if (path.includes("\\")) return "path_backslash_rejected";

  for (const seg of path.split("/")) {
    if (!seg || seg === "." || seg === "..") return "path_traversal_rejected";
  }
  for (const corePrefix of CORE_PROTECTED_PREFIXES) {
    if (path === corePrefix || path.startsWith(corePrefix)) return "path_core_protected";
  }
  const dotIdx = path.lastIndexOf(".");
  const ext = dotIdx >= 0 ? path.slice(dotIdx).toLowerCase() : "";
  if (!ALLOWED_EXTENSIONS.has(ext)) return "path_extension_not_allowed";

  const inUserOwned =
    ALLOWED_USER_OWNED_EXACT.has(path) ||
    ALLOWED_USER_OWNED_PREFIXES.some((prefix) => path.startsWith(prefix));
  if (!inUserOwned) return "path_outside_user_owned";

  return null;
}

function validateBackupServer(backup) {
  if (!backup || typeof backup !== "object" || Array.isArray(backup)) {
    return { valid: false, errors: ["invalid_backup_object"], entries: [] };
  }
  if (backup.schema !== undefined && backup.schema !== BACKUP_SCHEMA) {
    return { valid: false, errors: ["unsupported_schema"], entries: [] };
  }
  if (!Array.isArray(backup.entries) || backup.entries.length === 0) {
    return { valid: false, errors: ["missing_or_empty_entries"], entries: [] };
  }
  if (backup.entries.length > MAX_ENTRIES) {
    return { valid: false, errors: ["too_many_entries"], entries: [] };
  }

  const errors = [];
  const entries = [];
  const seen = new Set();

  for (let i = 0; i < backup.entries.length; i++) {
    const item = backup.entries[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      errors.push(`entry_${i}:invalid_entry_object`);
      continue;
    }
    const pathErr = validatePath(item.path);
    if (pathErr) {
      errors.push(`entry_${i}:${pathErr}`);
      continue;
    }
    const cleanPath = item.path.trim();
    if (seen.has(cleanPath)) {
      errors.push(`entry_${i}:duplicate_path`);
      continue;
    }
    if (!ALLOWED_CATEGORIES.has(item.category)) {
      errors.push(`entry_${i}:invalid_category`);
      continue;
    }
    if (typeof item.content !== "string" || item.content.length > MAX_ENTRY_BYTES) {
      errors.push(`entry_${i}:invalid_content`);
      continue;
    }
    seen.add(cleanPath);
    entries.push({ path: cleanPath, content: item.content, category: item.category });
  }

  return { valid: errors.length === 0 && entries.length > 0, errors, entries };
}

function summarize(entries) {
  const summary = { posts: 0, pages: 0, appearance: 0, total: entries.length };
  for (const e of entries) summary[e.category] += 1;
  return summary;
}

export async function onRequestPost(context) {
  const { request, data, env } = context;

  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (user.role !== "admin") {
    return json(
      {
        error: "forbidden",
        message: "Only administrators can restore site backups.",
      },
      403
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json_body", message: "Request body must be valid JSON." }, 400);
  }

  const backup = body?.backup ?? body;
  const validation = validateBackupServer(backup);
  if (!validation.valid) {
    return json(
      {
        error: "invalid_backup",
        message: "Backup file failed security or schema validation.",
        details: validation.errors,
      },
      400
    );
  }

  const requestedCategories = Array.isArray(body?.categories)
    ? body.categories.filter((c) => ALLOWED_CATEGORIES.has(c))
    : ["posts", "pages", "appearance"];
  const selected = validation.entries.filter((entry) => requestedCategories.includes(entry.category));
  const summary = summarize(selected);
  const dryRun = body?.dryRun === true;

  if (dryRun) {
    return json({
      ok: true,
      dryRun: true,
      selectedCategories: requestedCategories,
      summary,
      entries: selected.map((e) => ({ path: e.path, category: e.category })),
    });
  }

  if (!env?.DB) {
    return json(configErrorPayload("storage_not_configured"), 503);
  }

  const restoredAt = new Date().toISOString();
  const restoreId = `restore_${Date.now()}`;

  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS backup_restores (
        id TEXT PRIMARY KEY,
        actor TEXT NOT NULL,
        categories TEXT NOT NULL,
        entry_count INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`
    ).run();

    await env.DB.prepare(
      `INSERT INTO backup_restores (id, actor, categories, entry_count, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
      .bind(
        restoreId,
        String(user.email || user.id || "admin"),
        JSON.stringify(requestedCategories),
        selected.length,
        JSON.stringify(selected),
        restoredAt
      )
      .run();
  } catch (err) {
    return json(
      {
        error: "restore_failed",
        message: err instanceof Error ? err.message : "Could not save restored backup entries.",
      },
      500
    );
  }

  return json({
    ok: true,
    dryRun: false,
    restoreId,
    restored: selected.length,
    selectedCategories: requestedCategories,
    summary,
    restoredAt,
  });
}
