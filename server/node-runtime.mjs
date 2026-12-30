import { createServer } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import { createReadStream, existsSync, readdirSync } from "node:fs";
import { stat as fsStat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createSafeFetcher } from "@verared/apw/federation";
import { withSecurityHeaders } from "../functions/_shared/security-headers.js";
import { assertNativeDepsForNodeMode, hasActivePlugins } from "./native-deps-guard.mjs";

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8" };

// APW v1.2 (B8): IP del cliente en self-host. El runtime descarta cualquier
// header de IP que mande el cliente (se podria falsificar) y escribe
// CLIENT_IP_HEADER con la IP calculada. getClientIp()
// (packages/trust-layer/src/net/client-ip.ts) lo lee solo cuando
// env.__PORTALESS_RUNTIME === "node".
export const CLIENT_IP_HEADER = "x-portaless-client-ip";
export const REQUEST_PROTO_HEADER = "x-portaless-request-proto";
const SPOOFABLE_HEADERS = new Set([
  "cf-connecting-ip",
  "true-client-ip",
  CLIENT_IP_HEADER,
  "x-forwarded-proto",
  REQUEST_PROTO_HEADER,
]);

function normalizeIp(ip) { if (!ip) return ""; const value = String(ip).trim(); return value.startsWith("::ffff:") ? value.slice(7) : value; }
export function parseTrustedProxies(value) { return String(value || "").split(",").map(normalizeIp).filter(Boolean); }

// X-Forwarded-For solo cuenta si la conexion viene de un proxy confiable
// (coincidencia exacta de IP, sin rangos). Se recorre de derecha a
// izquierda salteando proxies confiables: la primera IP no confiable es el
// cliente. Sin proxies configurados, siempre la IP del socket.
export function resolveClientIp(socketIp, forwardedFor, trustedProxies = []) {
  const remote = normalizeIp(socketIp);
  if (!remote) return null;
  if (!trustedProxies.length || !trustedProxies.includes(remote)) return remote;
  const chain = String(forwardedFor || "").split(",").map(normalizeIp).filter(Boolean);
  for (let i = chain.length - 1; i >= 0; i--) { if (!trustedProxies.includes(chain[i])) return chain[i]; }
  return remote;
}

function protocolFromPublicUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol === "https:") return "https";
    if (url.protocol === "http:") return "http";
  } catch { /* sin URL publica valida */ }
  return null;
}

// X-Forwarded-Proto solo cuenta si la conexion viene de un proxy confiable
// (misma regla exacta que X-Forwarded-For). PORTALESS_PUBLIC_URL https manda:
// un tunel TLS puede llegar al runtime como http y la cookie igual debe ser
// Secure. El header crudo del cliente nunca se propaga al handler.
export function resolveRequestProtocol(socketIp, forwardedProto, trustedProxies = [], publicUrl = "") {
  const publicProtocol = protocolFromPublicUrl(publicUrl);
  if (publicProtocol === "https") return "https";
  const remote = normalizeIp(socketIp);
  if (trustedProxies.length && trustedProxies.includes(remote)) {
    const proto = String(forwardedProto || "").split(",")[0].trim().toLowerCase();
    if (proto === "https" || proto === "http") return proto;
  }
  return publicProtocol || "http";
}

