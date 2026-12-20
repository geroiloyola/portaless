// Pure client-side GitHub Contents API helper for "GitHub Direct Commit" mode.
// Runs in static deployments (e.g. GitHub Pages) when /admin/api/* is unavailable.
// Security invariants:
//   - Token lives ONLY in sessionStorage (never persistent storage, cookies, or URLs).
//   - Strict repo, branch, profile, and path whitelist validation (fail-closed).
//   - Zero Node-only imports so public-export builds and CSP A-07 stay clean.

import {
  PUBLICATION_SLUG_RE,
  validatePublicationInput,
  validateProvenanceFrontmatter,
  validateRepostOf,
  type PublicationProvenance,
  type PublicationRepostOf,
} from "./publications";
import { isValidReleaseTag } from "./core-upgrade";

export const GITHUB_SESSION_STORAGE_KEY = "portaless.github_direct_session";
export const MAX_DIRECT_IMAGE_BYTES = 4 * 1024 * 1024;

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
const PROFILE_RE = /^[a-z0-9-]+$/;
const SAFE_IMAGE_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,80}\.(png|jpe?g|webp)$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export interface GitHubSessionConfig {
  repo: string;
  branch: string;
  profile: string;
  token: string;
}

export interface GitHubCommitResult {
  sha: string;
  commitSha: string;
  commitUrl: string;
}

export interface GitHubDirectoryEntry {
  name: string;
  path: string;
  sha: string;
}

export interface ParsedPublicationMarkdown {
  slug: string;
  title: string;
  description: string;
  pubDate: string;
  publishAt?: string | null;
  status: "draft" | "published";
  flairs: string[];
  lang: "es" | "en";
  repostOf?: PublicationRepostOf | null;
  provenance?: PublicationProvenance | null;
  body: string;
}

export class GitHubDirectError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "GitHubDirectError";
  }
}

export class GitHubConflictError extends GitHubDirectError {
  constructor(
    status: number,
    public readonly path: string,
    public readonly remoteSha: string | null,
    public readonly remoteText: string | null,
    message = "El archivo cambió en GitHub desde tu última lectura."
  ) {
    super(status, "conflict", message);
    this.name = "GitHubConflictError";
  }
}

export function validateGitHubRepo(repo: string): string | null {
  if (typeof repo !== "string") return null;
  const trimmed = repo.trim();
  if (!REPO_RE.test(trimmed) || trimmed.includes("..")) return null;
  return trimmed;
}

