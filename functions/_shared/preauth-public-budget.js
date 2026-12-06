// Pre-Auth Public Egress Budget (ADR #96 / ROADMAP "Mandatory prerequisite:
// unauthenticated-client admission and per-window egress budget" -- v0.8.0 E2).
//
// Bloque 1 (preauth-egress-guard.js) acota los egresos de RESOLUCION de
// identidad del Trust Layer. Este modulo extiende el mismo principio a la
// otra cara del ataque: el trafico NO autenticado contra endpoints publicos
// pesados (feeds/JSON), donde el costo esta en respuestas y bytes salientes,
// no en fetches de directorio.
//
//   - Presupuesto por ventana (fija) configurable por entorno:
//       respuestas por IP hasheada, respuestas globales,
//       bytes salientes por IP hasheada, bytes globales.
//   - Se cobra ANTES de que el endpoint haga trabajo (admision), y el byte
//     presupuesto se cobra con el tamano real de la respuesta cuando el
//     llamador lo conoce (post-admision, ver chargePublicEgressBytes).
//   - Los usuarios AUTENTICADOS no consumen ni quedan sujetos al cupo
//     pre-auth: su trafico ya esta post-autenticacion.
//   - Fail-closed: presupuesto agotado => 429 + Retry-After en `enforce`;
//     configuracion invalida => 503 (nunca se degrada en silencio a permitir).
//   - Telemetria estructurada sin PII: solo IP hasheada (HMAC), ruta y
//     contadores; nunca la IP cruda ni headers del cliente.

import {
  GatekeeperConfigError,
  extractTrustedClientIp,
  hashClientIp,
} from "./preauth-egress-guard.js";
import { emitGatekeeperTelemetry } from "./gatekeeper-runtime.js";

export const PUBLIC_EGRESS_MODES = Object.freeze(["off", "shadow", "enforce"]);

export const DEFAULT_PUBLIC_EGRESS_WINDOW_MS = 60_000;
export const DEFAULT_PUBLIC_EGRESS_RESPONSES_PER_IP = 240;
export const DEFAULT_PUBLIC_EGRESS_RESPONSES_GLOBAL = 6_000;
export const DEFAULT_PUBLIC_EGRESS_BYTES_PER_IP = 32 * 1024 * 1024;
export const DEFAULT_PUBLIC_EGRESS_BYTES_GLOBAL = 512 * 1024 * 1024;
const DEFAULT_MAX_BUDGET_KEYS = 20_000;

function parsePositiveInt(raw, fallback, max = Number.MAX_SAFE_INTEGER) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) return fallback;
  return n;
}

/** off | shadow | enforce. Valor desconocido => error fail-closed (503). */
export function resolvePublicEgressMode(env = {}) {
  const raw = env?.PORTALESS_PUBLIC_EGRESS_MODE;
  if (raw === undefined || raw === null || String(raw).trim() === "") return "shadow";
  const normalized = String(raw).trim().toLowerCase();
  if (!PUBLIC_EGRESS_MODES.includes(normalized)) {
    throw new GatekeeperConfigError(
      "invalid_public_egress_mode",
      `PORTALESS_PUBLIC_EGRESS_MODE invalido: "${String(raw)}". Valores validos: ${PUBLIC_EGRESS_MODES.join(", ")}.`
    );
  }
  return normalized;
}

export function resolvePublicEgressLimits(env = {}) {
  return {
    responsesPerIp: parsePositiveInt(env?.PORTALESS_PUBLIC_EGRESS_RESPONSES_PER_IP, DEFAULT_PUBLIC_EGRESS_RESPONSES_PER_IP),
    responsesGlobal: parsePositiveInt(env?.PORTALESS_PUBLIC_EGRESS_RESPONSES_GLOBAL, DEFAULT_PUBLIC_EGRESS_RESPONSES_GLOBAL),
    bytesPerIp: parsePositiveInt(env?.PORTALESS_PUBLIC_EGRESS_BYTES_PER_IP, DEFAULT_PUBLIC_EGRESS_BYTES_PER_IP),
    bytesGlobal: parsePositiveInt(env?.PORTALESS_PUBLIC_EGRESS_BYTES_GLOBAL, DEFAULT_PUBLIC_EGRESS_BYTES_GLOBAL),
    windowMs: parsePositiveInt(env?.PORTALESS_PUBLIC_EGRESS_WINDOW_MS, DEFAULT_PUBLIC_EGRESS_WINDOW_MS, 3_600_000),
  };
}

/**
 * Endpoints publicos pesados: datos generados por request (feeds/JSON/indices).
 * Matching exacto o por prefijo de archivo conocido; nunca captura rutas de
 * admin ni paginas HTML estaticas.
 */
const HEAVY_PUBLIC_DATA_ROUTES = Object.freeze([
  "/explore.json",
  "/publications.json",
  "/search-index.json",
  "/rss.xml",
  "/atom.xml",
  "/sitemap.xml",
  "/feed.json",
]);

