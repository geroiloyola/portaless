// Puente `network:fetch` endurecido del sandbox de plugins (SEC-01).
//
// Este modulo es PURO a proposito: no importa `isolated-vm` ni ningun
// binding nativo, para que sus tests unitarios corran en cualquier Node
// (el binding nativo de isolated-vm solo existe en el runtime del CI).
// Tampoco importa functions/_shared/url-guard.js: las fronteras de
// arquitectura (npm run check:boundaries) prohiben que un paquete L3
// (packages/plugin-sandbox) importe codigo L5 (functions/), asi que los
// rangos IP bloqueados se reimplementan aqui de forma autocontenida con
// los mismos criterios que esa guarda compartida.
//
// Reglas fail-closed de safeSandboxFetch(urlStr, rawOpts, policy):
//   - Solo https: (rechaza http:, file:, data:, credenciales user:pass@
//     embebidas y URLs malformadas).
//   - El host (con puerto, normalizado) debe estar en allowedHosts Y no
//     puede ser localhost, una IP literal privada/loopback/link-local/
//     CGNAT/ULA/multicast/IPv4-mapped, ni un hostname interno sin punto.
//     El chequeo de IP bloqueada aplica aunque el host estuviera en la
//     allowlist del manifiesto.
//   - Las opciones del plugin se sanitizan con lista blanca: method,
//     headers (objeto plano string->string, sin cabeceras peligrosas y
//     rechazando claves/valores con CR/LF) y body (solo string, solo con
//     metodos con cuerpo, <= 256 KiB). Cualquier otro campo (redirect,
//     signal, credentials, dispatcher...) se ignora: el fetch real
//     siempre usa redirect: "manual".
//   - Las redirecciones 3xx se siguen manualmente (max 3 saltos). Cada
//     salto resuelve Location respecto a la URL actual y revalida https:,
//     allowedHosts y rangos bloqueados; el cuerpo de la respuesta 3xx
//     intermedia se cancela para no retener el socket. En 303 o cambio de
//     host se limpia el body y las cabeceras sensibles (authorization,
//     cookie).
//   - Timeout global con AbortSignal.timeout (default 8000 ms) que cubre
//     todo el ciclo de redirecciones y lectura, y tope duro de bytes de
//     respuesta (default 1 MiB) leido en streaming con getReader():
//     nunca se llama res.text() sin limite.

export const DEFAULT_FETCH_TIMEOUT_MS = 8000;
export const DEFAULT_MAX_RESPONSE_BYTES = 1024 * 1024; // 1 MiB
export const DEFAULT_MAX_REDIRECTS = 3;
export const DEFAULT_MAX_BODY_BYTES = 256 * 1024; // 256 KiB
export const MAX_SAFE_URL_LENGTH = 2048;

export class SandboxFetchError extends Error {
  readonly code = "sandbox_fetch_denied";
  constructor(readonly reason: string, message?: string) {
    super(message ?? `network:fetch rechazado (${reason})`);
    this.name = "SandboxFetchError";
  }
}

export interface SandboxFetchPolicy {
  /** Hosts permitidos (con puerto si aplica), p.ej. los del manifiesto. */
  allowedHosts: Iterable<string>;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxRedirects?: number;
  maxBodyBytes?: number;
  /** Fetcher inyectable (tests); default: globalThis.fetch. */
  fetchImpl?: typeof fetch;
  /** Senal externa de cancelacion (p. ej. fin o timeout de script.run). */
  signal?: AbortSignal;
  /** Callback para violaciones de política (telemetria deniedCapabilityAttempts). */
  onPolicyViolation?: (reason: string) => void;
}

/** Razones que cuentan como violacion de política (no como fallo de red). */
const POLICY_REASONS = new Set([
  "invalid_url",
  "url_too_long",
  "insecure_scheme",
  "url_has_credentials",
  "missing_host",
  "host_not_allowed",
  "private_address",
  "internal_hostname",
  "invalid_options",
  "method_not_allowed",
  "invalid_header",
  "body_must_be_string",
  "body_not_allowed_for_method",
  "body_too_large",
  "redirect_limit_exceeded",
  "invalid_redirect_location",
]);

function deny(policy: SandboxFetchPolicy, reason: string, message?: string): SandboxFetchError {
  if (POLICY_REASONS.has(reason)) policy.onPolicyViolation?.(reason);
  return new SandboxFetchError(reason, message);
}

// ---------------------------------------------------------------------------
// Anti-SSRF: rangos IP y hostnames bloqueados (mismos criterios que
// functions/_shared/url-guard.js, reimplementados aqui porque las
// fronteras de paquetes prohiben importar L5 desde un paquete L3).
// ---------------------------------------------------------------------------

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".localdomain", ".internal", ".home.arpa", ".invalid"];