export function validateGitHubBranch(branch: string): string | null {
  if (typeof branch !== "string") return null;
  const trimmed = branch.trim();
  if (
    !trimmed ||
    trimmed.includes("..") ||
    trimmed.includes("\\") ||
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    !BRANCH_RE.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

export function validateProfileName(profile: string): string | null {
  if (typeof profile !== "string") return null;
  const trimmed = profile.trim().toLowerCase();
  if (!PROFILE_RE.test(trimmed)) return null;
  return trimmed;
}

export function validateAllowedRepoPath(filePath: string, profile: string): string | null {
  const safeProfile = validateProfileName(profile);
  if (!safeProfile || typeof filePath !== "string") return null;

  const trimmed = filePath.trim();
  if (
    !trimmed ||
    trimmed.startsWith("/") ||
    trimmed.includes("..") ||
    trimmed.includes("\\") ||
    trimmed.includes("?") ||
    trimmed.includes("#") ||
    CONTROL_CHAR_RE.test(trimmed)
  ) {
    return null;
  }

  if (
    trimmed === "src/config/header.json" ||
    trimmed === "src/config/site-skin.json" ||
    trimmed === "src/config/public-sync.json" ||
    trimmed === "public/.well-known/portaless-agent-policy.json" ||
    trimmed === "AGENTS.md"
  ) {
    return trimmed;
  }

  if (trimmed === `site-profiles/${safeProfile}/home.json`) {
    return trimmed;
  }

  const pagesPrefix = `site-profiles/${safeProfile}/pages/`;
  if (trimmed.startsWith(pagesPrefix) && trimmed.endsWith(".json")) {
    const slug = trimmed.slice(pagesPrefix.length, -".json".length);
    if (PUBLICATION_SLUG_RE.test(slug)) return trimmed;
    return null;
  }

  const postsPrefix = `site-profiles/${safeProfile}/posts/`;
  if (trimmed.startsWith(postsPrefix) && trimmed.endsWith(".md")) {
    const slug = trimmed.slice(postsPrefix.length, -".md".length);
    if (PUBLICATION_SLUG_RE.test(slug)) return trimmed;
    return null;
  }

  const imagesPrefix = "public/images/";
  if (trimmed.startsWith(imagesPrefix)) {
    const filename = trimmed.slice(imagesPrefix.length);
    if (SAFE_IMAGE_NAME_RE.test(filename)) return trimmed;
    return null;
  }

  return null;
}

function validateAllowedDirPath(dirPath: string, profile: string): string | null {
  const safeProfile = validateProfileName(profile);
  if (!safeProfile || typeof dirPath !== "string") return null;
  const trimmed = dirPath.trim().replace(/\/+$/, "");
  if (
    trimmed === `site-profiles/${safeProfile}/pages` ||
    trimmed === `site-profiles/${safeProfile}/posts`
  ) {
    return trimmed;
  }
  return null;
}

function getDefaultSessionStorage(): Storage | null {
  try {
    return typeof globalThis !== "undefined" && "sessionStorage" in globalThis
      ? (globalThis.sessionStorage ?? null)
      : null;
  } catch {
    return null;
  }
}

export function readGitHubSession(storage: Storage | null = getDefaultSessionStorage()): GitHubSessionConfig | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(GITHUB_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GitHubSessionConfig>;
    const repo = validateGitHubRepo(parsed.repo ?? "");
    const branch = validateGitHubBranch(parsed.branch ?? "");
    const profile = validateProfileName(parsed.profile ?? "");
    const token = typeof parsed.token === "string" ? parsed.token.trim() : "";
    if (!repo || !branch || !profile || !token) return null;
    return { repo, branch, profile, token };
  } catch {
    return null;
  }
}

export function saveGitHubSession(
  cfg: GitHubSessionConfig,
  storage: Storage | null = getDefaultSessionStorage()
): GitHubSessionConfig {
  const repo = validateGitHubRepo(cfg.repo);
  const branch = validateGitHubBranch(cfg.branch);
  const profile = validateProfileName(cfg.profile);
  const token = typeof cfg.token === "string" ? cfg.token.trim() : "";
  if (!repo) throw new Error("Repositorio inválido. Usa formato owner/repo.");
  if (!branch) throw new Error("Rama inválida.");
  if (!profile) throw new Error("Perfil inválido.");
  if (!token) throw new Error("El Fine-Grained PAT es obligatorio.");

  const clean: GitHubSessionConfig = { repo, branch, profile, token };
  storage?.setItem(GITHUB_SESSION_STORAGE_KEY, JSON.stringify(clean));
  return clean;
}

export function clearGitHubSession(storage: Storage | null = getDefaultSessionStorage()): void {
  try {
    storage?.removeItem(GITHUB_SESSION_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/[\r\n\s]+/g, "");
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function utf8ToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

export function base64ToUtf8(base64: string): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(base64ToBytes(base64));
}

export function detectClientImageFormat(
  bytes: Uint8Array
): { contentType: "image/png" | "image/jpeg" | "image/webp"; ext: "png" | "jpg" | "webp" } | null {
  if (!(bytes instanceof Uint8Array) || bytes.length < 3) return null;
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { contentType: "image/png", ext: "png" };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { contentType: "image/jpeg", ext: "jpg" };
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { contentType: "image/webp", ext: "webp" };
  }
  return null;
}

export function sanitizeImageFilename(rawName: string, ext: "png" | "jpg" | "webp"): string {
  const stem = rawName
    .replace(/\.[^.]+$/, "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const suffix = Math.random().toString(36).slice(2, 8);
  return `${stem || "image"}-${suffix}.${ext}`;
}

function assertValidConfig(cfg: GitHubSessionConfig): GitHubSessionConfig {
  const repo = validateGitHubRepo(cfg?.repo);
  const branch = validateGitHubBranch(cfg?.branch);
  const profile = validateProfileName(cfg?.profile);
  const token = typeof cfg?.token === "string" ? cfg.token.trim() : "";
  if (!repo || !branch || !profile || !token) {
    throw new GitHubDirectError(400, "invalid_config", "Configuración de GitHub incompleta o inválida.");
  }
  return { repo, branch, profile, token };
}

function encodeRepoPath(filePath: string): string {
  return filePath.split("/").map(encodeURIComponent).join("/");
}

async function githubFetch(
  cfg: GitHubSessionConfig,
  path: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  return fetchImpl(`https://api.github.com${path}`, {
    ...init,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${cfg.token}`,
      "x-github-api-version": "2022-11-28",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });
}

async function mapGitHubFailure(res: Response, fallbackMsg: string): Promise<never> {
  let detail = "";
  try {
    const body = (await res.json()) as { message?: string };
    detail = body?.message ? ` (${body.message})` : "";
  } catch {
    detail = "";
  }
  if (res.status === 401) {
    throw new GitHubDirectError(401, "unauthorized", `Token de GitHub inválido o expirado${detail}.`);
  }
  if (res.status === 403) {
    throw new GitHubDirectError(403, "forbidden", `El token no tiene permiso Contents: Read and write en este repo${detail}.`);
  }
  if (res.status === 409) {
    throw new GitHubDirectError(
      409,
      "conflict",
      "El archivo cambió en GitHub desde tu última lectura. Recarga antes de guardar."
    );
  }
  throw new GitHubDirectError(res.status, "github_api_error", `${fallbackMsg}${detail}`);
}

export async function verifyRepoAccess(
  cfg: GitHubSessionConfig,
  fetchImpl: typeof fetch = fetch
): Promise<{ repo: string; branch: string }> {
  const clean = assertValidConfig(cfg);
  const res = await githubFetch(
    clean,
    `/repos/${clean.repo}/branches/${encodeURIComponent(clean.branch)}`,
    { method: "GET" },
    fetchImpl
  );
  if (!res.ok) {
    if (res.status === 404) {
      throw new GitHubDirectError(404, "not_found", `No se encontró el repositorio '${clean.repo}' o la rama '${clean.branch}'.`);
    }
    await mapGitHubFailure(res, "No se pudo verificar el acceso a GitHub");
  }
  return { repo: clean.repo, branch: clean.branch };
}

export async function listDirectory(
  cfg: GitHubSessionConfig,
  dirPath: string,
  fetchImpl: typeof fetch = fetch
): Promise<GitHubDirectoryEntry[]> {
  const clean = assertValidConfig(cfg);
  const safeDir = validateAllowedDirPath(dirPath, clean.profile);
  if (!safeDir) {
    throw new GitHubDirectError(400, "forbidden_path", `Directorio fuera de la lista blanca: ${dirPath}`);
  }

  const res = await githubFetch(
    clean,
    `/repos/${clean.repo}/contents/${encodeRepoPath(safeDir)}?ref=${encodeURIComponent(clean.branch)}`,
    { method: "GET" },
    fetchImpl
  );
  if (res.status === 404) return [];
  if (!res.ok) await mapGitHubFailure(res, `No se pudo listar ${safeDir}`);

  const data = (await res.json()) as Array<{ type?: string; name?: string; path?: string; sha?: string }>;
  if (!Array.isArray(data)) return [];
  return data
    .filter((entry) => entry?.type === "file" && typeof entry.name === "string" && typeof entry.path === "string" && typeof entry.sha === "string")
    .map((entry) => ({ name: entry.name!, path: entry.path!, sha: entry.sha! }));
}

export async function readTextFile(
  cfg: GitHubSessionConfig,
  filePath: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ content: string; sha: string } | null> {
  const clean = assertValidConfig(cfg);
  const safePath = validateAllowedRepoPath(filePath, clean.profile);
  if (!safePath) {
    throw new GitHubDirectError(400, "forbidden_path", `Ruta fuera de la lista blanca: ${filePath}`);
  }

  const res = await githubFetch(
    clean,
    `/repos/${clean.repo}/contents/${encodeRepoPath(safePath)}?ref=${encodeURIComponent(clean.branch)}`,
    { method: "GET" },
    fetchImpl
  );
  if (res.status === 404) return null;
  if (!res.ok) await mapGitHubFailure(res, `No se pudo leer ${safePath}`);

  const data = (await res.json()) as { content?: string; sha?: string; encoding?: string };
  if (typeof data?.content !== "string" || typeof data?.sha !== "string") {
    throw new GitHubDirectError(502, "invalid_github_response", "Respuesta inesperada de GitHub Contents API.");
  }
  return {
    content: base64ToUtf8(data.content),
    sha: data.sha,
  };
}

export async function commitTextFile(
  cfg: GitHubSessionConfig,
  filePath: string,
  content: string,
  message: string,
  sha?: string,
  fetchImpl: typeof fetch = fetch
): Promise<GitHubCommitResult> {
  const clean = assertValidConfig(cfg);
  const safePath = validateAllowedRepoPath(filePath, clean.profile);
  if (!safePath) {
    throw new GitHubDirectError(400, "forbidden_path", `Ruta fuera de la lista blanca: ${filePath}`);
  }

  const res = await githubFetch(
    clean,
    `/repos/${clean.repo}/contents/${encodeRepoPath(safePath)}`,
    {
      method: "PUT",
      body: JSON.stringify({
        message: message.trim() || `Update ${safePath}`,
        content: utf8ToBase64(content),
        branch: clean.branch,
        ...(sha ? { sha } : {}),
      }),
    },
    fetchImpl
  );
  if (!res.ok) {
    if (res.status === 409 || res.status === 422) {
      let bodyMsg = "";
      try {
        const body = (await res.clone().json()) as { message?: string };
        bodyMsg = String(body?.message || "");
      } catch {
        bodyMsg = "";
      }
      const isStaleSha =
        res.status === 409 ||
        /\bsha\b|does not match|wasn't supplied|already exists/i.test(bodyMsg);
      if (isStaleSha) {
        let remoteSha: string | null = null;
        let remoteText: string | null = null;
        try {
          const remote = await readTextFile(clean, safePath, fetchImpl);
          if (remote) {
            remoteSha = remote.sha;
            remoteText = remote.content;
          }
        } catch {
          // Keep null remoteSha/remoteText if secondary read fails
        }
        throw new GitHubConflictError(
          res.status,
          safePath,
          remoteSha,
          remoteText,
          bodyMsg
            ? `El archivo cambió en GitHub desde tu última lectura (${bodyMsg}).`
            : "El archivo cambió en GitHub desde tu última lectura."
        );
      }
    }
    await mapGitHubFailure(res, `No se pudo guardar ${safePath}`);
  }

  const data = (await res.json()) as {
    content?: { sha?: string };
    commit?: { sha?: string; html_url?: string };
  };
  return {
    sha: data.content?.sha || "",
    commitSha: data.commit?.sha || "",
    commitUrl: data.commit?.html_url || `https://github.com/${clean.repo}/commit/${data.commit?.sha || ""}`,
  };
}

export async function commitBinaryFile(
  cfg: GitHubSessionConfig,
  filePath: string,
  bytes: Uint8Array,
  message: string,
  sha?: string,
  fetchImpl: typeof fetch = fetch
): Promise<GitHubCommitResult> {
  const clean = assertValidConfig(cfg);
  const safePath = validateAllowedRepoPath(filePath, clean.profile);
  if (!safePath || !safePath.startsWith("public/images/")) {
    throw new GitHubDirectError(400, "forbidden_path", `Ruta de imagen fuera de public/images/: ${filePath}`);
  }
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > MAX_DIRECT_IMAGE_BYTES) {
    throw new GitHubDirectError(413, "image_too_large", "La imagen debe pesar entre 1 byte y 4 MiB.");
  }
  if (!detectClientImageFormat(bytes)) {
    throw new GitHubDirectError(415, "unsupported_content_type", "Solo se aceptan imágenes PNG, JPEG o WebP válidas.");
  }

  const res = await githubFetch(
    clean,
    `/repos/${clean.repo}/contents/${encodeRepoPath(safePath)}`,
    {
      method: "PUT",
      body: JSON.stringify({
        message: message.trim() || `Upload ${safePath}`,
        content: bytesToBase64(bytes),
        branch: clean.branch,
        ...(sha ? { sha } : {}),
      }),
    },
    fetchImpl
  );
  if (!res.ok) await mapGitHubFailure(res, `No se pudo subir ${safePath}`);

  const data = (await res.json()) as {
    content?: { sha?: string };
    commit?: { sha?: string; html_url?: string };
  };
  return {
    sha: data.content?.sha || "",
    commitSha: data.commit?.sha || "",
    commitUrl: data.commit?.html_url || `https://github.com/${clean.repo}/commit/${data.commit?.sha || ""}`,
  };
}

export async function deleteFile(
  cfg: GitHubSessionConfig,
  filePath: string,
  message: string,
  sha: string,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const clean = assertValidConfig(cfg);
  const safePath = validateAllowedRepoPath(filePath, clean.profile);
  if (!safePath) {
    throw new GitHubDirectError(400, "forbidden_path", `Ruta fuera de la lista blanca: ${filePath}`);
  }
  if (!sha) {
    throw new GitHubDirectError(400, "missing_sha", "Se requiere el sha actual del archivo para eliminarlo.");
  }

  const res = await githubFetch(
    clean,
    `/repos/${clean.repo}/contents/${encodeRepoPath(safePath)}`,
    {
      method: "DELETE",
      body: JSON.stringify({
        message: message.trim() || `Delete ${safePath}`,
        sha,
        branch: clean.branch,
      }),
    },
    fetchImpl
  );
  if (!res.ok) await mapGitHubFailure(res, `No se pudo eliminar ${safePath}`);
}

function unquoteYaml(raw: string): string {
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return t;
}

export function parsePublicationMarkdown(raw: string, slug: string): ParsedPublicationMarkdown {
  const text = String(raw ?? "").replace(/\r\n?/g, "\n");
  let title = slug;
  let description = "";
  let pubDate = new Date().toISOString().slice(0, 10);
  let publishAt: string | null = null;
  let draft = false;
  let flairs: string[] = [];
  let lang: "es" | "en" = "es";
  let repostRaw: Record<string, string> | null = null;
  let provenanceRaw: Record<string, unknown> | null = null;
  let provDids: string[] | null = null;
  let body = text;

  const fmMatch = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (fmMatch) {
    const fmLines = fmMatch[1].split("\n");
    body = fmMatch[2].replace(/^\n+/, "");
    let collectingFlairs = false;
    let collectingRepost = false;
    let collectingProvenance = false;
    let collectingProvDids = false;

    for (const line of fmLines) {
      if (collectingFlairs) {
        const listItem = line.match(/^\s*-\s+(.+)$/);
        if (listItem) {
          flairs.push(unquoteYaml(listItem[1]));
          continue;
        }
        collectingFlairs = false;
      }

      if (collectingProvDids) {
        const listItem = line.match(/^\s*-\s+(.+)$/);
        if (listItem) {
          provDids!.push(unquoteYaml(listItem[1]));
          continue;
        }
        collectingProvDids = false;
      }

      if (collectingProvenance) {
        const subKv = line.match(/^\s{2,}([A-Za-z0-9_]+)\s*:\s*(.*)$/);
        if (subKv) {
          provenanceRaw ??= {};
          const key = subKv[1];
          const rawVal = subKv[2];
          if (key === "dids") {
            if (!rawVal.trim()) {
              provDids = [];
              collectingProvDids = true;
            } else if (rawVal.trim().startsWith("[") && rawVal.trim().endsWith("]")) {
              provDids = rawVal
                .trim()
                .slice(1, -1)
                .split(",")
                .map((s) => unquoteYaml(s))
                .filter(Boolean);
            }
          } else if (key === "display" && /^(true|false)$/.test(rawVal.trim())) {
            provenanceRaw[key] = rawVal.trim() === "true";
          } else {
            provenanceRaw[key] = unquoteYaml(rawVal);
          }
          continue;
        }
        if (!line.trim()) continue;
        collectingProvenance = false;
      }

      if (collectingRepost) {
        const subKv = line.match(/^\s{2,}([A-Za-z0-9_]+)\s*:\s*(.*)$/);
        if (subKv) {
          repostRaw ??= {};
          repostRaw[subKv[1]] = unquoteYaml(subKv[2]);
          continue;
        }
        if (!line.trim()) continue;
        collectingRepost = false;
      }

      const kv = line.match(/^([A-Za-z0-9_]+)\s*:\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1];
      const val = kv[2].trim();

      if (key === "title") title = unquoteYaml(val) || slug;
      else if (key === "description") description = unquoteYaml(val);
      else if (key === "pubDate") {
        const cleanDate = unquoteYaml(val);
        if (Number.isFinite(Date.parse(cleanDate))) pubDate = cleanDate;
      } else if (key === "publishAt") {
        const cleanPublishAt = unquoteYaml(val);
        if (cleanPublishAt && Number.isFinite(Date.parse(cleanPublishAt))) {
          publishAt = new Date(cleanPublishAt).toISOString();
        }
      } else if (key === "draft") {
        draft = val.toLowerCase() === "true";
      } else if (key === "lang") {
        lang = unquoteYaml(val).toLowerCase() === "en" ? "en" : "es";
      } else if (key === "flairs" || key === "tags") {
        if (!val) {
          collectingFlairs = true;
        } else if (val.startsWith("[") && val.endsWith("]")) {
          flairs = val
            .slice(1, -1)
            .split(",")
            .map((s) => unquoteYaml(s))
            .filter(Boolean);
        }
      } else if (key === "flair" && val) {
        flairs.push(unquoteYaml(val));
      } else if (key === "repostOf" && !val) {
        collectingRepost = true;
        repostRaw = {};
      } else if (key === "provenance" && !val) {
        collectingProvenance = true;
        provenanceRaw = {};
        provDids = null;
      }
    }
  }

  let repostOf: PublicationRepostOf | null = null;
  if (repostRaw) {
    const check = validateRepostOf(repostRaw);
    if (check.valid && check.value) repostOf = check.value;
  }

  let provenance: PublicationProvenance | null = null;
  if (provenanceRaw) {
    if (provDids) provenanceRaw.dids = provDids;
    const provCheck = validateProvenanceFrontmatter(provenanceRaw);
    if (provCheck.valid && provCheck.value) provenance = provCheck.value;
  }

  return {
    slug,
    title,
    description,
    pubDate,
    ...(publishAt ? { publishAt } : {}),
    status: draft ? "draft" : "published",
    flairs: flairs.slice(0, 10),
    lang,
    ...(repostOf ? { repostOf } : {}),
    ...(provenance ? { provenance } : {}),
    body,
  };
}

function yamlString(val: string): string {
  return `"${String(val).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function serializePublicationMarkdown(pub: {
  slug: string;
  title: string;
  description?: string;
  pubDate?: string;
  publishAt?: string | null;
  status: "draft" | "published";
  flairs?: string[];
  lang?: "es" | "en";
  repostOf?: PublicationRepostOf | null;
  provenance?: PublicationProvenance | null;
  body: string;
}): string {
  const check = validatePublicationInput(
    {
      slug: pub.slug,
      title: pub.title,
      description: pub.description ?? "",
      flairs: pub.flairs ?? [],
      status: pub.status,
      lang: pub.lang ?? "es",
      body: pub.body,
      ...(pub.pubDate ? { pubDate: pub.pubDate } : {}),
      ...(pub.publishAt !== undefined ? { publishAt: pub.publishAt } : {}),
      ...(pub.repostOf !== undefined ? { repostOf: pub.repostOf } : {}),
      ...(pub.provenance !== undefined ? { provenance: pub.provenance } : {}),
    },
    { partial: false }
  );
  if (!check.valid) {
    throw new Error(check.error);
  }
  const v = check.value as {
    title: string;
    description: string;
    pubDate: string;
    publishAt: string | null;
    status: "draft" | "published";
    flairs: string[];
    lang: "es" | "en";
    repostOf: PublicationRepostOf | null;
    provenance: PublicationProvenance | null;
    body: string;
  };

  const lines = [
    "---",
    `title: ${yamlString(v.title)}`,
  ];
  if (v.description) {
    lines.push(`description: ${yamlString(v.description)}`);
  }
  lines.push(`pubDate: ${v.pubDate.slice(0, 10)}`);
  if (v.publishAt) {
    lines.push(`publishAt: ${yamlString(v.publishAt)}`);
  }
  lines.push(`draft: ${v.status === "draft" ? "true" : "false"}`);
  if (v.flairs.length > 0) {
    lines.push(`flairs: [${v.flairs.map(yamlString).join(", ")}]`);
  }
  lines.push(`lang: ${v.lang}`);
  if (v.repostOf) {
    lines.push("repostOf:");
    lines.push(`  kind: ${yamlString(v.repostOf.kind)}`);
    lines.push(`  url: ${yamlString(v.repostOf.url)}`);
    if (v.repostOf.title) lines.push(`  title: ${yamlString(v.repostOf.title)}`);
    if (v.repostOf.author) lines.push(`  author: ${yamlString(v.repostOf.author)}`);
    if (v.repostOf.origin) lines.push(`  origin: ${yamlString(v.repostOf.origin)}`);
    if (v.repostOf.excerpt) lines.push(`  excerpt: ${yamlString(v.repostOf.excerpt)}`);
    if (v.repostOf.did) lines.push(`  did: ${yamlString(v.repostOf.did)}`);
  }
  if (v.provenance) {
    lines.push("provenance:");
    lines.push(`  type: ${yamlString(v.provenance.type)}`);
    if (v.provenance.dids.length > 0) {
      lines.push(`  dids: [${v.provenance.dids.map(yamlString).join(", ")}]`);
    }
    if (v.provenance.agentName) lines.push(`  agentName: ${yamlString(v.provenance.agentName)}`);
    if (v.provenance.agentRuntime) lines.push(`  agentRuntime: ${yamlString(v.provenance.agentRuntime)}`);
    if (v.provenance.generatedAt) lines.push(`  generatedAt: ${yamlString(v.provenance.generatedAt)}`);
    if (v.provenance.display !== undefined) lines.push(`  display: ${v.provenance.display}`);
    if (v.provenance.reviewedBy) lines.push(`  reviewedBy: ${yamlString(v.provenance.reviewedBy)}`);
    if (v.provenance.head) lines.push(`  head: ${yamlString(v.provenance.head)}`);
  }
  lines.push("---");
  lines.push("");
  lines.push(v.body.replace(/^\n+/, ""));
  return lines.join("\n");
}

export async function triggerGitHubUpgradeWorkflow(input: {
  owner: string;
  repo: string;
  branch: string;
  token: string;
  targetVersion?: string;
  dryRun?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ dispatched: boolean; actionsUrl: string; pullsUrl: string }> {
  const fullRepo = validateGitHubRepo(`${String(input.owner || "").trim()}/${String(input.repo || "").trim()}`);
  const branch = validateGitHubBranch(input.branch);
  const token = typeof input.token === "string" ? input.token.trim() : "";
  const targetVersion = (input.targetVersion ?? "latest").trim() || "latest";

  if (!fullRepo) {
    throw new GitHubDirectError(400, "invalid_repo", "Repositorio de GitHub inválido (owner/repo).");
  }
  if (!branch) {
    throw new GitHubDirectError(400, "invalid_branch", "Rama de GitHub inválida.");
  }
  if (!token) {
    throw new GitHubDirectError(401, "missing_token", "Se requiere un Fine-Grained PAT válido.");
  }
  if (targetVersion !== "latest" && !isValidReleaseTag(targetVersion)) {
    throw new GitHubDirectError(400, "invalid_version", `Versión o tag inválido: ${targetVersion}`);
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  const res = await fetchImpl(
    `https://api.github.com/repos/${fullRepo}/actions/workflows/upgrade-portaless.yml/dispatches`,
    {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        ref: branch,
        inputs: {
          target_version: targetVersion,
          dry_run: Boolean(input.dryRun),
        },
      }),
    }
  );

  if (!res.ok) {
    await mapGitHubFailure(res, "No se pudo disparar el workflow de actualización (verifica permiso Actions: Read and write)");
  }

  return {
    dispatched: true,
    actionsUrl: `https://github.com/${fullRepo}/actions/workflows/upgrade-portaless.yml`,
    pullsUrl: `https://github.com/${fullRepo}/pulls`,
  };
}

