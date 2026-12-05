// Pure isomorphic content federation protocol (portaless-federation-feed/v1).
// Zero Node or functions/ imports so it works in Workers, Astro, and tests.

import { safeFetchPublicHttps, validatePublicHttpsUrl } from "./webmentions";

export const FEDERATION_FEED_SCHEMA = "portaless-federation-feed/v1";
const MAX_FEED_ITEMS = 100;
const MAX_TITLE_LEN = 200;
const MAX_DESC_LEN = 400;
const MAX_FLAIRS = 8;
const MAX_FLAIR_LEN = 32;
const MAX_FEED_BYTES = 512 * 1024;

export interface FederationFeedItem {
  slug: string;
  url: string;
  title: string;
  description: string;
  flairs: string[];
  publishedAt: string;
}

export interface FederationFeedPqcSignature {
  /** Suite hibrida declarada: exige verificacion de AMBAS firmas. */
  alg: "ed25519+ml-dsa-65";
  /** Firma ML-DSA-65 sobre el payload canonico sin `signature` (base64url). */
  mlDsa65: string;
}

export interface FederationFeedSignature {
  alg: "Ed25519";
  publicKey: string;
  value: string;
  /** v0.9.0: mitad PQC del sobre hibrido (opcional, fail-closed al verificar). */
  pqc?: FederationFeedPqcSignature;
}

export interface FederationFeedBody {
  schema: typeof FEDERATION_FEED_SCHEMA;
  issuerDid: string;
  origin: string;
  generatedAt: string;
  items: FederationFeedItem[];
}