/** Rangos IPv4 prohibidos como [red, bits]. */
const BLOCKED_IPV4_RANGES: Array<[string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function ipv4ToInt(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

function inIpv4Range(value: number, base: string, bits: number): boolean {
  const baseValue = ipv4ToInt(base);
  if (baseValue === null) return false;
  const size = 2 ** (32 - bits);
  const start = Math.floor(baseValue / size) * size;
  return value >= start && value < start + size;
}

export function isBlockedIpv4(address: string): boolean {
  const value = ipv4ToInt(address);
  if (value === null) return false;
  return BLOCKED_IPV4_RANGES.some(([base, bits]) => inIpv4Range(value, base, bits));
}

/** Expande una IPv6 a sus 8 grupos de 16 bits (forma comprimida, IPv4 embebido y corchetes). */
function parseIpv6(address: string): number[] | null {
  let text = String(address ?? "")
    .toLowerCase()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split("%")[0]!;
  if (!text.includes(":")) return null;
  const embedded = text.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (embedded) {
    const value = ipv4ToInt(embedded[2]!);
    if (value === null) return null;
    text = `${embedded[1]}${(value >>> 16).toString(16)}:${(value & 0xffff).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0]!.split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1]!.split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(missing).fill("0"), ...tail];
  if (groups.length !== 8) return null;
  const values: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    values.push(Number.parseInt(group, 16));
  }
  return values;
}

function ipv4FromGroups(high: number, low: number): string {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

export function isBlockedIpv6(address: string): boolean {
  const groups = parseIpv6(address);
  if (!groups) return false;
  const first = groups[0]!;

  // ::ffff:0:0/96 (IPv4-mapped): manda el IPv4 embebido.
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return isBlockedIpv4(ipv4FromGroups(groups[6]!, groups[7]!));
  }
  // ::/96 (IPv4-compatible; cubre tambien :: y ::1).
  if (groups.slice(0, 6).every((g) => g === 0)) {
    return isBlockedIpv4(ipv4FromGroups(groups[6]!, groups[7]!));
  }
  // NAT64: 64:ff9b::/96 y 64:ff9b:1::/48 traducen a IPv4.
  if (first === 0x64 && groups[1] === 0xff9b) {
    if (groups[2] === 0x1) return true;
    if (groups.slice(2, 6).every((g) => g === 0)) {
      return isBlockedIpv4(ipv4FromGroups(groups[6]!, groups[7]!));
    }
  }
  // fc00::/7 (ULA) y fe80::/10 (link-local).
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  // ff00::/8 multicast.
  if ((first & 0xff00) === 0xff00) return true;
  return false;
}

export function isIpLiteral(hostname: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":");
}

/** Minusculas y sin puntos finales (`https://localhost./` == `https://localhost/`). */
function normalizeHost(host: string): string {
  return String(host).toLowerCase().replace(/\.+$/, "");
}

// ---------------------------------------------------------------------------
// Validacion de destino (inicial y por cada salto de redireccion).
// ---------------------------------------------------------------------------

function assertTargetAllowed(rawUrl: string, allowedHosts: Set<string>, policy: SandboxFetchPolicy): URL {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw deny(policy, "invalid_url", "network:fetch: URL vacia o no-string");
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > MAX_SAFE_URL_LENGTH) throw deny(policy, "url_too_long");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw deny(policy, "invalid_url", "network:fetch: URL malformada");
  }
  if (url.username || url.password) throw deny(policy, "url_has_credentials");
  if (url.protocol !== "https:") {
    throw deny(policy, "insecure_scheme", `network:fetch: esquema no permitido (solo https:)`);
  }
  if (!url.hostname) throw deny(policy, "missing_host");

  // Anti-SSRF primero: los rangos/hostnames bloqueados siempre ganan,
  // aunque el host estuviera (mal configurado) en allowedHosts.
  const hostname = normalizeHost(url.hostname);
  if (isIpLiteral(hostname)) {
    const blocked = hostname.includes(":") ? isBlockedIpv6(hostname) : isBlockedIpv4(hostname);
    if (blocked) throw deny(policy, "private_address", "network:fetch: IP privada/loopback/link-local bloqueada");
  } else {
    if (BLOCKED_HOSTNAMES.has(hostname)) throw deny(policy, "internal_hostname");
    if (BLOCKED_HOST_SUFFIXES.some((s) => hostname.endsWith(s))) throw deny(policy, "internal_hostname");
    // Un hostname sin punto solo puede ser un alias interno.
    if (!hostname.includes(".")) throw deny(policy, "internal_hostname");
  }

  const host = normalizeHost(url.host);
  if (!allowedHosts.has(host)) {
    throw deny(policy, "host_not_allowed", "network:fetch: host fuera de allowedHosts");
  }
  return url;
}

// ---------------------------------------------------------------------------
// Sanitizacion de opciones del plugin (lista blanca estricta).
// ---------------------------------------------------------------------------

const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);

/** Cabeceras que nunca se copian del pedido del plugin. */
const DROP_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
]);

