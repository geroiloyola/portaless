// v0.13.0 — Trust anchors: claves ML-DSA-65 pineadas por DID (cero deps).
//
// Vector que cierra: un atacante con un CRQC rompe Ed25519 y re-firma el
// artefacto con una clave ML-DSA-65 propia que el propio artefacto declara. La
// firma hibrida "verifica", pero contra la clave del atacante. Si el nodo ya
// conoce la clave ML-DSA-65 de ese DID (trust anchor), el artefacto NO puede
// sustituirla: se verifica contra la pineada y una clave distinta se rechaza
// fail-closed.
//
// Fuentes, en este orden:
//   1. `env.__PORTALESS_PQC_KEY_PINS` — objeto o Map ya parseado (tests/programas).
//   2. `env.PORTALESS_PQC_KEY_PINS` — JSON `{"<did>": "<clave publica b64u>"}`.
//   3. `env.PORTALESS_RELEASE_MLDSA65_PIN` — pin unico (updater/CI de release).
// Sin pins configurados el comportamiento es el de v0.12.1 (retrocompatible).
//
// Este modulo es zero-deps a proposito: viaja a los satelites dentro de
// corePaths (`src/lib/`) y lo consume el updater (`core-upgrade-core.mjs`).

export class PqcKeyPinConfigError extends Error {
  constructor(reason) {
    super(`Invalid PQC key pin configuration: ${reason}`);
    this.name = "PqcKeyPinConfigError";
    this.reason = reason;
  }
}

const B64U_RE = /^[A-Za-z0-9_-]+$/;

/** Normaliza una clave publica ML-DSA-65 en base64url, o null si no lo es. */
export function normalizeMlDsa65PublicKey(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || !B64U_RE.test(trimmed)) return null;
  return trimmed;
}

function entriesFrom(raw) {
  if (raw instanceof Map) return [...raw.entries()];
  if (raw && typeof raw === "object") return Object.entries(raw);
  return null;
}

/**
 * Parsea el mapa DID -> clave publica ML-DSA-65 (base64url).
 * Lanza PqcKeyPinConfigError si la configuracion existe pero es invalida: una
 * configuracion rota nunca debe degradar el pinning a "sin pinning".
 */
export function parsePqcKeyPins(raw) {
  if (raw === null || raw === undefined || raw === "") return new Map();
  const entries = entriesFrom(raw);
  if (!entries) {
    if (typeof raw !== "string") throw new PqcKeyPinConfigError("not_an_object_or_json");
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new PqcKeyPinConfigError("not_valid_json");
    }
    return parsePqcKeyPins(parsed);
  }
  const pins = new Map();
  for (const [did, key] of entries) {
    if (typeof did !== "string" || !did.trim()) {
      throw new PqcKeyPinConfigError("pin_without_did");
    }
    const normalized = normalizeMlDsa65PublicKey(key);
    if (!normalized) throw new PqcKeyPinConfigError(`invalid_key_for_did`);
    pins.set(did.trim(), normalized);
  }
  return pins;
}

/** Mapa de pins del entorno (vacio cuando no hay trust anchors configurados). */
export function pqcKeyPinsFromEnv(env = {}) {
  if (env && env.__PORTALESS_PQC_KEY_PINS !== undefined) {
    return parsePqcKeyPins(env.__PORTALESS_PQC_KEY_PINS);
  }
  return parsePqcKeyPins(env?.PORTALESS_PQC_KEY_PINS);
}

/**
 * Clave ML-DSA-65 pineada para un DID, o null si ese DID no tiene pin.
 * Con un mapa configurado, un DID ausente NO hereda el pin de otro:
 * `PORTALESS_RELEASE_MLDSA65_PIN` solo aplica cuando no hay mapa.
 */
export function resolvePinnedMlDsa65PublicKey(env = {}, did) {
  const pins = pqcKeyPinsFromEnv(env);
  if (typeof did === "string" && did.trim() && pins.has(did.trim())) {
    return pins.get(did.trim());
  }
  if (pins.size > 0) return null;
  return normalizeMlDsa65PublicKey(env?.PORTALESS_RELEASE_MLDSA65_PIN);
}

/** Pin del manifest de release para el DID firmante (null si no hay). */
export function resolveReleaseMlDsa65Pin(env = {}, signerDid) {
  return resolvePinnedMlDsa65PublicKey(env, signerDid);
}