export interface GitHubRepoVisibility {
  private: boolean;
  fullName: string;
  defaultBranch: string;
}

export interface PublicProjectionRunSummary {
  id: number;
  status: string;
  conclusion: string | null;
  htmlUrl: string;
  createdAt: string;
  event: string;
}

export interface OpenPublicProjectionPr {
  number: number;
  title: string;
  htmlUrl: string;
  body: string;
}

export type PublicSyncDeliveryMode = "pr" | "direct";

const PUBLIC_PROJECTION_WORKFLOW_FILE = "publish-to-public.yml";
const PUBLIC_PROJECTION_HEAD_BRANCH = "sync/public-projection";
const CONTENT_MD_PATH_RE = /^src\/content\/[A-Za-z0-9_./-]+\.mdx?$/;

function validateStrictOwnerRepo(raw: string): string | null {
  const valid = validateGitHubRepo(raw);
  if (!valid) return null;
  const [owner, repo] = valid.split("/");
  if (!owner || !repo || owner.startsWith("-") || repo.startsWith("-")) {
    return null;
  }
  return valid;
}

export async function getRepoVisibility(
  cfg: GitHubSessionConfig,
  fetchImpl: typeof fetch = fetch
): Promise<GitHubRepoVisibility> {
  const clean = assertValidConfig(cfg);
  const res = await githubFetch(clean, `/repos/${clean.repo}`, { method: "GET" }, fetchImpl);
  if (!res.ok) {
    if (res.status === 404) {
      throw new GitHubDirectError(404, "not_found", `No se encontró el repositorio '${clean.repo}'.`);
    }
    await mapGitHubFailure(res, "No se pudo consultar la visibilidad del repositorio");
  }
  const data = (await res.json()) as {
    private?: unknown;
    full_name?: unknown;
    default_branch?: unknown;
  };
  return {
    private: Boolean(data?.private),
    fullName: typeof data?.full_name === "string" && data.full_name.trim() ? data.full_name.trim() : clean.repo,
    defaultBranch:
      typeof data?.default_branch === "string" && data.default_branch.trim()
        ? data.default_branch.trim()
        : clean.branch,
  };
}

