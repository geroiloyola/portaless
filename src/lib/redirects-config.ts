// v0.10.0 (Fase 1A — E4): Redirect manager declarativo.
//
// Fuente declarativa editable por el dueño del sitio: src/config/redirects.json
// (userOwnedPaths). Formato:
//   { "redirects": [ { "from": "/old-path/", "to": "/new-path/", "code": 301 } ] }
// `code` es opcional (301 por defecto); permitidos 301, 302, 307, 308.
//
// Carga OPCIONAL (compatible con satélites donde el archivo aun no exista):
//   - Build de Astro / Vite: import.meta.glob(..., { eager: true }) con
//     fallback seguro (nunca un import estatico literal que rompa UNRESOLVED_IMPORT).
//   - Modo Nodo (self-host): lectura por fs desde cwd (override con
//     PORTALESS_REDIRECTS_CONFIG). En Cloudflare Pages el fs no existe: la
//     capa equivalente es el archivo _redirects generado por
//     scripts/generate-redirects-file.mjs.
//
// Validacion estricta (fail-closed):
//   - from y to: rutas relativas seguras (empiezan con "/"), sin esquemas,
//     sin "//", sin traversal "..", sin query/hash en from.
//   - to SIEMPRE relativo: bloqueo de open redirects hacia otros origenes o
//     protocolos no-HTTP(S).
//   - Sin self-redirects, sin duplicados, sin bucles (A -> B -> A) y cadenas
//     limitadas (max 10 saltos).
//
// Doble salida:
//   - Modo Nodo: functions/_middleware.js aplica el status HTTP real.
//   - Modo Estatico: el build emite paginas meta-refresh + canonical
//     (src/pages/[...redirectFrom].astro) y dist/_redirects (Cloudflare).

export type RedirectCode = 301 | 302 | 307 | 308;

export const ALLOWED_REDIRECT_CODES: readonly RedirectCode[] = [301, 302, 307, 308];
export const MAX_REDIRECT_CHAIN_HOPS = 10;
const MAX_PATH_LEN = 512;

export interface DeclaredRedirect {
  from: string;
  to: string;
  code: RedirectCode;
}

export interface DeclaredRedirectsResult {
  /** Reglas validas, orden estable (orden de declaracion). */
  redirects: DeclaredRedirect[];
  /** Problemas detectados (cada entrada invalida se omite; fail-closed). */
  problems: string[];
}

function isSafeRedirectPath(path: unknown): path is string {
  if (typeof path !== "string" || !path) return false;
  if (path.length > MAX_PATH_LEN) return false;
  if (!path.startsWith("/")) return false;
  if (path.startsWith("//")) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return false;
  if (path.includes("..")) return false;
  if (path.includes("\\")) return false;
  if (/[\u0000-\u0020\u007f]/.test(path)) return false;
  return true;
}

function isSafeFromPath(path: unknown): path is string {
  return isSafeRedirectPath(path) && !path.includes("?") && !path.includes("#");
}

function normalizeTrailingSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/** Normaliza y valida el JSON crudo de redirects.json (por entrada, fail-closed). */
export function normalizeDeclaredRedirects(raw: unknown): DeclaredRedirectsResult {
  const problems: string[] = [];
  const redirects: DeclaredRedirect[] = [];
  if (raw === null || raw === undefined) return { redirects, problems };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { redirects, problems: ["formato invalido: se esperaba { redirects: [...] }"] };
  }
  const list = (raw as { redirects?: unknown }).redirects;
  if (list === undefined || list === null) return { redirects, problems };
  if (!Array.isArray(list)) {
    return { redirects, problems: ["formato invalido: redirects debe ser un array"] };
  }
  const seenFrom = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      problems.push(`redirects[${i}]: se esperaba un objeto { from, to, code? }`);
      continue;
    }
    const { from, to, code } = entry as { from?: unknown; to?: unknown; code?: unknown };
    if (!isSafeFromPath(from)) {
      problems.push(`redirects[${i}]: "from" debe ser una ruta relativa que empiece con "/" (sin esquema, sin "..", sin query)`);
      continue;
    }
    if (!isSafeRedirectPath(to)) {
      problems.push(`redirects[${i}]: "to" debe ser una ruta relativa que empiece con "/" (sin esquema: bloqueo de open redirect)`);
      continue;
    }
    const resolvedCode =
      code === undefined ? 301 : code;
    if (typeof resolvedCode !== "number" || !(ALLOWED_REDIRECT_CODES as readonly number[]).includes(resolvedCode)) {
      problems.push(`redirects[${i}]: codigo ${String(code)} invalido (permitidos: 301, 302, 307, 308)`);
      continue;
    }
    const normFrom = normalizeTrailingSlash(from);
    if (normFrom === normalizeTrailingSlash(to)) {
      problems.push(`redirects[${i}]: self-redirect (${from} -> ${to})`);
      continue;
    }
    if (seenFrom.has(normFrom)) {
      problems.push(`redirects[${i}]: "from" duplicado (${from})`);
      continue;
    }
    seenFrom.add(normFrom);
    // `to` se conserva EXACTO como se declaro (validado seguro); el trailing
    // slash solo se normaliza para matching y deduplicacion.
    redirects.push({ from: normFrom, to, code: resolvedCode as RedirectCode });
  }
  const loopProblems = detectRedirectLoops(redirects);
  problems.push(...loopProblems.problems);
  return { redirects: loopProblems.redirects, problems };
}

