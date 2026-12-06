// Verificacion y firma de HTTP Signatures para el inbox ActivityPub (v0.12.0).
//
// Modelo fail-closed. Una actividad entrante solo se procesa si:
//   1. Trae cabecera `Signature` con keyId, algorithm, headers y signature.
//   2. La lista `headers` incluye (request-target), host, date y digest.
//   3. `Digest: SHA-256=<base64>` coincide con SHA-256 del cuerpo EXACTO, en
//      comparacion de tiempo constante.
//   4. `Date` esta dentro de +/- 300 s (anti-replay de ventana).
//   5. El actor remoto se resuelve por su keyId con la guarda anti-SSRF
//      compartida (functions/_shared/url-guard.js) y con timeout y tope de
//      bytes. El documento servido en la URL del keyId debe declararse a si
//      mismo con ese mismo `id` (y, si la clave declara `owner`/`controller`,
//      debe apuntar al mismo actor): un documento que reclame ser otro actor
//      se rechaza con `actor_id_mismatch`.
//   6. La firma verifica con Web Crypto sobre la cadena canonica de firma:
//        (request-target): post /ap/inbox
//        host: example.com
//        date: <valor>
//        digest: SHA-256=<valor>
//      con RSASSA-PKCS1-v1_5 SHA-256 (publicKeyPem) o Ed25519
//      (publicKeyMultibase, Multikey z6Mk...).
//
// Cualquier fallo devuelve { ok:false, error, status } y el endpoint responde
// 401/403 sin procesar la actividad. No se loguea ni se devuelve material de
// clave; los motivos son codigos estables.

import { timingSafeEqual } from "node:crypto";
import {
  AP_REMOTE_FETCH_TIMEOUT_MS,
  AP_SIGNATURE_CLOCK_SKEW_SECONDS,
} from "../../src/lib/federation-caps.ts";
import { UnsafeUrlError, assertSafeHttpsUrl } from "./url-guard.js";

/** Cabeceras que la firma DEBE cubrir para aceptar una actividad. */
export const REQUIRED_SIGNED_HEADERS = Object.freeze(["(request-target)", "host", "date", "digest"]);

export const AP_SUPPORTED_ALGORITHMS = Object.freeze(["rsa-sha256", "hs2019", "ed25519"]);

const MAX_ACTOR_DOCUMENT_BYTES = 128 * 1024;
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/**
 * Parsea la cabecera Signature (formato `keyId="...",algorithm="...",...`).
 * Devuelve null si falta cualquier campo obligatorio o el formato es invalido.
 */
export function parseSignatureHeader(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const value = raw.trim().replace(/^Signature\s+/i, "");
  const params = {};
  const re = /([a-zA-Z]+)\s*=\s*"([^"]*)"/g;
  let match;
  while ((match = re.exec(value)) !== null) {
    params[match[1].toLowerCase()] = match[2];
  }
  const keyId = params.keyid;
  const signature = params.signature;
  const headers = params.headers;
  if (!keyId || !signature) return null;
  if (!/^https?:\/\//i.test(keyId)) return null;
  const algorithm = (params.algorithm || "hs2019").toLowerCase();
  const signedHeaders = (headers || "(request-target)")
    .split(/\s+/)
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  return {
    keyId,
    algorithm,
    headers: signedHeaders,
    signature,
    raw: value,
  };
}

/** True si la firma cubre exactamente las cabeceras obligatorias. */
export function coversRequiredHeaders(signedHeaders) {
  if (!Array.isArray(signedHeaders)) return false;
  return REQUIRED_SIGNED_HEADERS.every((name) => signedHeaders.includes(name));
}

/**
 * Construye la cadena canonica de firma a partir de las cabeceras firmadas.
 * Devuelve null si alguna cabecera firmada no esta presente en la request.
 */
export function buildSigningString({ method, path, headers, signedHeaders }) {
  if (!Array.isArray(signedHeaders) || signedHeaders.length === 0) return null;
  const lines = [];
  for (const name of signedHeaders) {
    if (name === "(request-target)") {
      lines.push(`(request-target): ${String(method).toLowerCase()} ${path}`);
      continue;
    }
    const value = headers.get(name);
    if (value === null) return null;
    lines.push(`${name}: ${value}`);
  }
  return lines.join("\n");
}

function decodeBase64Loose(value) {
  const normalized = String(value ?? "").replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  try {
    return new Uint8Array(Buffer.from(padded, "base64"));
  } catch {
    return null;
  }
}