/** Cabeceras sensibles que se limpian en 303 o cambio de host. */
const SENSITIVE_HEADERS = new Set(["authorization", "cookie", "proxy-authorization"]);

interface SanitizedRequest {
  method: string;
  headers: Record<string, string>;
  body?: string;
}

function sanitizeOptions(rawOpts: unknown, maxBodyBytes: number, policy: SandboxFetchPolicy): SanitizedRequest {
  if (rawOpts === undefined || rawOpts === null) return { method: "GET", headers: {} };
  if (typeof rawOpts !== "object" || Array.isArray(rawOpts)) {
    throw deny(policy, "invalid_options", "network:fetch: las opciones deben ser un objeto plano");
  }
  const opts = rawOpts as Record<string, unknown>;

  let method = "GET";
  if (opts.method !== undefined) {
    if (typeof opts.method !== "string") throw deny(policy, "method_not_allowed");
    method = opts.method.toUpperCase();
    if (!ALLOWED_METHODS.has(method)) {
      throw deny(policy, "method_not_allowed", `network:fetch: metodo no permitido (${method})`);
    }
  }

  const headers: Record<string, string> = {};
  if (opts.headers !== undefined && opts.headers !== null) {
    if (typeof opts.headers !== "object" || Array.isArray(opts.headers)) {
      throw deny(policy, "invalid_header", "network:fetch: headers debe ser un objeto plano string->string");
    }
    for (const [rawKey, rawValue] of Object.entries(opts.headers as Record<string, unknown>)) {
      const key = rawKey.toLowerCase();
      if (DROP_HEADERS.has(key)) continue;
      if (typeof rawValue !== "string") {
        throw deny(policy, "invalid_header", `network:fetch: cabecera '${key}' debe ser string`);
      }
      // Inyeccion de cabeceras: nunca delegar el rechazo de CR/LF al runtime.
      if (/[\r\n]/.test(key) || /[\r\n]/.test(rawValue)) {
        throw deny(policy, "invalid_header", `network:fetch: cabecera '${key}' contiene CR/LF`);
      }
      headers[key] = rawValue;
    }
  }

  let body: string | undefined;
  if (opts.body !== undefined && opts.body !== null) {
    if (typeof opts.body !== "string") {
      throw deny(policy, "body_must_be_string", "network:fetch: body debe ser string");
    }
    if (method === "GET" || method === "HEAD") {
      throw deny(policy, "body_not_allowed_for_method", `network:fetch: body no permitido con ${method}`);
    }
    const bytes = new TextEncoder().encode(opts.body).length;
    if (bytes > maxBodyBytes) {
      throw deny(policy, "body_too_large", `network:fetch: body supera ${maxBodyBytes} bytes`);
    }
    body = opts.body;
  }

  // Cualquier otro campo (redirect, signal, credentials, dispatcher,
  // mode, cache...) se ignora a propósito: el fetch real siempre usa
  // redirect: "manual" y el signal propio de timeout.
  return { method, headers, body };
}

function stripSensitiveHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!SENSITIVE_HEADERS.has(k)) out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Lectura de respuesta con tope duro en streaming.
// ---------------------------------------------------------------------------

function toFetchError(err: unknown, signal: AbortSignal): SandboxFetchError {
  if (err instanceof SandboxFetchError) return err;
  const reason = (signal as { reason?: unknown })?.reason;
  const reasonName = reason instanceof Error ? reason.name : undefined;
  if (reasonName === "TimeoutError" || (err instanceof Error && err.name === "TimeoutError")) {
    return new SandboxFetchError("timeout", "network:fetch: excedio el timeout global");
  }
  return new SandboxFetchError(
    "network_error",
    `network:fetch fallo: ${err instanceof Error ? err.message : String(err)}`
  );
}

