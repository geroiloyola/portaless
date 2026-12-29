// Isomorphic Ed25519 / did:key / canonical-JSON primitives shared by the
// official plugin signature verifier (src/lib/plugin-trust.ts) and the
// release-manifest verifier (src/lib/core-upgrade-core.mjs).
// Web Crypto only (crypto.subtle + atob): runs on Node 24 and Cloudflare
// Workers without any Node-only import, so scripts/*.mjs can consume it
// directly with plain `node` (no TS loader).
//
// CERO DEPENDENCIAS (regla estricta): este modulo solo puede importar
// node:* o rutas relativas puras. scripts/sign-release-manifest.mjs y
// scripts/upgrade-core.mjs corren en CI SIN `npm ci`
// (.github/workflows/sign-release-manifest.yml), y un import bare de un
// paquete workspace rompe con ERR_MODULE_NOT_FOUND. El gemelo intencional
// vive en packages/trust-storage-adapters/src/ed25519-signing-core.mjs
// (Node-L0, para consumidores L4 via subpath exports del paquete): la
// arquitectura impide que se importen entre si (Node-L0 no puede importar
// L5 y L5 no puede hacer deep-import de packages/*/src), asi que hay que
// mantenerlos sincronizados a mano.
//
// M-11 (Ola 4 PR-1): la lista de DIDs firmantes oficiales ya NO se copia aquí:
// se compone en la Fuente Única de Verdad src/lib/trust-roots.mjs (import
// relativo puro, compatible con los scripts de release que corren sin npm ci)
// y se re-exporta para no romper a los consumidores existentes.
import { OFFICIAL_PLUGIN_SIGNING_DIDS } from "./trust-roots.mjs";

export { OFFICIAL_PLUGIN_SIGNING_DIDS };

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58Decode(str) {
  if (!str) throw new Error("Empty base58 string");
  let num = 0n;
  for (const ch of str) {
    const idx = BASE58_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error(`Invalid base58 character: ${ch}`);
    num = num * 58n + BigInt(idx);
  }
  const bytes = [];
  while (num > 0n) {
    bytes.unshift(Number(num & 0xffn));
    num >>= 8n;
  }
  for (const ch of str) {
    if (ch === "1") bytes.unshift(0);
    else break;
  }
  return new Uint8Array(bytes);
}

export function base58Encode(bytes) {
  let num = 0n;
  for (const b of bytes) num = (num << 8n) | BigInt(b);
  let out = "";
  while (num > 0n) {
    const rem = Number(num % 58n);
    num = num / 58n;
    out = BASE58_ALPHABET[rem] + out;
  }
  for (const b of bytes) {
    if (b === 0) out = "1" + out;
    else break;
  }
  return out;
}

export function decodeBase64Url(b64url) {
  const padLen = (4 - (b64url.length % 4)) % 4;
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export function encodeBase64Url(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  for (let i = 0; i < view.length; i++) bin += String.fromCharCode(view[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function toHex(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let hex = "";
  for (let i = 0; i < view.length; i++) {
    hex += view[i].toString(16).padStart(2, "0");
  }
  return hex;
}

export function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const record = value;
    const keys = Object.keys(record).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function didKeyToRawEd25519(did) {
  if (typeof did !== "string" || !did.startsWith("did:key:z")) {
    throw new Error("invalid_did_key_format");
  }
  const decoded = base58Decode(did.slice("did:key:z".length));
  if (decoded.length !== 34 || decoded[0] !== 0xed || decoded[1] !== 0x01) {
    throw new Error("invalid_did_key_multicodec");
  }
  return decoded.slice(2);
}

export function rawEd25519ToDidKey(rawPublicKey) {
  const raw = rawPublicKey instanceof Uint8Array ? rawPublicKey : new Uint8Array(rawPublicKey);
  if (raw.length !== 32) throw new Error("invalid_ed25519_raw_public_key_length");
  const multicodec = new Uint8Array(2 + raw.length);
  multicodec[0] = 0xed;
  multicodec[1] = 0x01;
  multicodec.set(raw, 2);
  return `did:key:z${base58Encode(multicodec)}`;
}

export async function importEd25519PublicKeyFromDid(did) {
  const rawPub = didKeyToRawEd25519(did);
  return crypto.subtle.importKey("raw", rawPub, { name: "Ed25519" }, false, ["verify"]);
}

export async function verifyEd25519Signature(did, payloadBytes, signatureB64Url) {
  const rawPub = didKeyToRawEd25519(did);
  const sigBytes = decodeBase64Url(signatureB64Url);
  if (sigBytes.length !== 64) return false;
  const pubKey = await crypto.subtle.importKey("raw", rawPub, { name: "Ed25519" }, false, ["verify"]);
  return crypto.subtle.verify("Ed25519", pubKey, sigBytes, payloadBytes);
}

export async function sha256Hex(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await crypto.subtle.digest("SHA-256", view);
  return toHex(new Uint8Array(digest));
}

/** Constant-time comparison of two lowercase hex digests. */
export function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