// B5: el safe-fetcher resuelve y valida una IP; este transporte se conecta a
// ESA IP (lookup pinneado) manteniendo el hostname para Host/SNI. Sin esto,
// `fetch` volveria a resolver y un DNS rebinding entre ambas resoluciones
// podria saltarse la validacion.
export function createPinnedFetch(requestImpl = httpsRequest) {
  return (url, init = {}, address) => new Promise((resolvePromise, reject) => {
    if (!address) {
      reject(new Error("missing_pinned_address"));
      return;
    }
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error("invalid_url"));
      return;
    }
    if (parsed.protocol !== "https:") {
      reject(new Error("invalid_url"));
      return;
    }

    const headers = Object.fromEntries(new Headers(init.headers || {}).entries());
    const req = requestImpl(parsed, {
      method: init.method || "GET",
      headers,
      signal: init.signal,
      // Keep certificate identity tied to the URL, never to the pinned IP.
      servername: isIP(parsed.hostname.replace(/^\[|\]$/g, "")) ? undefined : parsed.hostname,
      rejectUnauthorized: true,
      checkServerIdentity: (_servername, cert) => checkServerIdentity(parsed.hostname.replace(/^\[|\]$/g, ""), cert),
      lookup: (_hostname, _options, callback) => {
        const family = address.includes(":") ? 6 : 4;
        if (_options?.all) callback(null, [{ address, family }]);
        else callback(null, address, family);
      },
    }, (res) => {
      const status = res.statusCode || 502;
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (Array.isArray(value)) value.forEach((item) => responseHeaders.append(key, item));
        else if (value !== undefined) responseHeaders.set(key, value);
      }
      // 3xx/4xx/5xx: el safe-fetcher solo necesita status y Location; no se
      // deja un body abierto ni se bufferiza para descartarlo.
      if (status < 200 || status >= 300) {
        res.resume();
        resolvePromise(new Response(null, { status, headers: responseHeaders }));
        return;
      }
      resolvePromise(new Response(Readable.toWeb(res), { status, headers: responseHeaders }));
    });
    req.on("error", reject);
    if (init.body !== undefined && init.body !== null) {
      if (typeof init.body === "string" || init.body instanceof Uint8Array) {
        req.write(init.body);
      } else if (ArrayBuffer.isView(init.body)) {
        req.write(new Uint8Array(init.body.buffer, init.body.byteOffset, init.body.byteLength));
      } else {
        req.write(String(init.body));
      }
    }
    req.end();
  });
}

export function isBlockedResolvedIp(rawIp) {
  if (typeof rawIp !== "string") return true;
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (!ip) return true;

  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(mapped)) {
      return isBlockedResolvedIp(mapped);
    }
    const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      return isBlockedResolvedIp(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
    }
    return true;
  }

  const ipv4Match = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b, c, d] = ipv4Match.slice(1).map(Number);
    if ([a, b, c, d].some((n) => n < 0 || n > 255)) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0 && c === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }

  // IPv6 private / loopback / link-local / multicast / unspecified
  if (ip === "::" || ip === "::1") return true;
  if (/^(fc|fd)[0-9a-f]{2}:/.test(ip)) return true;
  if (/^fe[89ab][0-9a-f]:/.test(ip)) return true;
  if (/^ff[0-9a-f]{2}:/.test(ip)) return true;
  return false;
}

// F2 (Node runtime): resolves DNS before connecting, rejects any private/loopback/
// link-local A/AAAA record, and pins the connection to the validated IP to prevent
// DNS rebinding. (Cloudflare Workers cannot pin DNS manually; Cloudflare's edge
// network blocks private/RFC1918/loopback IPs at the platform layer.)
export function createNodeSsrfFetch(
  lookupFn = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address),
  pinnedFetch = createPinnedFetch(),
) {
  return async (input, init = {}) => {
    const rawUrl = typeof Request !== "undefined" && input instanceof Request ? input.url : String(input);
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error("ssrf_invalid_url");
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      throw new Error("ssrf_blocked_protocol");
    }
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
    if (!hostname) throw new Error("ssrf_invalid_host");

    const addresses = isIP(hostname) ? [hostname] : await lookupFn(hostname);
    if (!Array.isArray(addresses) || addresses.length === 0) {
      throw new Error("ssrf_dns_empty");
    }
    for (const addr of addresses) {
      if (isBlockedResolvedIp(addr)) {
        throw new Error(`ssrf_blocked_ip:${addr}`);
      }
    }
    return pinnedFetch(parsed.toString(), init, addresses[0]);
  };
}