/** Comparacion en tiempo constante de dos buffers (falso si difieren en largo). */
function constantTimeEqual(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false;
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/**
 * Verifica la cabecera `Digest` (SHA-256) contra el cuerpo exacto.
 * Acepta `SHA-256=<base64>` y variantes en base64url.
 */
export async function verifyDigestHeader({ digestHeader, rawBody }) {
  if (typeof digestHeader !== "string" || !digestHeader.trim()) return false;
  const parts = digestHeader.split(",").map((part) => part.trim());
  let expected = null;
  for (const part of parts) {
    const match = part.match(/^sha-256\s*=\s*(.+)$/i);
    if (match) {
      expected = decodeBase64Loose(match[1]);
      break;
    }
  }
  if (!expected) return false;
  const actual = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(rawBody ?? "")))
  );
  return constantTimeEqual(expected, actual);
}

/** True si `Date` cae dentro de la ventana permitida. */
export function isDateWithinSkew(dateHeader, nowMs = Date.now(), skewSeconds = AP_SIGNATURE_CLOCK_SKEW_SECONDS) {
  if (typeof dateHeader !== "string" || !dateHeader.trim()) return false;
  const parsed = Date.parse(dateHeader);
  if (!Number.isFinite(parsed)) return false;
  return Math.abs(nowMs - parsed) <= skewSeconds * 1000;
}

function decodeBase58Btc(value) {
  const text = String(value ?? "");
  if (!text) return null;
  let num = 0n;
  for (const char of text) {
    const index = BASE58_ALPHABET.indexOf(char);
    if (index === -1) return null;
    num = num * 58n + BigInt(index);
  }
  const bytes = [];
  while (num > 0n) {
    bytes.unshift(Number(num % 256n));
    num /= 256n;
  }
  for (const char of text) {
    if (char === "1") bytes.unshift(0);
    else break;
  }
  return new Uint8Array(bytes);
}

/** Extrae la clave publica Ed25519 cruda (32 bytes) de un Multikey z6Mk... */
export function ed25519FromMultibase(multibase) {
  if (typeof multibase !== "string" || !multibase.startsWith("z")) return null;
  const raw = decodeBase58Btc(multibase.slice(1));
  if (!raw || raw.length !== 34) return null;
  if (raw[0] !== 0xed || raw[1] !== 0x01) return null;
  return raw.slice(2);
}

/**
 * Normaliza una URI de actor para compararla consigo misma: recorta espacios,
 * fragmento y barras finales (los peers publican `id` con y sin `/`, y algunos
 * sirven el documento de clave en la propia URL del actor con `#main-key`).
 */
function normalizeActorUri(value) {
  if (typeof value !== "string") return "";
  return value.trim().split("#")[0].replace(/\/+$/, "");
}

/**
 * Busca el material de clave publica del actor remoto para el keyId dado.
 * Prioriza `publicKey` (formato ActivityPub clasico) y cae a
 * `assertionMethod`/`verificationMethod` (Multikey).
 */
export function extractActorPublicKey(actorDocument, keyId) {
  if (!actorDocument || typeof actorDocument !== "object") return null;
  const candidates = [];

  const push = (entry) => {
    if (entry && typeof entry === "object") candidates.push(entry);
  };

  push(actorDocument.publicKey);
  for (const field of ["assertionMethod", "verificationMethod", "publicKey"]) {
    const value = actorDocument[field];
    if (Array.isArray(value)) value.forEach(push);
    else if (typeof value === "string") candidates.push({ id: value });
  }

  const wanted = String(keyId ?? "");
  const direct = candidates.filter((entry) => entry.id === wanted);
  const pool = direct.length > 0 ? direct : candidates;

  for (const entry of pool) {
    // `owner`/`controller` ligan la clave a un actor concreto; se normalizan
    // aqui para poder contrastarlos con la URL desde la que se resolvio.
    const binding = {
      owner: normalizeActorUri(entry.owner),
      controller: normalizeActorUri(entry.controller),
    };
    if (typeof entry.publicKeyPem === "string" && entry.publicKeyPem.includes("PUBLIC KEY")) {
      return { form: "rsa-pem", pem: entry.publicKeyPem, ...binding };
    }
    if (typeof entry.publicKeyMultibase === "string") {
      const raw = ed25519FromMultibase(entry.publicKeyMultibase);
      if (raw) return { form: "ed25519-multibase", raw, ...binding };
    }
    // Referencia indirecta: la clave vive en su propio documento.
    if (typeof entry === "string" && /^https:\/\//i.test(entry)) {
      return { form: "ref", url: entry };
    }
  }
  return null;
}

/**
 * Lee el cuerpo de una respuesta con tope duro de bytes, en streaming.
 * `response.text()` materializaba el documento entero antes de comparar el
 * tamano: un peer hostil podia forzar memoria sin limite. Aqui se corta y se
 * cancela el stream en cuanto se supera `maxBytes`. Si un mock de test no
 * expone `body.getReader`, se cae al `text()` acotado (mismo limite).
 */
