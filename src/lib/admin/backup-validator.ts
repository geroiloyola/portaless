/**
 * Pure, zero-dependency Portaless backup validator & path security guard.
 *
 * Security invariants:
 * - Strictly rejects path traversal (`..`), absolute paths, backslashes, null bytes,
 *   and disallowed file extensions.
 * - Rejects any path colliding with corePaths (core-manifest.json).
 * - Only allows files inside userOwnedPaths (`src/content/...`, `src/config/site-skin.json`,
 *   `src/config/header.json`, `src/config/redirects.json`, `src/styles/custom.css`).
 */

export const BACKUP_SCHEMA = "portaless-backup/v1";

export const BACKUP_CATEGORIES = ["posts", "pages", "appearance"] as const;
export type BackupCategory = (typeof BACKUP_CATEGORIES)[number];

export interface BackupEntry {
  path: string;
  content: string;
  category: BackupCategory;
}

export interface BackupMetadata {
  schema: string;
  version: string | null;
  createdAt: string | null;
  site: string | null;
}

export interface BackupSummary {
  posts: number;
  pages: number;
  appearance: number;
  total: number;
}

export interface BackupValidationResult {
  valid: boolean;
  errors: string[];
  metadata: BackupMetadata;
  summary: BackupSummary;
  entries: BackupEntry[];
}

export interface BackupPayload {
  schema: typeof BACKUP_SCHEMA;
  version: string;
  createdAt: string;
  site?: string;
  entries: BackupEntry[];
}

export const ALLOWED_USER_OWNED_PREFIXES = ["src/content/"] as const;

export const ALLOWED_USER_OWNED_EXACT = [
  "src/config/site-skin.json",
  "src/config/header.json",
  "src/config/redirects.json",
  "src/styles/custom.css",
] as const;

export const CORE_PROTECTED_PREFIXES = [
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
] as const;

const ALLOWED_EXTENSIONS = new Set([".md", ".mdx", ".json", ".css"]);
const MAX_ENTRIES = 500;
const MAX_ENTRY_BYTES = 512 * 1024;

export function isBackupCategory(value: unknown): value is BackupCategory {
  return typeof value === "string" && (BACKUP_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Validates that a relative path is safe and strictly within userOwnedPaths.
 * Returns null if valid, or a machine-readable error reason string if rejected.
 */
export function validateBackupPath(rawPath: unknown): string | null {
  if (typeof rawPath !== "string") return "path_not_string";
  const path = rawPath.trim();
  if (!path) return "path_empty";
  if (path.includes("\0") || /[\r\n\t]/.test(path)) return "path_control_chars";
  if (path.startsWith("/") || path.startsWith("\\") || /^[a-zA-Z]:/.test(path)) {
    return "path_absolute_rejected";
  }
  if (path.includes("\\")) return "path_backslash_rejected";

  const segments = path.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      return "path_traversal_rejected";
    }
  }

  for (const corePrefix of CORE_PROTECTED_PREFIXES) {
    if (path === corePrefix || path.startsWith(corePrefix)) {
      return "path_core_protected";
    }
  }

  const dotIdx = path.lastIndexOf(".");
  const ext = dotIdx >= 0 ? path.slice(dotIdx).toLowerCase() : "";
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return "path_extension_not_allowed";
  }

  const allowedExact = (ALLOWED_USER_OWNED_EXACT as readonly string[]).includes(path);
  const allowedPrefix = ALLOWED_USER_OWNED_PREFIXES.some((prefix) => path.startsWith(prefix));
  if (!allowedExact && !allowedPrefix) {
    return "path_outside_user_owned";
  }

  return null;
}

export function summarizeBackupEntries(entries: readonly BackupEntry[]): BackupSummary {
  const summary: BackupSummary = { posts: 0, pages: 0, appearance: 0, total: entries.length };
  for (const entry of entries) {
    summary[entry.category] += 1;
  }
  return summary;
}

export function filterBackupEntries(
  entries: readonly BackupEntry[],
  categories: readonly BackupCategory[]
): BackupEntry[] {
  const allowed = new Set<BackupCategory>(categories);
  return entries.filter((entry) => allowed.has(entry.category));
}