export async function triggerPublicProjectionWorkflow(
  cfg: GitHubSessionConfig,
  input: {
    deliveryMode: PublicSyncDeliveryMode;
    dryRun: boolean;
  },
  fetchImpl: typeof fetch = fetch
): Promise<{ dispatched: boolean; actionsUrl: string }> {
  const clean = assertValidConfig(cfg);
  if (input.deliveryMode !== "pr" && input.deliveryMode !== "direct") {
    throw new GitHubDirectError(400, "invalid_delivery_mode", "Modo de entrega inválido (usa 'pr' o 'direct').");
  }
  if (typeof input.dryRun !== "boolean") {
    throw new GitHubDirectError(400, "invalid_dry_run", "El parámetro dryRun debe ser booleano.");
  }

  const res = await githubFetch(
    clean,
    `/repos/${clean.repo}/actions/workflows/${PUBLIC_PROJECTION_WORKFLOW_FILE}/dispatches`,
    {
      method: "POST",
      body: JSON.stringify({
        ref: clean.branch,
        inputs: {
          delivery_mode: input.deliveryMode,
          dry_run: String(input.dryRun),
        },
      }),
    },
    fetchImpl
  );

  if (!res.ok) {
    if (res.status === 404) {
      throw new GitHubDirectError(
        404,
        "workflow_not_installed",
        `No se encontró .github/workflows/${PUBLIC_PROJECTION_WORKFLOW_FILE} en '${clean.repo}'.`
      );
    }
    await mapGitHubFailure(
      res,
      "No se pudo disparar el workflow de publicación pública (verifica permiso Actions: Read and write)"
    );
  }

  return {
    dispatched: true,
    actionsUrl: `https://github.com/${clean.repo}/actions/workflows/${PUBLIC_PROJECTION_WORKFLOW_FILE}`,
  };
}