export function isHeavyPublicDataRoute(pathname) {
  if (typeof pathname !== "string") return false;
  const clean = pathname.split("?")[0];
  return HEAVY_PUBLIC_DATA_ROUTES.includes(clean);
}

/**
 * Presupuesto en memoria por isolate (misma forma que el Bloque 1): ventanas
 * fijas por IP hasheada + global, respuestas y bytes. Los contadores son por
 * isolate; el limite real de lastre es el cupo global del despliegue y los
 * limites post-admision de cada endpoint (rate limits persistentes de E1).
 */
export function createPublicEgressBudgetGuard({ maxKeys = DEFAULT_MAX_BUDGET_KEYS } = {}) {
  /** @type {Map<string, { windowStart: number, responses: number, bytes: number }>} */
  const buckets = new Map();

  function pruneExpired(windowStart) {
    if (buckets.size <= maxKeys) return;
    for (const [k, entry] of buckets) {
      if (entry.windowStart < windowStart) buckets.delete(k);
    }
    while (buckets.size > maxKeys) {
      const oldest = buckets.keys().next().value;
      buckets.delete(oldest);
    }
  }

  function entryFor(key, windowStart) {
    let entry = buckets.get(key);
    if (!entry || entry.windowStart !== windowStart) {
      entry = { windowStart, responses: 0, bytes: 0 };
      buckets.set(key, entry);
    }
    return entry;
  }

  function retryAfterSeconds(windowStart, windowMs, now) {
    return Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
  }

  /**
   * Evalua (y si `commit`, consume) el presupuesto de una respuesta pre-auth.
   * Chequea los 4 topes (respuestas/bytes, ip/global). Un tope de respuestas
   * agotado no consume nada (la peticion se rechaza antes de emitir nada), pero
   * un tope de BYTES cruzado si acredita los bytes ya emitidos: la siguiente
   * peticion debe ver el consumo acumulado real.
   * `responses: 0` permite acreditar solo bytes (contabilidad post-admision).
   */
  function charge({ ipHash, bytes = 0, responses = 1, now = Date.now(), limits, commit = true } = {}) {
    const windowStart = Math.floor(now / limits.windowMs) * limits.windowMs;
    pruneExpired(windowStart);

    const ipKey = `p:${ipHash || "ip:missing"}`;
    const globalKey = "p:global";
    const ipEntry = entryFor(ipKey, windowStart);
    const globalEntry = entryFor(globalKey, windowStart);

    const scopes = [
      { scope: "ip_responses", exceeded: ipEntry.responses + responses > limits.responsesPerIp },
      { scope: "global_responses", exceeded: globalEntry.responses + responses > limits.responsesGlobal },
      { scope: "ip_bytes", exceeded: ipEntry.bytes + bytes > limits.bytesPerIp },
      { scope: "global_bytes", exceeded: globalEntry.bytes + bytes > limits.bytesGlobal },
    ];
    const violated = scopes.find((s) => s.exceeded);
    if (violated) {
      // v0.13.0 contabilidad post-admision: los bytes de una respuesta que YA
      // se emitio son reales aunque crucen el tope. Si no se acreditan aqui, la
      // siguiente peticion ve el contador como si no hubiera pasado nada y el
      // presupuesto se resetea solo (el bloqueo dura una sola peticion).
      if (commit && violated.scope.endsWith("_bytes") && bytes > 0) {
        ipEntry.bytes += bytes;
        globalEntry.bytes += bytes;
      }
      return {
        allowed: false,
        scope: violated.scope,
        retryAfterSeconds: retryAfterSeconds(windowStart, limits.windowMs, now),
        usage: {
          ipResponses: ipEntry.responses,
          globalResponses: globalEntry.responses,
          ipBytes: ipEntry.bytes,
          globalBytes: globalEntry.bytes,
        },
      };
    }

    if (commit) {
      ipEntry.responses += responses;
      globalEntry.responses += responses;
      ipEntry.bytes += bytes;
      globalEntry.bytes += bytes;
    }
    return {
      allowed: true,
      scope: null,
      retryAfterSeconds: 0,
      usage: {
        ipResponses: ipEntry.responses,
        globalResponses: globalEntry.responses,
        ipBytes: ipEntry.bytes,
        globalBytes: globalEntry.bytes,
      },
    };
  }

  function reset() {
    buckets.clear();
  }

  function stats() {
    return { buckets: buckets.size };
  }

  return { charge, reset, stats };
}

export const sharedPublicEgressBudgetGuard = createPublicEgressBudgetGuard();