export interface SignedFederationFeed extends FederationFeedBody {
  signature: FederationFeedSignature | null;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(b64u: string): Uint8Array {
  const padLen = (4 - (b64u.length % 4)) % 4;
  const b64 = b64u.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function normalizePublicKeyB64(input: string | Uint8Array): string {
  if (typeof input === "string") return input.trim();
  return toBase64Url(input);
}

export function sanitizePlainText(raw: unknown, maxLen: number): string {
  return String(raw ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function canonicalizeFederationPayload(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalizeFederationPayload(v)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys
      .filter((k) => record[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalizeFederationPayload(record[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function signFederationFeed(
  feedBody: FederationFeedBody,
  privateKeyOrJwk: CryptoKey | JsonWebKey,
  publicKeyB64OrBytes: string | Uint8Array,
): Promise<SignedFederationFeed> {
  const key =
    privateKeyOrJwk instanceof CryptoKey
      ? privateKeyOrJwk
      : await crypto.subtle.importKey("jwk", privateKeyOrJwk, "Ed25519", false, ["sign"]);

  const publicKey = normalizePublicKeyB64(publicKeyB64OrBytes);
  const canonical = canonicalizeFederationPayload(feedBody);
  const sigBuf = await crypto.subtle.sign(
    "Ed25519",
    key,
    new TextEncoder().encode(canonical),
  );

  return {
    ...feedBody,
    signature: {
      alg: "Ed25519",
      publicKey,
      value: toBase64Url(new Uint8Array(sigBuf)),
    },
  };
}

export type VerifyFeedResult =
  | {
      ok: true;
      feed: SignedFederationFeed;
      items: FederationFeedItem[];
    }
  | {
      ok: false;
      code:
        | "INVALID_SCHEMA"
        | "ORIGIN_MISMATCH"
        | "DID_MISMATCH"
        | "INVALID_SIGNATURE"
        | "INVALID_ITEMS";
      message: string;
    };

export async function verifyFederationFeed(
  rawFeed: unknown,
  expectedOrigin: string,
  expectedDid: string,
  expectedPublicKeyB64OrBytes: string | Uint8Array,
): Promise<VerifyFeedResult> {
  if (!rawFeed || typeof rawFeed !== "object") {
    return { ok: false, code: "INVALID_SCHEMA", message: "Feed JSON inválido." };
  }
  const feed = rawFeed as SignedFederationFeed;

  if (feed.schema !== FEDERATION_FEED_SCHEMA) {
    return { ok: false, code: "INVALID_SCHEMA", message: "Schema de federación no soportado." };
  }

  const normExpectedOrigin = validatePublicHttpsUrl(expectedOrigin)?.origin;
  const normFeedOrigin = validatePublicHttpsUrl(String(feed.origin || ""))?.origin;
  if (!normExpectedOrigin || !normFeedOrigin || normExpectedOrigin !== normFeedOrigin) {
    return {
      ok: false,
      code: "ORIGIN_MISMATCH",
      message: "El origin del feed no coincide con el origen del nodo seguido.",
    };
  }

  if (typeof feed.issuerDid !== "string" || feed.issuerDid.trim() !== expectedDid.trim()) {
    return {
      ok: false,
      code: "DID_MISMATCH",
      message: "issuerDid del feed no coincide con el DID fijado del peer.",
    };
  }

  const sig = feed.signature;
  const expectedPubB64 = normalizePublicKeyB64(expectedPublicKeyB64OrBytes);
  if (
    !sig ||
    sig.alg !== "Ed25519" ||
    typeof sig.publicKey !== "string" ||
    typeof sig.value !== "string" ||
    sig.publicKey.trim() !== expectedPubB64
  ) {
    return {
      ok: false,
      code: "INVALID_SIGNATURE",
      message: "Firma ausente, algoritmo inválido o clave pública no coincidente.",
    };
  }

  const { signature: _ignoredSig, ...payloadWithoutSig } = feed;
  const canonical = canonicalizeFederationPayload(payloadWithoutSig);

  let verified = false;
  try {
    const pubKey = await crypto.subtle.importKey(
      "jwk",
      { kty: "OKP", crv: "Ed25519", x: expectedPubB64 },
      "Ed25519",
      true,
      ["verify"],
    );
    const sigBytes = fromBase64Url(sig.value);
    verified = await crypto.subtle.verify(
      "Ed25519",
      pubKey,
      sigBytes.buffer.slice(sigBytes.byteOffset, sigBytes.byteOffset + sigBytes.byteLength) as ArrayBuffer,
      new TextEncoder().encode(canonical),
    );
  } catch {
    verified = false;
  }

  if (!verified) {
    return {
      ok: false,
      code: "INVALID_SIGNATURE",
      message: "La firma Ed25519 del feed no es válida.",
    };
  }

  if (!Array.isArray(feed.items) || feed.items.length > MAX_FEED_ITEMS) {
    return {
      ok: false,
      code: "INVALID_ITEMS",
      message: `items debe ser un arreglo de máximo ${MAX_FEED_ITEMS} elementos.`,
    };
  }

  const sanitizedItems: FederationFeedItem[] = [];
  for (const item of feed.items) {
    if (!item || typeof item !== "object") {
      return { ok: false, code: "INVALID_ITEMS", message: "Ítem inválido en feed." };
    }
    const itemUrl = validatePublicHttpsUrl(String(item.url || ""));
    if (!itemUrl || itemUrl.origin !== normExpectedOrigin) {
      return {
        ok: false,
        code: "ORIGIN_MISMATCH",
        message: "Un ítem del feed apunta a un origin distinto al nodo emisor.",
      };
    }
    const slug = sanitizePlainText(item.slug, 96);
    if (!slug) {
      return { ok: false, code: "INVALID_ITEMS", message: "Ítem sin slug válido." };
    }
    const title = sanitizePlainText(item.title, MAX_TITLE_LEN) || slug;
    const description = sanitizePlainText(item.description, MAX_DESC_LEN);
    const flairs = Array.isArray(item.flairs)
      ? item.flairs
          .slice(0, MAX_FLAIRS)
          .map((f) => sanitizePlainText(f, MAX_FLAIR_LEN))
          .filter(Boolean)
      : [];
    const publishedAt =
      typeof item.publishedAt === "string" && !Number.isNaN(Date.parse(item.publishedAt))
        ? new Date(item.publishedAt).toISOString()
        : new Date().toISOString();

    sanitizedItems.push({
      slug,
      url: itemUrl.toString(),
      title,
      description,
      flairs,
      publishedAt,
    });
  }

  return { ok: true, feed, items: sanitizedItems };
}

async function readJsonLimited(res: Response, maxBytes = MAX_FEED_BYTES): Promise<unknown> {
  if (!res.body || typeof res.body.getReader !== "function") {
    const text = await res.text();
    if (text.length > maxBytes) throw new Error("RESPONSE_TOO_LARGE");
    return JSON.parse(text);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("RESPONSE_TOO_LARGE");
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8").decode(merged));
}

export async function discoverPeerIdentity(input: {
  origin: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; origin: string; did: string; publicKeyB64: string }
  | { ok: false; code: string; message: string }
> {
  const parsed = validatePublicHttpsUrl(input.origin);
  if (!parsed) {
    return { ok: false, code: "SSRF_BLOCKED", message: "El origin debe ser HTTPS público válido." };
  }
  const origin = parsed.origin;
  const didUrl = `${origin}/.well-known/did.json`;

  const res = await safeFetchPublicHttps(
    didUrl,
    {
      method: "GET",
      headers: {
        accept: "application/did+json, application/json",
        "user-agent": "Portaless-Federation/1.0",
      },
    },
    input.fetchImpl,
  );
  if (!res.ok) {
    return { ok: false, code: res.error.toUpperCase(), message: "No se pudo resolver did.json del peer." };
  }
  if (!res.response.ok) {
    return {
      ok: false,
      code: "DID_NOT_FOUND",
      message: `did.json respondió HTTP ${res.response.status}.`,
    };
  }

  let doc: any;
  try {
    doc = await readJsonLimited(res.response, MAX_FEED_BYTES);
  } catch {
    return { ok: false, code: "INVALID_DID_DOC", message: "did.json inválido o demasiado grande." };
  }

  const did = typeof doc?.id === "string" ? doc.id.trim() : "";
  if (!did.startsWith("did:apw:") && !did.startsWith("did:web:")) {
    return { ok: false, code: "INVALID_DID_DOC", message: "did.json no contiene un DID válido." };
  }

  const methods = Array.isArray(doc?.verificationMethod) ? doc.verificationMethod : [];
  const edMethod = methods.find(
    (m: any) =>
      m?.publicKeyJwk?.kty === "OKP" &&
      m?.publicKeyJwk?.crv === "Ed25519" &&
      typeof m?.publicKeyJwk?.x === "string" &&
      m.publicKeyJwk.x.trim().length > 0,
  );
  if (!edMethod) {
    return {
      ok: false,
      code: "MISSING_ED25519_KEY",
      message: "did.json no expone una clave pública Ed25519.",
    };
  }

  return {
    ok: true,
    origin,
    did,
    publicKeyB64: edMethod.publicKeyJwk.x.trim(),
  };
}

export async function fetchAndVerifyPeerFeed(input: {
  origin: string;
  expectedDid: string;
  expectedPublicKeyB64: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; items: FederationFeedItem[]; feed: SignedFederationFeed }
  | { ok: false; code: string; message: string }
> {
  const parsed = validatePublicHttpsUrl(input.origin);
  if (!parsed) {
    return { ok: false, code: "SSRF_BLOCKED", message: "El origin debe ser HTTPS público válido." };
  }
  const feedUrl = `${parsed.origin}/federation/feed.json`;

  const res = await safeFetchPublicHttps(
    feedUrl,
    {
      method: "GET",
      headers: {
        accept: "application/json",
        "user-agent": "Portaless-Federation/1.0",
      },
    },
    input.fetchImpl,
  );
  if (!res.ok) {
    return { ok: false, code: "UPSTREAM_ERROR", message: `Error descargando feed: ${res.error}` };
  }
  if (!res.response.ok) {
    return {
      ok: false,
      code: "UPSTREAM_ERROR",
      message: `Feed remoto respondió HTTP ${res.response.status}.`,
    };
  }

  let rawFeed: unknown;
  try {
    rawFeed = await readJsonLimited(res.response, MAX_FEED_BYTES);
  } catch {
    return { ok: false, code: "UPSTREAM_ERROR", message: "Feed remoto inválido o excede 512 KiB." };
  }

  return verifyFederationFeed(
    rawFeed,
    parsed.origin,
    input.expectedDid,
    input.expectedPublicKeyB64,
  );
}