export async function listPublicProjectionRuns(
  cfg: GitHubSessionConfig,
  options: { perPage?: number } = {},
  fetchImpl: typeof fetch = fetch
): Promise<PublicProjectionRunSummary[]> {
  const clean = assertValidConfig(cfg);
  const perPageRaw = typeof options.perPage === "number" && Number.isFinite(options.perPage) ? Math.floor(options.perPage) : 5;
  const perPage = Math.max(1, Math.min(20, perPageRaw));

  const res = await githubFetch(
    clean,
    `/repos/${clean.repo}/actions/workflows/${PUBLIC_PROJECTION_WORKFLOW_FILE}/runs?per_page=${perPage}`,
    { method: "GET" },
    fetchImpl
  );
  if (res.status === 404) return [];
  if (!res.ok) {
    await mapGitHubFailure(res, "No se pudo consultar el historial de ejecuciones");
  }

  const data = (await res.json()) as {
    workflow_runs?: Array<{
      id?: unknown;
      status?: unknown;
      conclusion?: unknown;
      html_url?: unknown;
      created_at?: unknown;
      event?: unknown;
    }>;
  };
  const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
  return runs
    .filter((run) => typeof run?.id === "number")
    .map((run) => ({
      id: run.id as number,
      status: typeof run.status === "string" ? run.status : "unknown",
      conclusion: typeof run.conclusion === "string" ? run.conclusion : null,
      htmlUrl:
        typeof run.html_url === "string" && run.html_url.startsWith("https://github.com/")
          ? run.html_url
          : `https://github.com/${clean.repo}/actions/workflows/${PUBLIC_PROJECTION_WORKFLOW_FILE}`,
      createdAt: typeof run.created_at === "string" ? run.created_at : "",
      event: typeof run.event === "string" ? run.event : "workflow_dispatch",
    }));
}