function walk(dir) { if (!existsSync(dir)) return []; return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => { const path = join(dir, entry.name); return entry.isDirectory() ? walk(path) : [path]; }); }
function escapeRegex(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
function routeFromFile(functionsDir, file) { const relativePath = relative(functionsDir, file).split(sep); const last = relativePath.pop(); const stem = last.replace(/\.js$/, ""); if (stem !== "index") relativePath.push(stem); const segments = relativePath.filter(Boolean); const keys = []; const pattern = "^/" + segments.map((segment) => { const match = segment.match(/^\[([^/]+)\]$/); if (match) { keys.push(match[1]); return "([^/]+)"; } return escapeRegex(segment); }).join("/") + "/?$"; return { pathname: "/" + segments.join("/"), keys, matcher: new RegExp(pattern) }; }
function middlewarePrefix(functionsDir, file) { const parts = relative(functionsDir, file).split(sep); parts.pop(); return "/" + parts.filter(Boolean).join("/"); }
function isPrefix(pathname, prefix) { return prefix === "/" || pathname === prefix || pathname.startsWith(prefix + "/"); }
function methodHandler(module, method) { const suffix = method[0] + method.slice(1).toLowerCase(); return module[`onRequest${suffix}`] || module.onRequest || null; }
export function requestFromNode(req, trustedProxies = [], env = {}) { const protocol = resolveRequestProtocol(req.socket?.remoteAddress, req.headers["x-forwarded-proto"], trustedProxies, env.PORTALESS_PUBLIC_URL); const origin = `${protocol}://${req.headers.host || "localhost"}`; const headers = new Headers(); for (const [key, value] of Object.entries(req.headers)) { if (SPOOFABLE_HEADERS.has(key.toLowerCase())) continue; if (Array.isArray(value)) value.forEach((item) => headers.append(key, item)); else if (value !== undefined) headers.set(key, value); } const clientIp = resolveClientIp(req.socket?.remoteAddress, req.headers["x-forwarded-for"], trustedProxies); if (clientIp) headers.set(CLIENT_IP_HEADER, clientIp); headers.set(REQUEST_PROTO_HEADER, protocol); const hasBody = !["GET", "HEAD"].includes(req.method || "GET"); return new Request(new URL(req.url || "/", origin), { method: req.method, headers, body: hasBody ? Readable.toWeb(req) : undefined, duplex: hasBody ? "half" : undefined }); }
async function sendNodeResponse(rawResponse, res, request) { const response = withSecurityHeaders(rawResponse, request); res.statusCode = response.status; res.statusMessage = response.statusText || res.statusMessage; for (const [key, value] of response.headers) res.setHeader(key, value); const setCookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : []; if (setCookies.length) res.setHeader("set-cookie", setCookies); if (!response.body) return res.end(); try { await pipeline(Readable.fromWeb(response.body), res); } catch { if (!res.destroyed) res.destroy(); } }
// Paridad con Cloudflare Pages: si una Function no exporta handler para el metodo,
// Pages continua hacia los assets estaticos. Solo se cae al estatico si el archivo
// existe de verdad (no el fallback 404.html).
async function fileStat(path) { try { return await fsStat(path); } catch { return null; } }
async function staticFileExists(staticDir, pathname) { let decoded; try { decoded = decodeURIComponent(pathname); } catch { return false; } const root = resolve(staticDir); const candidate = resolve(staticDir, "." + decoded); if (candidate !== root && !candidate.startsWith(root + sep)) return false; const info = await fileStat(candidate); if (!info) return false; if (info.isFile()) return true; if (!info.isDirectory()) return false; return Boolean(await fileStat(join(candidate, "index.html"))); }
// La pagina 404.html de Astro se sirve con status 404 (igual que Cloudflare Pages), no 200.
async function staticResponse(staticDir, pathname) { let decoded; try { decoded = decodeURIComponent(pathname); } catch { return new Response("Bad Request", { status: 400 }); } const candidate = resolve(staticDir, "." + decoded); const root = resolve(staticDir); if (candidate !== root && !candidate.startsWith(root + sep)) return new Response("Forbidden", { status: 403 }); const candidateInfo = await fileStat(candidate); const file = candidateInfo?.isDirectory() ? join(candidate, "index.html") : candidate; const fileInfo = await fileStat(file); const isNotFoundPage = !fileInfo && !decoded.includes("."); const fallback = isNotFoundPage ? join(root, "404.html") : file; const fallbackInfo = await fileStat(fallback); if (!fallbackInfo?.isFile()) return new Response("Not Found", { status: 404 }); const extension = fallback.slice(fallback.lastIndexOf(".")); return new Response(Readable.toWeb(createReadStream(fallback)), { status: isNotFoundPage ? 404 : 200, headers: { "content-type": MIME[extension] || "application/octet-stream" } }); }

// PR H: binding env.ASSETS, equivalente al de Cloudflare Pages. Sin esto,
// loadContentPolicy(origin, env.ASSETS) en functions/_middleware.js no tenia
// como leer /.well-known/portaless-content-policy.json en self-host y caia
// siempre en la politica por defecto: el manifiesto del dueno se ignoraba.
// Solo GET/HEAD, igual que los estaticos; misma proteccion contra traversal
// que staticResponse().
export function createAssetsBinding(staticDir) {
  return {
    async fetch(input, init) {
      const isRequest = typeof Request !== "undefined" && input instanceof Request;
      const url = new URL(isRequest ? input.url : String(input), "http://localhost");
      const method = String(init?.method || (isRequest ? input.method : "GET")).toUpperCase();
      if (method !== "GET" && method !== "HEAD") return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD" } });
      return staticResponse(staticDir, url.pathname);
    },
  };
}

// Se expone con un Proxy para no mutar process.env (sus valores son siempre
// strings) y para que el resto de las variables se siga leyendo en vivo.
// Si la plataforma ya trae su propio ASSETS, se respeta. APW v1.2: marca el
// runtime y expone lookup DNS solo al self-host para guards anti-SSRF.
function withRuntimeBindings(env, assets, directoryFetcher, ssrfFetch) {
  const dnsLookupAll = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((address) => address.address);
  return new Proxy(env, {
    get: (target, key, receiver) => {
      if (key === "__PORTALESS_RUNTIME") return "node";
      if (key === "__PORTALESS_DNS_LOOKUP") return dnsLookupAll;
      if (key === "__PORTALESS_DIRECTORY_FETCHER") return directoryFetcher;
      if (key === "__PORTALESS_SSRF_FETCH") return target.__PORTALESS_SSRF_FETCH || ssrfFetch;
      if (key === "__webmentionFetch") return target.__webmentionFetch || ssrfFetch;
      if (key === "__federationFetch") return target.__federationFetch || ssrfFetch;
      if (key === "__witnessFetch") return target.__witnessFetch || ssrfFetch;
      if (key === "__applinsFetch") return target.__applinsFetch || ssrfFetch;
      if (key === "__webhookFetch") return target.__webhookFetch || ssrfFetch;
      if (key === "__apFetch") return target.__apFetch || ssrfFetch;
      if (key === "ASSETS") return target.ASSETS || assets;
      return Reflect.get(target, key, receiver);
    },
    has: (target, key) =>
      key === "ASSETS" ||
      key === "__PORTALESS_RUNTIME" ||
      key === "__PORTALESS_DNS_LOOKUP" ||
      key === "__PORTALESS_DIRECTORY_FETCHER" ||
      key === "__PORTALESS_SSRF_FETCH" ||
      key === "__webmentionFetch" ||
      key === "__federationFetch" ||
      key === "__witnessFetch" ||
      key === "__applinsFetch" ||
      key === "__webhookFetch" ||
      key === "__apFetch" ||
      Reflect.has(target, key),
  });
}

export async function createSelfHostServer(options = {}) {
  const rootDir = resolve(options.rootDir || process.cwd()); const functionsDir = resolve(options.functionsDir || join(rootDir, "functions")); const staticDir = resolve(options.staticDir || join(rootDir, "dist")); const env = options.env || process.env;
  const dnsLookupAll = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((address) => address.address);
  const pinnedFetch = createPinnedFetch();
  const directoryFetcher = createSafeFetcher({
    lookup: dnsLookupAll,
    fetchPinned: pinnedFetch,
  });
  const ssrfFetch = createNodeSsrfFetch(dnsLookupAll, pinnedFetch);
  const runtimeEnv = withRuntimeBindings(env, createAssetsBinding(staticDir), directoryFetcher, ssrfFetch);
  const trustedProxies = parseTrustedProxies(env.PORTALESS_TRUSTED_PROXIES);
  const sourceFiles = walk(functionsDir).filter((file) => file.endsWith(".js"));
  const handlers = sourceFiles.filter((file) => !file.endsWith(`${sep}_middleware.js`)).map((file) => ({ file, ...routeFromFile(functionsDir, file) }));
  const middlewares = sourceFiles.filter((file) => file.endsWith(`${sep}_middleware.js`) || file.endsWith("/_middleware.js")).map((file) => ({ file, prefix: middlewarePrefix(functionsDir, file) })).sort((a, b) => a.prefix.length - b.prefix.length);
  const modules = new Map(); const load = async (file) => { if (!modules.has(file)) modules.set(file, import(pathToFileURL(file).href)); return modules.get(file); };
  // El dispatch usa UN SOLO objeto context por peticion (semantica de
// Cloudflare Pages): los middlewares pueden mutar c.data.x o reasignar
// c.data = {...} y el handler ve el resultado. Antes cada middleware
// recibia un literal nuevo, la reasignacion del admin middleware
// (context.data = { user }) se perdia y TODOS los endpoints
// autenticados de /admin/* devolvian 401 en self-host.
const maxConcurrentRequests = Number(env.PORTALESS_MAX_CONCURRENT_REQUESTS || 64);
let activeRequests = 0;
return createServer(async (req, res) => {
  if (Number.isInteger(maxConcurrentRequests) && maxConcurrentRequests > 0 && activeRequests >= maxConcurrentRequests) {
    return await sendNodeResponse(Response.json({ error: "server_busy" }, { status: 503, headers: { "retry-after": "1" } }), res);
  }
  activeRequests += 1;
  let request;
  try { request = requestFromNode(req, trustedProxies, env); const url = new URL(request.url); if (url.pathname === "/healthz") return await sendNodeResponse(Response.json({ ok: true, runtime: "portaless-node", sqlite: Boolean(env.PORTALESS_SQLITE_PATH) }, { headers: { "cache-control": "no-store" } }), res, request); const route = handlers.find((entry) => entry.matcher.test(url.pathname)); const activeMiddleware = middlewares.filter((entry) => isPrefix(url.pathname, entry.prefix)); const data = {}; const params = {}; if (route) { const match = url.pathname.match(route.matcher); route.keys.forEach((key, index) => { params[key] = decodeURIComponent(match[index + 1]); }); } const context = { request, env: runtimeEnv, params, data, next: null }; const finish = async () => { context.next = () => staticResponse(staticDir, url.pathname); if (!route) return context.next(); const module = await load(route.file); const handler = methodHandler(module, request.method); if (!handler) { if (await staticFileExists(staticDir, url.pathname)) return staticResponse(staticDir, url.pathname); const allowed = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].filter((method) => methodHandler(module, method)); return new Response("Method Not Allowed", { status: 405, headers: { allow: allowed.join(", ") } }); } return handler(context); }; let middlewareIndex = 0; context.next = async () => { if (middlewareIndex >= activeMiddleware.length) return finish(); const entry = activeMiddleware[middlewareIndex++]; const module = await load(entry.file); if (typeof module.onRequest !== "function") throw new Error(`Middleware sin onRequest: ${entry.file}`); return module.onRequest(context); }; return await sendNodeResponse(await context.next(), res, request); } catch (error) { console.error("[Portaless Node Runtime]", error); return await sendNodeResponse(Response.json({ error: "internal_server_error" }, { status: 500 }), res, request); } finally { activeRequests -= 1; } });
}
export function validatePublicUrl(value) { const raw = String(value || "").trim(); if (!raw) return null; try { const url = new URL(raw); if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return null; return url.origin; } catch { return null; } }
// M-18 (v2.3.4): better-sqlite3 e isolated-vm son optionalDependencies; el Modo Nodo
// las exige — si faltan (npm ci --omit=optional) abortamos fail-closed con mensaje claro
// antes de escuchar. Si PORTALESS_TCJ_BUNDLE_JSON está definida, carga la tabla TCJ
// temporal firmada (import dinámico: la cadena PQC/.ts solo se paga cuando se usa).
export async function startSelfHostServer(options = {}) { const env = options.env || process.env; if (!env.PORTALESS_SQLITE_PATH) throw new Error("PORTALESS_SQLITE_PATH es obligatoria para iniciar Portaless self-hosted."); if (!validatePublicUrl(env.PORTALESS_PUBLIC_URL)) throw new Error("PORTALESS_PUBLIC_URL es obligatoria y debe ser una URL http(s) valida para iniciar Portaless self-hosted."); const rootDir = resolve(options.rootDir || process.cwd()); await assertNativeDepsForNodeMode({ requireIsolatedVm: hasActivePlugins(rootDir, env) }); if (env.PORTALESS_TCJ_BUNDLE_JSON) { const { loadTcjBundleFromEnv } = await import("../functions/_shared/provenance-pqc.js"); await loadTcjBundleFromEnv(env); } const server = await createSelfHostServer(options); const port = Number(env.PORT || 3000); const host = env.HOST || "0.0.0.0"; await new Promise((ok, fail) => { server.once("error", fail); server.listen(port, host, ok); }); console.log(`Portaless self-hosted escuchando en http://${host}:${port} (publico: ${validatePublicUrl(env.PORTALESS_PUBLIC_URL)})`); return server; }
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) startSelfHostServer().catch((error) => { console.error("No se pudo iniciar Portaless:", error.message); process.exit(1); });