/** 429 con Retry-After y cuerpo JSON estable (fail-closed en enforce). */
export function publicEgressBudgetResponse(retryAfterSeconds, scope) {
  return new Response(
    JSON.stringify({
      error: "public_egress_budget_exceeded",
      scope,
      retry_after_seconds: retryAfterSeconds,
      message: "Presupuesto de egreso pre-autenticacion agotado. Reintenta mas tarde.",
    }),
    {
      status: 429,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": String(Math.max(1, retryAfterSeconds)),
      },
    }
  );
}

/** 503 fail-closed ante configuracion invalida del guardia. */
export function publicEgressMisconfiguredResponse(err) {
  return new Response(
    JSON.stringify({
      error: "public_egress_misconfigured",
      reason: err?.reason || "invalid_configuration",
    }),
    {
      status: 503,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": "30",
      },
    }
  );
}

/**
 * Compuerta de presupuesto pre-auth para endpoints publicos pesados.
 *
 * - `authenticated: true` => EXENTO: no consume ni es bloqueado por el cupo
 *   pre-auth (su trafico es post-autenticacion).
 * - Rutas no pesadas o modo `off` => permite sin consumir.
 * - `shadow` => registra el evento estructurado (sin PII) y permite.
 * - `enforce` => 429 + Retry-After fail-closed cuando el presupuesto se agota.
 * - Configuracion invalida => 503 fail-closed (nunca degradar a permitir).
 *
 * Devuelve { allowed, response, mode, charged }.
 */
export function checkPublicEgressBudget({
  request,
  env = {},
  pathname,
  authenticated = false,
  bytes = 0,
  now = Date.now(),
  guard = env?.__PORTALESS_PUBLIC_EGRESS_GUARD ?? sharedPublicEgressBudgetGuard,
  isHeavy = isHeavyPublicDataRoute,
} = {}) {
  let mode;
  try {
    mode = resolvePublicEgressMode(env);
  } catch (err) {
    return {
      allowed: false,
      response: publicEgressMisconfiguredResponse(err),
      mode: "invalid",
      charged: false,
    };
  }
  if (mode === "off") return { allowed: true, response: null, mode, charged: false };
  if (!isHeavy(pathname)) return { allowed: true, response: null, mode, charged: false };
  if (authenticated) return { allowed: true, response: null, mode, charged: false };

  const ipHash = hashClientIp(extractTrustedClientIp(request, env), env, { mode: "shadow" });
  const limits = resolvePublicEgressLimits(env);
  const budget = guard.charge({ ipHash, bytes, now, limits });

  if (!budget.allowed) {
    emitGatekeeperTelemetry(env, {
      event: "public_egress_budget",
      mode,
      phase: "preauth_public_admission",
      pathname,
      ipHash,
      scope: budget.scope,
      retryAfterSeconds: budget.retryAfterSeconds,
      usage: budget.usage,
      wouldBlock: true,
      enforcedAction: mode === "enforce" ? "rate_limited" : "shadow_allow",
      reason: "public_egress_budget_exceeded",
    });
    if (mode === "enforce") {
      return {
        allowed: false,
        response: publicEgressBudgetResponse(budget.retryAfterSeconds, budget.scope),
        mode,
        charged: false,
      };
    }
    return { allowed: true, response: null, mode, charged: false };
  }

  return { allowed: true, response: null, mode, charged: true };
}

/**
 * Contabilidad post-admision: acredita los bytes REALES de una respuesta ya
 * admitida (content-length) contra el mismo presupuesto, sin volver a cobrar
 * la respuesta (responses: 0) y sin bloquear (la respuesta ya se produjo).
 * Expone `exceeded` para telemetria honesta cuando el byte-presupuesto ya
 * quedo por encima del tope.
 */
export function chargePublicEgressBytes({
  env = {},
  request,
  bytes,
  now = Date.now(),
  guard = env?.__PORTALESS_PUBLIC_EGRESS_GUARD ?? sharedPublicEgressBudgetGuard,
} = {}) {
  let mode;
  try {
    mode = resolvePublicEgressMode(env);
  } catch {
    return { accounted: false, exceeded: false };
  }
  if (mode === "off" || !Number.isFinite(bytes) || bytes <= 0) {
    return { accounted: false, exceeded: false };
  }
  const ipHash = hashClientIp(extractTrustedClientIp(request, env), env, { mode: "shadow" });
  const limits = resolvePublicEgressLimits(env);
  const budget = guard.charge({ ipHash, bytes, responses: 0, now, limits });
  if (!budget.allowed) {
    emitGatekeeperTelemetry(env, {
      event: "public_egress_budget",
      mode,
      phase: "preauth_public_bytes",
      ipHash,
      scope: budget.scope,
      retryAfterSeconds: budget.retryAfterSeconds,
      usage: budget.usage,
      wouldBlock: true,
      enforcedAction: mode === "enforce" ? "rate_limited" : "shadow_allow",
      reason: "public_egress_budget_exceeded",
    });
  }
  return { accounted: true, exceeded: !budget.allowed };
}
