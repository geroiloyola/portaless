// Pure client-side helper for the 3-mode /admin/* Auth Gate (v0.5.1).
// Modes:
//   - "github": Static GitHub Pages / GitHub Direct Commit (Fine-Grained PAT + permissions.push === true).
//   - "cloudflare": Cloudflare Pages + D1 / Cloudflare Access (verified via /admin/api/me).
//   - "node": Self-hosted private node (Node / Docker / SQLite, verified via /admin/api/me).
//
// Security invariants:
//   - Zero Node-only imports so static builds and CSP A-07 stay clean.
//   - Fail-closed: never unlocks /admin/* on network error, 401/403/404, or read-only GitHub tokens.
//   - Token and verification marker live ONLY in sessionStorage (never persistent storage or cookies).

import {
  clearGitHubSession,
  readGitHubSession,
  saveGitHubSession,
  validateGitHubBranch,
  validateGitHubRepo,
  type GitHubSessionConfig,
} from "./github-direct-commit";

export type AdminAccessMode = "github" | "cloudflare" | "node";

export const GITHUB_VERIFIED_STORAGE_KEY = "portaless.github_direct_verified";

/**
 * SEC-09 (v1.3.2): timestamp de ultima actividad del Fine-Grained PAT.
 * Vive en sessionStorage junto a la sesion (portaless.github_direct_session)
 * y nunca en storage persistente.
 */
export const GITHUB_PAT_LAST_ACTIVE_STORAGE_KEY = "portaless.github_direct_last_active";

/** TTL por inactividad del PAT: 2 horas sin actividad legitima. */
export const PAT_IDLE_TTL_MS = 2 * 60 * 60 * 1000;

export interface GitHubRepoPrefill {
  owner: string;
  repo: string;
  fullRepo: string;
  branch: string;
  isGitHubPagesHost: boolean;
}

export type GitHubWriteVerificationResult =
  | {
      ok: true;
      repo: string;
      defaultBranch?: string;
      permissions: { push: true; admin: boolean };
    }
  | {
      ok: false;
      status: number;
      code:
        | "invalid_input"
        | "unauthorized"
        | "not_found"
        | "no_write_permission"
        | "network_error";
      message: string;
    };

export type GitHubBranchVerificationResult =
  | { ok: true; branch: string }
  | {
      ok: false;
      status: number;
      code:
        | "invalid_input"
        | "branch_not_found"
        | "unauthorized"
        | "network_error"
        | "branch_error";
      message: string;
      suggestedBranch?: string;
    };

export type VerifiedAdminSession =
  | { kind: "node"; id: string; role: string }
  | { kind: "cloudflare"; id: string; role: string }
  | { kind: "github"; repo: string; branch: string; profile: string };

const GITHUB_OWNER_RE = /^[a-z0-9](?:[a-z0-9-]{0,38})$/i;

/**
 * Infers owner/repo/branch when running on a *.github.io deployment
 * (e.g. "geroiloyola.github.io" -> owner="geroiloyola", repo="geroiloyola.github.io", branch="main").
 */
export function inferGitHubPagesRepo(hostname: string): GitHubRepoPrefill | null {
  if (typeof hostname !== "string") return null;
  const host = hostname.trim().toLowerCase().replace(/:\d+$/, "");
  if (!host.endsWith(".github.io")) return null;
  const owner = host.slice(0, -".github.io".length);
  if (!owner || owner.includes(".") || !GITHUB_OWNER_RE.test(owner)) return null;
  const repo = `${owner}.github.io`;
  return {
    owner,
    repo,
    fullRepo: `${owner}/${repo}`,
    branch: "main",
    isGitHubPagesHost: true,
  };
}

/**
 * Picks the recommended access mode tab based on hostname and /admin/api/me probe.
 */
export function detectRecommendedAccessMode(opts: {
  hostname?: string;
  runtimeData?: Record<string, unknown> | null;
}): AdminAccessMode {
  const host = (opts.hostname || "").trim().toLowerCase();
  if (opts.runtimeData?.mode === "github-direct" || host.endsWith(".github.io")) {
    return "github";
  }
  if (host.endsWith(".pages.dev")) {
    return "cloudflare";
  }
  return "node";
}

/**
 * Verifies a GitHub Fine-Grained PAT against GET /repos/{owner}/{repo} and requires
 * `permissions.push === true` (allows both repository owners and collaborators with write access).
 */