async function readDocumentBytes(response, maxBytes) {
  const body = response?.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || typeof value.byteLength !== "number") continue;
        total += value.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // el stream ya esta cerrado
          }
          return { ok: false, error: "actor_document_too_large" };
        }
        chunks.push(value);
      }
    } finally {
      try {
        reader.releaseLock?.();
      } catch {
        // liberar el lock es best-effort
      }
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, bytes };
  }

  const text = await response.text();
  if (typeof text !== "string") return { ok: false, error: "actor_document_invalid" };
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength > maxBytes) return { ok: false, error: "actor_document_too_large" };
  return { ok: true, bytes };
}

async function fetchActorDocument({ url, fetchImpl, allowInsecure, timeoutMs, maxBytes }) {
  let safeUrl;
  try {
    safeUrl = assertSafeHttpsUrl(url, { allowInsecure });
  } catch (error) {
    return { ok: false, error: error instanceof UnsafeUrlError ? error.reason : "invalid_key_url" };
  }

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetchImpl(safeUrl, {
      headers: {
        accept: "application/activity+json, application/ld+json, application/json",
        "user-agent": "Portaless-AP/1.0",
      },
      redirect: "error",
      signal: controller?.signal,
    });
    if (!response || !response.ok) return { ok: false, error: "actor_unreachable" };
    const limited = await readDocumentBytes(response, maxBytes);
    if (!limited.ok) return limited;
    let document;
    try {
      document = JSON.parse(new TextDecoder().decode(limited.bytes));
    } catch {
      return { ok: false, error: "actor_document_invalid" };
    }
    return { ok: true, document };
  } catch (error) {
    return { ok: false, error: error?.name === "AbortError" ? "actor_timeout" : "actor_unreachable" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Comprueba que la clave no se atribuya a otro actor via `owner`/`controller`.
 * Devuelve el motivo de rechazo o null si el binding es coherente.
 */
function keyBindingError(key, actorUrl) {
  const declared = key?.owner || key?.controller;
  if (!declared) return null;
  return declared === normalizeActorUri(actorUrl) ? null : "actor_key_owner_mismatch";
}

/**
 * Resuelve el actor remoto por keyId y devuelve su clave publica.
 * `keyId` es `<actorUrl>#<fragment>`: el documento se pide sin el fragmento.
 */
export async function resolveActorKey({
  keyId,
  fetchImpl = fetch,
  allowInsecure = false,
  timeoutMs = AP_REMOTE_FETCH_TIMEOUT_MS,
  maxBytes = MAX_ACTOR_DOCUMENT_BYTES,
}) {
  let actorUrl;
  try {
    const parsed = new URL(keyId);
    parsed.hash = "";
    actorUrl = parsed.toString();
  } catch {
    return { ok: false, error: "invalid_key_id" };
  }

  const fetched = await fetchActorDocument({ url: actorUrl, fetchImpl, allowInsecure, timeoutMs, maxBytes });
  if (!fetched.ok) return fetched;

  // El documento servido en la URL del keyId debe declararse a si mismo con esa
  // misma URL. Sin este binding, un actor malicioso publica su clave en
  // https://evil.example/actor declarando "id": "https://victima.example/..."
  // y firma actividades en nombre de la victima: la firma verifica, pero el
  // actor no es quien dice ser.
  const declaredActorId = normalizeActorUri(fetched.document?.id);
  if (declaredActorId !== normalizeActorUri(actorUrl)) {
    return { ok: false, error: "actor_id_mismatch" };
  }

  const key = extractActorPublicKey(fetched.document, keyId);
  if (!key) return { ok: false, error: "actor_key_not_found" };

  if (key.form === "ref") {
    const refFetched = await fetchActorDocument({
      url: key.url,
      fetchImpl,
      allowInsecure,
      timeoutMs,
      maxBytes,
    });
    if (!refFetched.ok) return refFetched;
    const nested = extractActorPublicKey({ publicKey: refFetched.document }, keyId);
    if (!nested || nested.form === "ref") return { ok: false, error: "actor_key_not_found" };
    const nestedBindingError = keyBindingError(nested, actorUrl);
    if (nestedBindingError) return { ok: false, error: nestedBindingError };
    return { ok: true, key: nested, actorUri: actorUrl, document: fetched.document };
  }

  const bindingError = keyBindingError(key, actorUrl);
  if (bindingError) return { ok: false, error: bindingError };

  return { ok: true, key, actorUri: actorUrl, document: fetched.document };
}

async function importPublicKey(key) {
  if (key.form === "rsa-pem") {
    const der = pemToDer(key.pem);
    if (!der) return null;
    try {
      return await crypto.subtle.importKey(
        "spki",
        der,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"]
      );
    } catch {
      return null;
    }
  }
  if (key.form === "ed25519-multibase") {
    try {
      return await crypto.subtle.importKey("raw", key.raw, { name: "Ed25519" }, false, ["verify"]);
    } catch {
      return null;
    }
  }
  return null;
}

function pemToDer(pem) {
  const match = String(pem ?? "").match(/-----BEGIN PUBLIC KEY-----([\s\S]*?)-----END PUBLIC KEY-----/);
  if (!match) return null;
  const body = match[1].replace(/\s+/g, "");
  try {
    const binary = Buffer.from(body, "base64");
    return new Uint8Array(binary);
  } catch {
    return null;
  }
}

/**
 * Verifica una request HTTP firmada. Devuelve
 * { ok:true, keyId, actorUri } o { ok:false, error, status }.
 */
export async function verifyHttpSignature({
  request,
  rawBody,
  fetchImpl = fetch,
  allowInsecure = false,
  nowMs = Date.now(),
  skewSeconds = AP_SIGNATURE_CLOCK_SKEW_SECONDS,
  resolveKey = resolveActorKey,
}) {
  const parsed = parseSignatureHeader(request.headers.get("signature"));
  if (!parsed) return { ok: false, status: 401, error: "missing_signature" };
  if (!AP_SUPPORTED_ALGORITHMS.includes(parsed.algorithm)) {
    return { ok: false, status: 401, error: "unsupported_algorithm" };
  }
  if (!coversRequiredHeaders(parsed.headers)) {
    return { ok: false, status: 401, error: "signature_missing_headers" };
  }
  if (!isDateWithinSkew(request.headers.get("date"), nowMs, skewSeconds)) {
    return { ok: false, status: 401, error: "stale_date" };
  }
  if (!(await verifyDigestHeader({ digestHeader: request.headers.get("digest"), rawBody }))) {
    return { ok: false, status: 401, error: "digest_mismatch" };
  }

  const url = new URL(request.url);
  const signingString = buildSigningString({
    method: request.method,
    path: `${url.pathname}${url.search}`,
    headers: request.headers,
    signedHeaders: parsed.headers,
  });
  if (!signingString) return { ok: false, status: 401, error: "signature_headers_unresolved" };

  const resolved = await resolveKey({
    keyId: parsed.keyId,
    fetchImpl,
    allowInsecure,
  });
  if (!resolved.ok) return { ok: false, status: 401, error: resolved.error };

  const key = await importPublicKey(resolved.key);
  if (!key) return { ok: false, status: 401, error: "actor_key_unusable" };

  const signatureBytes = decodeBase64Loose(parsed.signature);
  if (!signatureBytes || signatureBytes.length === 0) {
    return { ok: false, status: 401, error: "invalid_signature_encoding" };
  }

  let valid = false;
  try {
    const algorithm = resolved.key.form === "rsa-pem" ? { name: "RSASSA-PKCS1-v1_5" } : { name: "Ed25519" };
    valid = await crypto.subtle.verify(
      algorithm,
      key,
      signatureBytes,
      new TextEncoder().encode(signingString)
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, status: 401, error: "signature_invalid" };

  return { ok: true, keyId: parsed.keyId, actorUri: resolved.actorUri, actorDocument: resolved.document ?? null };
}

/**
 * Firma una request saliente (Accept). Usa la misma cadena canonica que la
 * verificacion. `privateKey` es un CryptoKey de Web Crypto.
 */
export async function signHttpRequest({
  method,
  url,
  body = "",
  keyId,
  privateKey,
  algorithm = "rsa-sha256",
  extraHeaders = {},
}) {
  const target = new URL(url);
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(body ?? "")))
  );
  const digestHeader = `SHA-256=${Buffer.from(digest).toString("base64")}`;
  const dateHeader = new Date().toUTCString();

  const headers = new Headers({
    host: target.host,
    date: dateHeader,
    digest: digestHeader,
    "content-type": "application/activity+json",
    ...extraHeaders,
  });

  const signedHeaders = ["(request-target)", "host", "date", "digest"];
  const signingString = buildSigningString({
    method,
    path: `${target.pathname}${target.search}`,
    headers,
    signedHeaders,
  });

  const signAlgorithm = algorithm === "ed25519" ? { name: "Ed25519" } : { name: "RSASSA-PKCS1-v1_5" };
  const signature = new Uint8Array(
    await crypto.subtle.sign(signAlgorithm, privateKey, new TextEncoder().encode(signingString))
  );

  headers.set(
    "signature",
    `keyId="${keyId}",algorithm="${algorithm}",headers="${signedHeaders.join(" ")}",signature="${Buffer.from(
      signature
    ).toString("base64")}"`
  );

  return { headers, digestHeader, dateHeader, signingString };
}