/**
 * Deteccion de bucles y cadenas largas: recorta las reglas que forman ciclos
 * o cadenas de mas de MAX_REDIRECT_CHAIN_HOPS saltos. Cada regla recortada se
 * reporta en problems (fail-closed, sin redirect silencioso).
 */
export function detectRedirectLoops(
  redirects: readonly DeclaredRedirect[],
): { redirects: DeclaredRedirect[]; problems: string[] } {
  const problems: string[] = [];
  const byFrom = new Map(redirects.map((r) => [r.from, r]));
  const removed = new Set<DeclaredRedirect>();
  for (const rule of redirects) {
    if (removed.has(rule)) continue;
    const chain: DeclaredRedirect[] = [];
    const seen = new Set<string>();
    let current: DeclaredRedirect | undefined = rule;
    while (current && !seen.has(current.from)) {
      seen.add(current.from);
      chain.push(current);
      const nextRaw = byFrom.get(normalizeTrailingSlash(current.to));
      if (!nextRaw) break;
      current = nextRaw;
      if (seen.has(current.from)) {
        // Ciclo: elimina todas las reglas del ciclo.
        for (const c of chain) removed.add(c);
        problems.push(`bucle detectado: ${chain.map((c) => c.from).join(" -> ")} -> ${current.from}`);
        break;
      }
      if (chain.length >= MAX_REDIRECT_CHAIN_HOPS) {
        for (const c of chain) removed.add(c);
        problems.push(`cadena demasiado larga (>${MAX_REDIRECT_CHAIN_HOPS} saltos) desde ${rule.from}`);
        break;
      }
    }
  }
  return { redirects: redirects.filter((r) => !removed.has(r)), problems };
}

/**
 * Resuelve una ruta contra las reglas declaradas: match exacto o tolerante a
 * trailing slash. Devuelve { to, code } o null. La query la preserva el
 * llamador (middleware).
 */
export function resolveDeclaredRedirect(
  pathname: string,
  redirects: readonly DeclaredRedirect[],
): { to: string; code: RedirectCode } | null {
  if (typeof pathname !== "string" || !pathname) return null;
  const path = pathname.split("?")[0].split("#")[0];
  const candidates = [path, normalizeTrailingSlash(path)];
  for (const candidate of candidates) {
    const rule = redirects.find((r) => r.from === candidate);
    if (rule) return { to: rule.to, code: rule.code };
  }
  return null;
}

/**
 * Carga las reglas declaradas en este entorno, de forma opcional y segura:
 *   1. import.meta.glob (Vite/Astro build; satelites sin el archivo -> vacio).
 *   2. fs (Modo Nodo self-host): PORTALESS_REDIRECTS_CONFIG o
 *      "src/config/redirects.json" relativo a cwd. Sin fs (Cloudflare) o sin
 *      archivo -> vacio; esa capa la cubre dist/_redirects.
 * Siempre cachea; los problemas se devuelven una sola vez.
 */
let declaredCache: { source: string; result: DeclaredRedirectsResult } | null = null;

export async function loadDeclaredRedirects(): Promise<DeclaredRedirectsResult> {
  // Precedencia de fuentes (la cache es por fuente; en produccion es estable):
  //   1. PORTALESS_REDIRECTS_CONFIG explicito (Modo Nodo self-host / tests).
  //   2. import.meta.glob (build de Astro / Vite; satelites sin archivo -> vacio).
  //   3. fs con la ruta por defecto "src/config/redirects.json" relativa a cwd.
  const envPath = process.env?.PORTALESS_REDIRECTS_CONFIG || "";
  const defaultPath = "src/config/redirects.json";
  const fsSource = envPath || defaultPath;
  const source = envPath || (typeof import.meta.glob === "function" ? "glob" : fsSource);
  if (declaredCache && declaredCache.source === source) {
    return declaredCache.result;
  }
  let raw: unknown = null;
  if (envPath) {
    try {
      const { readFile } = await import("node:fs/promises");
      raw = JSON.parse(await readFile(envPath, "utf8"));
    } catch {
      raw = null;
    }
  }
  if (raw === null && typeof import.meta.glob === "function") {
    try {
      const modules = import.meta.glob("../config/redirects.json", { eager: true }) as Record<
        string,
        { default?: unknown }
      >;
      const entry = Object.values(modules)[0];
      raw = entry && typeof entry === "object" && "default" in entry ? entry.default : entry;
    } catch {
      raw = null;
    }
  }
  if (raw === null || raw === undefined) {
    try {
      const { readFile } = await import("node:fs/promises");
      const text = await readFile(fsSource, "utf8");
      raw = JSON.parse(text);
    } catch {
      raw = null;
    }
  }
  declaredCache = { source, result: normalizeDeclaredRedirects(raw) };
  return declaredCache.result;
}

/** Reset de cache (tests). */
export function resetDeclaredRedirectsCache(): void {
  declaredCache = null;
}