async function readBodyCapped(
  res: Response,
  maxBytes: number,
  controller: AbortController,
  signal: AbortSignal
): Promise<string> {
  // 204/205 y respuestas sin cuerpo: string vacio limpio, sin error.
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > maxBytes) {
          controller.abort();
          try { await reader.cancel(); } catch { /* el lector ya cerro */ }
          throw new SandboxFetchError(
            "response_too_large",
            `network:fetch: la respuesta supera el tope de ${maxBytes} bytes`
          );
        }
        chunks.push(value);
      }
    }
  } catch (err) {
    if (err instanceof SandboxFetchError) throw err;
    throw toFetchError(err, signal);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(out);
}

// ---------------------------------------------------------------------------
// safeSandboxFetch: fetch del sandbox con redirect manual, timeout y tope.
// ---------------------------------------------------------------------------

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export async function safeSandboxFetch(
  urlStr: string,
  rawOpts: unknown,
  policy: SandboxFetchPolicy
): Promise<string> {
  const allowedHosts = new Set<string>(
    Array.from(policy.allowedHosts ?? [], (h) => normalizeHost(String(h)))
  );
  const timeoutMs = policy.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const maxResponseBytes = policy.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const maxRedirects = policy.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const maxBodyBytes = policy.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const doFetch: typeof fetch =
    policy.fetchImpl ?? (((...args: Parameters<typeof fetch>) => globalThis.fetch(...args)) as typeof fetch);

  let currentUrl = assertTargetAllowed(urlStr, allowedHosts, policy);
  let request = sanitizeOptions(rawOpts, maxBodyBytes, policy);

  // Un solo signal para todo el ciclo (redirecciones + lectura): timeout
  // global + abort manual por tope de bytes + senal externa de ejecucion.
  const controller = new AbortController();
  const signals: AbortSignal[] = [controller.signal, AbortSignal.timeout(timeoutMs)];
  if (policy.signal) {
    if (policy.signal.aborted) {
      throw toFetchError(policy.signal.reason ?? new Error("sandbox_fetch_aborted"), policy.signal);
    }
    signals.push(policy.signal);
  }
  const signal = typeof AbortSignal.any === "function" ? AbortSignal.any(signals) : signals[0]!;

  for (let hop = 0; ; hop++) {
    let res: Response;
    try {
      res = await doFetch(currentUrl.toString(), {
        method: request.method,
        headers: request.headers,
        body: request.body,
        redirect: "manual",
        signal,
      } as RequestInit);
    } catch (err) {
      throw toFetchError(err, signal);
    }

    const location = res.headers.get("location");
    if (REDIRECT_STATUSES.has(res.status) && location) {
      let nextUrl: URL | null = null;
      try {
        if (hop >= maxRedirects) {
          throw deny(
            policy,
            "redirect_limit_exceeded",
            `network:fetch: mas de ${maxRedirects} redirecciones seguidas`
          );
        }
        try {
          // Location relativo (/v2/data, //host/path) se resuelve contra la URL del salto.
          nextUrl = new URL(location, currentUrl);
        } catch {
          throw deny(policy, "invalid_redirect_location", "network:fetch: Location de redireccion invalido");
        }
        // Revalidacion completa del salto: https:, allowedHosts, IPs/hostnames bloqueados.
        assertTargetAllowed(nextUrl.toString(), allowedHosts, policy);
        const hostChanged = normalizeHost(nextUrl.host) !== normalizeHost(currentUrl.host);
        if (res.status === 303 || hostChanged) {
          if (res.status === 303) request = { ...request, method: "GET" };
          request = { ...request, body: undefined, headers: stripSensitiveHeaders(request.headers) };
        }
      } finally {
        // El socket de la respuesta 3xx nunca queda abierto: se drena tanto en
        // el salto legitimo como en cada rama de rechazo provocable por un
        // atacante (redirect_limit_exceeded, invalid_redirect_location,
        // assertTargetAllowed). `res.body` puede ser null: no-op sin error.
        try { await res.body?.cancel(); } catch { /* cuerpo nulo o ya cerrado */ }
      }
      currentUrl = nextUrl!;
      continue;
    }

    // Tope por Content-Length informado antes de leer nada.
    const contentLength = res.headers.get("content-length");
    if (contentLength !== null) {
      const n = Number(contentLength);
      if (Number.isFinite(n) && n > maxResponseBytes) {
        // Alineado con el camino de streaming: aborta y drena antes de lanzar.
        controller.abort();
        try { await res.body?.cancel(); } catch { /* cuerpo nulo o ya cerrado */ }
        throw new SandboxFetchError(
          "response_too_large",
          `network:fetch: Content-Length (${n}) supera el tope de ${maxResponseBytes} bytes`
        );
      }
    }

    return await readBodyCapped(res, maxResponseBytes, controller, signal);
  }
}