export async function findOpenPublicProjectionPr(
  cfg: GitHubSessionConfig,
  targetRepo: string,
  fetchImpl: typeof fetch = fetch
): Promise<OpenPublicProjectionPr | null> {
  const clean = assertValidConfig(cfg);
  const safeTarget = validateStrictOwnerRepo(targetRepo);
  if (!safeTarget) {
    throw new GitHubDirectError(400, "invalid_target_repo", "Repositorio destino inválido (owner/repo).");
  }

  const res = await githubFetch(
    clean,
    `/repos/${safeTarget}/pulls?state=open&per_page=10`,
    { method: "GET" },
    fetchImpl
  );
  if (res.status === 404 || res.status === 403) return null;
  if (!res.ok) {
    await mapGitHubFailure(res, `No se pudieron consultar Pull Requests abiertos en ${safeTarget}`);
  }

  const pulls = (await res.json()) as Array<{
    number?: unknown;
    title?: unknown;
    html_url?: unknown;
    body?: unknown;
    head?: { ref?: unknown };
  }>;
  if (!Array.isArray(pulls)) return null;

  const match = pulls.find((pr) => pr?.head?.ref === PUBLIC_PROJECTION_HEAD_BRANCH && typeof pr.number === "number");
  if (!match) return null;

  return {
    number: match.number as number,
    title: typeof match.title === "string" ? match.title : `PR #${match.number}`,
    htmlUrl:
      typeof match.html_url === "string" && match.html_url.startsWith("https://github.com/")
        ? match.html_url
        : `https://github.com/${safeTarget}/pull/${match.number}`,
    body: typeof match.body === "string" ? match.body : "",
  };
}