export async function verifyGitHubRepoWriteAccess(opts: {
  repo: string;
  token: string;
  fetchImpl?: typeof fetch;
}): Promise<GitHubWriteVerificationResult> {
  const safeRepo = validateGitHubRepo(opts.repo);
  const safeToken = typeof opts.token === "string" ? opts.token.trim() : "";
  if (!safeRepo || !safeToken) {
    return {
      ok: false,
      status: 400,
      code: "invalid_input",
      message: "Indica un repositorio válido (owner/repo) y un Fine-Grained PAT de GitHub.",
    };
  }

  const doFetch = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(`https://api.github.com/repos/${safeRepo}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${safeToken}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
  } catch {
    return {
      ok: false,
      status: 0,
      code: "network_error",
      message: "No se pudo contactar a la API de GitHub. Revisa tu conexión e intenta de nuevo.",
    };
  }

  if (res.status === 401) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      message:
        "Token de GitHub inválido o expirado (HTTP 401). Genera un Fine-Grained PAT con permiso Contents: Read and write.",
    };
  }

  if (res.status === 404) {
    return {
      ok: false,
      status: 404,
      code: "not_found",
      message:
        "Repositorio no encontrado o el token no tiene acceso a ese repositorio (HTTP 404).",
    };
  }

  if (res.status === 403 || !res.ok) {
    return {
      ok: false,
      status: res.status,
      code: "no_write_permission",
      message: `El token no tiene permisos suficientes sobre ${safeRepo} (HTTP ${res.status}).`,
    };
  }

  let data: {
    full_name?: string;
    default_branch?: string;
    permissions?: { push?: boolean; admin?: boolean };
  };
  try {
    data = await res.json();
  } catch {
    return {
      ok: false,
      status: 502,
      code: "network_error",
      message: "La API de GitHub devolvió una respuesta inesperada.",
    };
  }

  if (data?.permissions?.push !== true) {
    return {
      ok: false,
      status: 403,
      code: "no_write_permission",
      message:
        "El token no tiene permiso de escritura sobre este repositorio (permissions.push !== true). Otorga Contents: Read and write.",
    };
  }

  const defaultBranch =
    typeof data.default_branch === "string" && data.default_branch.trim()
      ? data.default_branch.trim()
      : undefined;

  return {
    ok: true,
    repo: typeof data.full_name === "string" && data.full_name ? data.full_name : safeRepo,
    ...(defaultBranch ? { defaultBranch } : {}),
    permissions: {
      push: true,
      admin: Boolean(data.permissions?.admin),
    },
  };
}

/**
 * Verifies that the target branch actually exists in the GitHub repository via
 * GET /repos/{owner}/{repo}/branches/{branch}. Fail-closed on 404 or network/API errors
 * so users never enter a phantom session showing 0 publications.
 */
export async function verifyGitHubBranchExists(opts: {
  repo: string;
  branch: string;
  token: string;
  defaultBranch?: string;
  fetchImpl?: typeof fetch;
}): Promise<GitHubBranchVerificationResult> {
  const safeRepo = validateGitHubRepo(opts.repo);
  const safeBranch = validateGitHubBranch(opts.branch);
  const safeToken = typeof opts.token === "string" ? opts.token.trim() : "";
  if (!safeRepo || !safeBranch || !safeToken) {
    return {
      ok: false,
      status: 400,
      code: "invalid_input",
      message: "Repositorio (owner/repo), rama o token inválidos.",
    };
  }

  const doFetch = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(
      `https://api.github.com/repos/${safeRepo}/branches/${encodeURIComponent(safeBranch)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${safeToken}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      }
    );
  } catch {
    return {
      ok: false,
      status: 0,
      code: "network_error",
      message: "No se pudo verificar la rama en la API de GitHub. Revisa tu conexión e intenta de nuevo.",
    };
  }

  if (res.status === 404) {
    const suggested =
      opts.defaultBranch && opts.defaultBranch.trim() && opts.defaultBranch.trim() !== safeBranch
        ? opts.defaultBranch.trim()
        : undefined;
    const suggestionText = suggested ? ` ¿Quizás quisiste usar "${suggested}"?` : "";
    return {
      ok: false,
      status: 404,
      code: "branch_not_found",
      message: `La rama "${safeBranch}" no existe en ${safeRepo}.${suggestionText}`,
      ...(suggested ? { suggestedBranch: suggested } : {}),
    };
  }

  if (res.status === 401) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      message:
        "Token de GitHub inválido o expirado al verificar la rama (HTTP 401).",
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      code: "branch_error",
      message: `No se pudo validar la rama "${safeBranch}" en ${safeRepo} (HTTP ${res.status}).`,
    };
  }

  return { ok: true, branch: safeBranch };
}

export function markGitHubSessionVerified(repo: string): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.setItem(GITHUB_VERIFIED_STORAGE_KEY, repo.trim().toLowerCase());
  } catch {
    // ignore storage errors
  }
}