export function parseAndValidateBackup(rawInput: string | unknown): BackupValidationResult {
  const emptyMeta: BackupMetadata = {
    schema: BACKUP_SCHEMA,
    version: null,
    createdAt: null,
    site: null,
  };
  const emptySummary: BackupSummary = { posts: 0, pages: 0, appearance: 0, total: 0 };

  let parsed: unknown = rawInput;
  if (typeof rawInput === "string") {
    if (!rawInput.trim()) {
      return { valid: false, errors: ["empty_backup_file"], metadata: emptyMeta, summary: emptySummary, entries: [] };
    }
    try {
      parsed = JSON.parse(rawInput);
    } catch {
      return { valid: false, errors: ["invalid_json"], metadata: emptyMeta, summary: emptySummary, entries: [] };
    }
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { valid: false, errors: ["invalid_root_object"], metadata: emptyMeta, summary: emptySummary, entries: [] };
  }

  const record = parsed as Record<string, unknown>;
  const errors: string[] = [];

  if (record.schema !== undefined && record.schema !== BACKUP_SCHEMA) {
    errors.push(`unsupported_schema:${String(record.schema).slice(0, 60)}`);
  }

  const metadata: BackupMetadata = {
    schema: typeof record.schema === "string" ? record.schema : BACKUP_SCHEMA,
    version: typeof record.version === "string" ? record.version : null,
    createdAt: typeof record.createdAt === "string" ? record.createdAt : null,
    site: typeof record.site === "string" ? record.site : null,
  };

  if (!Array.isArray(record.entries)) {
    errors.push("missing_entries_array");
    return { valid: false, errors, metadata, summary: emptySummary, entries: [] };
  }

  if (record.entries.length === 0) {
    errors.push("empty_entries");
    return { valid: false, errors, metadata, summary: emptySummary, entries: [] };
  }

  if (record.entries.length > MAX_ENTRIES) {
    errors.push(`too_many_entries:${record.entries.length}`);
    return { valid: false, errors, metadata, summary: emptySummary, entries: [] };
  }

  const validEntries: BackupEntry[] = [];
  const seenPaths = new Set<string>();

  for (let i = 0; i < record.entries.length; i++) {
    const raw = record.entries[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      errors.push(`entry_${i}:invalid_entry_object`);
      continue;
    }

    const item = raw as Record<string, unknown>;
    const pathErr = validateBackupPath(item.path);
    if (pathErr) {
      errors.push(`entry_${i}:${pathErr}:${String(item.path ?? "").slice(0, 80)}`);
      continue;
    }

    const normalizedPath = (item.path as string).trim();
    if (seenPaths.has(normalizedPath)) {
      errors.push(`entry_${i}:duplicate_path:${normalizedPath}`);
      continue;
    }

    if (!isBackupCategory(item.category)) {
      errors.push(`entry_${i}:invalid_category:${String(item.category ?? "")}`);
      continue;
    }

    if (typeof item.content !== "string") {
      errors.push(`entry_${i}:content_not_string`);
      continue;
    }

    if (item.content.length > MAX_ENTRY_BYTES) {
      errors.push(`entry_${i}:content_too_large`);
      continue;
    }

    seenPaths.add(normalizedPath);
    validEntries.push({
      path: normalizedPath,
      content: item.content,
      category: item.category,
    });
  }

  const summary = summarizeBackupEntries(validEntries);
  return {
    valid: errors.length === 0 && validEntries.length > 0,
    errors,
    metadata,
    summary,
    entries: validEntries,
  };
}

export function buildBackupPayload(
  entries: readonly BackupEntry[],
  options: { version?: string; site?: string; createdAt?: string } = {}
): BackupPayload {
  return {
    schema: BACKUP_SCHEMA,
    version: options.version ?? "1.2.0",
    createdAt: options.createdAt ?? new Date().toISOString(),
    ...(options.site ? { site: options.site } : {}),
    entries: [...entries],
  };
}