/**
 * Read-only listing of `.md`/`.mdx` files under `src/content/**` for the local
 * projection preview. Does NOT expand `validateAllowedRepoPath` (write surface
 * remains strictly locked).
 */
export async function listReadOnlyContentMarkdownFiles(
  cfg: GitHubSessionConfig,
  dirPath = "src/content",
  fetchImpl: typeof fetch = fetch,
  depth = 0
): Promise<GitHubDirectoryEntry[]> {
  if (depth > 4) return [];
  const clean = assertValidConfig(cfg);
  const safeDir = dirPath.trim().replace(/\/+$/, "");
  if (
    (safeDir !== "src/content" && !safeDir.startsWith("src/content/")) ||
    safeDir.includes("..") ||
    safeDir.includes("\\") ||
    CONTROL_CHAR_RE.test(safeDir)
  ) {
    return [];
  }

  const res = await githubFetch(
    clean,
    `/repos/${clean.repo}/contents/${encodeRepoPath(safeDir)}?ref=${encodeURIComponent(clean.branch)}`,
    { method: "GET" },
    fetchImpl
  );
  if (res.status === 404 || !res.ok) return [];

  const data = (await res.json()) as Array<{ type?: string; name?: string; path?: string; sha?: string }>;
  if (!Array.isArray(data)) return [];

  const out: GitHubDirectoryEntry[] = [];
  for (const entry of data) {
    if (!entry || typeof entry.name !== "string" || typeof entry.path !== "string" || typeof entry.sha !== "string") {
      continue;
    }
    if (entry.type === "dir") {
      const nested = await listReadOnlyContentMarkdownFiles(clean, entry.path, fetchImpl, depth + 1);
      out.push(...nested);
    } else if (entry.type === "file" && CONTENT_MD_PATH_RE.test(entry.path) && !entry.path.includes("..")) {
      out.push({ name: entry.name, path: entry.path, sha: entry.sha });
    }
  }
  return out;
}

/**
 * Read-only fetch of a single `.md`/`.mdx` file under `src/content/**` for the
 * local projection preview.
 */
export async function readReadOnlyContentMarkdownFile(
  cfg: GitHubSessionConfig,
  filePath: string,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  const clean = assertValidConfig(cfg);
  const trimmed = typeof filePath === "string" ? filePath.trim() : "";
  if (!CONTENT_MD_PATH_RE.test(trimmed) || trimmed.includes("..") || CONTROL_CHAR_RE.test(trimmed)) {
    return null;
  }
  const res = await githubFetch(
    clean,
    `/repos/${clean.repo}/contents/${encodeRepoPath(trimmed)}?ref=${encodeURIComponent(clean.branch)}`,
    { method: "GET" },
    fetchImpl
  );
  if (res.status === 404 || !res.ok) return null;
  const data = (await res.json()) as { content?: string };
  if (typeof data?.content !== "string") return null;
  return base64ToUtf8(data.content);
}