export function clearGitHubSessionVerified(): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.removeItem(GITHUB_VERIFIED_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function isGitHubSessionVerified(repo: string): boolean {
  if (typeof sessionStorage === "undefined") return false;
  try {
    const stored = sessionStorage.getItem(GITHUB_VERIFIED_STORAGE_KEY);
    return Boolean(stored && stored === repo.trim().toLowerCase());
  } catch {
    return false;
  }
}

function patSessionStorage(): Storage | null {
  return typeof sessionStorage === "undefined" ? null : sessionStorage;
}

/** Marca actividad legitima del PAT (guardar, verificar o usar el panel). */
export function markPatActivity(now: number = Date.now()): void {
  const storage = patSessionStorage();
  if (!storage) return;
  try {
    storage.setItem(GITHUB_PAT_LAST_ACTIVE_STORAGE_KEY, String(now));
  } catch {
    // ignore storage errors
  }
}

/** Limpia el timestamp de actividad (desconexion manual o expiracion). */
export function clearPatActivity(): void {
  const storage = patSessionStorage();
  if (!storage) return;
  try {
    storage.removeItem(GITHUB_PAT_LAST_ACTIVE_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

/**
 * SEC-09: true si el PAT lleva mas de PAT_IDLE_TTL_MS sin actividad.
 * Una sesion guardada por v1.3.1 no tiene timestamp: se inicializa con
 * `now` (migracion con gracia, sin bloqueo retroactivo).
 */
export function isPatIdleExpired(now: number = Date.now()): boolean {
  const storage = patSessionStorage();
  if (!storage) return false;
  try {
    const raw = storage.getItem(GITHUB_PAT_LAST_ACTIVE_STORAGE_KEY);
    const lastActive = Number(raw);
    if (!raw || !Number.isFinite(lastActive) || lastActive <= 0) {
      storage.setItem(GITHUB_PAT_LAST_ACTIVE_STORAGE_KEY, String(now));
      return false;
    }
    // Reloj manipulado hacia el futuro (lastActive > now): tratar como corrupto
    // y reiniciar a now, para que no extienda el TTL de 2 h indefinidamente.
    if (lastActive > now) {
      storage.setItem(GITHUB_PAT_LAST_ACTIVE_STORAGE_KEY, String(now));
      return false;
    }
    return now - lastActive > PAT_IDLE_TTL_MS;
  } catch {
    return false;
  }
}

/**
 * Lee la sesion GitHub Direct de sessionStorage aplicando el TTL por
 * inactividad: si expiro, limpia PAT, marcador de verificacion y timestamp,
 * y devuelve null para que la puerta quede bloqueada.
 */
export function readVerifiedGitHubSession(now: number = Date.now()): GitHubSessionConfig | null {
  const session = readGitHubSession();
  if (!session) {
    clearPatActivity();
    return null;
  }
  if (isPatIdleExpired(now)) {
    clearGitHubSession();
    clearGitHubSessionVerified();
    clearPatActivity();
    return null;
  }
  return session;
}

/**
 * Connects and verifies a GitHub Direct session, persisting it in sessionStorage
 * ONLY if GitHub confirms permissions.push === true AND the target branch exists (200).
 */
export async function connectVerifiedGitHubSession(opts: {
  repo: string;
  branch: string;
  profile: string;
  token: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; session: GitHubSessionConfig; repo: string }
  | { ok: false; status: number; code: string; message: string; suggestedBranch?: string }
> {
  const safeRepo = validateGitHubRepo(opts.repo);
  if (!safeRepo) {
    return {
      ok: false,
      status: 400,
      code: "invalid_input",
      message: "Repositorio (owner/repo) inválido.",
    };
  }

  const rawBranch = typeof opts.branch === "string" ? opts.branch.trim() : "";
  if (rawBranch && !validateGitHubBranch(rawBranch)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_input",
      message: "Nombre de rama inválido.",
    };
  }

  const verified = await verifyGitHubRepoWriteAccess({
    repo: safeRepo,
    token: opts.token,
    fetchImpl: opts.fetchImpl,
  });

  if (!verified.ok) {
    clearGitHubSession();
    clearGitHubSessionVerified();
    return verified;
  }

  const candidateBranch = rawBranch || verified.defaultBranch || "main";
  const safeBranch = validateGitHubBranch(candidateBranch);
  if (!safeBranch) {
    clearGitHubSession();
    clearGitHubSessionVerified();
    return {
      ok: false,
      status: 400,
      code: "invalid_input",
      message: "Nombre de rama inválido.",
    };
  }

  const branchCheck = await verifyGitHubBranchExists({
    repo: verified.repo,
    branch: safeBranch,
    token: opts.token,
    defaultBranch: verified.defaultBranch,
    fetchImpl: opts.fetchImpl,
  });

  if (!branchCheck.ok) {
    clearGitHubSession();
    clearGitHubSessionVerified();
    return branchCheck;
  }

  const saved = saveGitHubSession({
    repo: verified.repo,
    branch: branchCheck.branch,
    profile: opts.profile || "starter",
    token: opts.token,
  });
  markGitHubSessionVerified(saved.repo);
  markPatActivity();
  return { ok: true, session: saved, repo: saved.repo };
}

export function disconnectGitHubAdminSession(): void {
  clearGitHubSession();
  clearGitHubSessionVerified();
  clearPatActivity();
}

/**
 * Probes /admin/api/me for a live Node or Cloudflare Pages backend session.
 * Rejects static github-direct responses and 401/403/404 responses fail-closed.
 */
export async function probeBackendSession(opts: {
  baseUrl?: string;
  mode: "cloudflare" | "node";
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true; id: string; role: string } | { ok: false; message: string }> {
  const rawBase = opts.baseUrl || "/";
  const base = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;
  const doFetch = opts.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await doFetch(`${base}admin/api/me`, { credentials: "same-origin" });
  } catch {
    return {
      ok: false,
      message:
        opts.mode === "cloudflare"
          ? "No se pudo contactar el backend de Cloudflare Pages (/admin/api/me)."
          : "No se pudo contactar el servidor del nodo privado (/admin/api/me).",
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      message:
        opts.mode === "cloudflare"
          ? `Sesión no verificada en Cloudflare Pages (HTTP ${res.status}). Inicia sesión en /admin/login o revisa Cloudflare Access.`
          : `Sesión no verificada en el nodo privado (HTTP ${res.status}). Inicia sesión en /admin/login.`,
    };
  }

  let data: Record<string, unknown> | null = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  const role =
    typeof data?.role === "string"
      ? data.role.trim()
      : typeof (data?.user as Record<string, unknown> | undefined)?.role === "string"
        ? String((data?.user as Record<string, unknown>).role).trim()
        : "";
  const id =
    typeof data?.id === "string"
      ? data.id.trim()
      : typeof (data?.user as Record<string, unknown> | undefined)?.id === "string"
        ? String((data?.user as Record<string, unknown>).id).trim()
        : "";

  if (!role || data?.mode === "github-direct") {
    return {
      ok: false,
      message:
        opts.mode === "cloudflare"
          ? "Este sitio corre en modo estático sin backend Cloudflare Pages + D1 activo. Usa el modo GitHub."
          : "Este sitio corre en modo estático sin servidor de nodo privado activo. Usa el modo GitHub.",
    };
  }

  return { ok: true, id, role };
}

/**
 * Resolves the active verified admin session across Node, Cloudflare, or GitHub Direct.
 * Returns null if no verified session exists (keeping the Auth Gate locked).
 */
export async function resolveVerifiedAdminSession(opts: {
  runtimeData: Record<string, unknown> | null;
  hostname?: string;
  githubSession?: GitHubSessionConfig | null;
  verifyGitHub?: typeof verifyGitHubRepoWriteAccess;
}): Promise<VerifiedAdminSession | null> {
  const data = opts.runtimeData;
  const role =
    typeof data?.role === "string"
      ? data.role.trim()
      : typeof (data?.user as Record<string, unknown> | undefined)?.role === "string"
        ? String((data?.user as Record<string, unknown>).role).trim()
        : "";
  if (role && data?.mode !== "github-direct") {
    const id =
      typeof data?.id === "string"
        ? data.id.trim()
        : typeof (data?.user as Record<string, unknown> | undefined)?.id === "string"
          ? String((data?.user as Record<string, unknown>).id).trim()
          : "";
    const isCf = (opts.hostname || "").trim().toLowerCase().endsWith(".pages.dev");
    return { kind: isCf ? "cloudflare" : "node", id, role };
  }

  // SEC-09: al leer de storage se aplica el TTL por inactividad (2 h); una
  // sesion inyectada explicitamente por el caller (tests/wiring) se respeta.
  const gh = opts.githubSession !== undefined ? opts.githubSession : readVerifiedGitHubSession();
  if (!gh) return null;

  if (isGitHubSessionVerified(gh.repo)) {
    markPatActivity();
    return { kind: "github", repo: gh.repo, branch: gh.branch, profile: gh.profile };
  }

  const verify = opts.verifyGitHub ?? verifyGitHubRepoWriteAccess;
  const check = await verify({ repo: gh.repo, token: gh.token });
  if (!check.ok) {
    disconnectGitHubAdminSession();
    return null;
  }
  markGitHubSessionVerified(gh.repo);
  markPatActivity();
  return { kind: "github", repo: gh.repo, branch: gh.branch, profile: gh.profile };
}
