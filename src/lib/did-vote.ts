// Pure, isomorphic DID-signed content vote protocol (Ed25519 did:key + Web Crypto).
// Zero Node-only imports and zero functions/ imports so both browser and edge/Node
// runtimes share the exact same canonical format and verification rules.

export const VOTE_CLOCK_SKEW_MS = 5 * 60 * 1000;
export const VOTE_JTI_RE = /^[A-Za-z0-9_-]{16,64}$/;
const SAFE_TARGET_RE = /^\/(?:[A-Za-z0-9._~-]+\/)*$/;
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map<string, number>(
  Array.from(BASE58_ALPHABET).map((ch, idx) => [ch, idx])
);

export type VoteValue = -1 | 0 | 1;

export interface SignedContentVotePayload {
  targetKey: string;
  vote: VoteValue;
  voterDid: string;
  issuedAt: string;
  jti: string;
  signature: string;
}

export interface VerifiedContentVote {
  targetKey: string;
  vote: VoteValue;
  voterDid: string;
  issuedAt: string;
  jti: string;
  signature: string;
}

export type VerifyVoteResult =
  | { valid: true; value: VerifiedContentVote }
  | { valid: false; status: 400 | 401; error: string; message: string };

export function base58Encode(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  const digits = [0];
  for (let i = 0; i < bytes.length; i += 1) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j += 1) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = "";
  for (let i = 0; i < bytes.length && bytes[i] === 0; i += 1) {
    out += "1";
  }
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    out += BASE58_ALPHABET[digits[i]];
  }
  return out;
}

export function base58Decode(str: string): Uint8Array | null {
  if (!str || typeof str !== "string") return null;
  const bytes = [0];
  for (let i = 0; i < str.length; i += 1) {
    const val = BASE58_MAP.get(str[i]);
    if (val === undefined) return null;
    let carry = val;
    for (let j = 0; j < bytes.length; j += 1) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (let i = 0; i < str.length && str[i] === "1"; i += 1) {
    bytes.push(0);
  }
  return new Uint8Array(bytes.reverse());
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlToBytes(str: string): Uint8Array | null {
  if (typeof str !== "string" || !/^[A-Za-z0-9_-]+$/.test(str)) return null;
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  try {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

export function normalizeVoteTargetKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256) return null;
  if (/[\u0000-\u001f\u007f\\?#]/.test(trimmed)) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.startsWith("//")) return null;
  const segments = trimmed.split("/").filter(Boolean);
  for (const seg of segments) {
    if (seg === "." || seg === "..") return null;
  }
  const normalized = segments.length === 0 ? "/" : `/${segments.join("/")}/`;
  if (!SAFE_TARGET_RE.test(normalized)) return null;
  return normalized;
}

export function canonicalVoteMessage(fields: {
  targetKey: string;
  vote: VoteValue;
  voterDid: string;
  issuedAt: string;
  jti: string;
}): string {
  return [
    "portaless:vote:v1",
    fields.targetKey,
    String(fields.vote),
    fields.voterDid,
    fields.issuedAt,
    fields.jti,
  ].join("\n");
}

export function encodeDidKeyFromRawPublicKey(rawPubBytes: Uint8Array): string {
  if (rawPubBytes.length !== 32) {
    throw new Error("Ed25519 raw public key must be 32 bytes.");
  }
  const prefixed = new Uint8Array(34);
  prefixed[0] = 0xed;
  prefixed[1] = 0x01;
  prefixed.set(rawPubBytes, 2);
  return `did:key:z${base58Encode(prefixed)}`;
}

export function decodeDidKeyPublicBytes(did: string): Uint8Array | null {
  if (typeof did !== "string" || !did.startsWith("did:key:z")) return null;
  const decoded = base58Decode(did.slice("did:key:z".length));
  if (!decoded || decoded.length !== 34) return null;
  if (decoded[0] !== 0xed || decoded[1] !== 0x01) return null;
  return decoded.slice(2);
}

export async function importEd25519PublicKeyFromDid(did: string): Promise<CryptoKey | null> {
  const pubBytes = decodeDidKeyPublicBytes(did);
  if (!pubBytes || !globalThis.crypto?.subtle) return null;
  try {
    return await globalThis.crypto.subtle.importKey(
      "raw",
      pubBytes,
      { name: "Ed25519" },
      false,
      ["verify"]
    );
  } catch {
    return null;
  }
}

export interface StoredVoterIdentity {
  did: string;
  pkcs8B64u: string;
}

export interface NonExtractableVoterIdentity {
  did: string;
  privateKey: CryptoKey;
  publicKey: CryptoKey;
}

export async function generateNonExtractableVoterKeyPair(): Promise<NonExtractableVoterIdentity> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Web Crypto Ed25519 is not available.");
  }
  const kp = (await globalThis.crypto.subtle.generateKey(
    { name: "Ed25519" },
    false,
    ["sign", "verify"]
  )) as CryptoKeyPair;
  const rawPub = new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", kp.publicKey));
  return {
    did: encodeDidKeyFromRawPublicKey(rawPub),
    privateKey: kp.privateKey,
    publicKey: kp.publicKey,
  };
}

export async function generateVoterIdentity(): Promise<StoredVoterIdentity> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Web Crypto Ed25519 is not available.");
  }
  const kp = (await globalThis.crypto.subtle.generateKey(
    { name: "Ed25519" },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;
  const rawPub = new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", kp.publicKey));
  const pkcs8 = new Uint8Array(await globalThis.crypto.subtle.exportKey("pkcs8", kp.privateKey));
  return {
    did: encodeDidKeyFromRawPublicKey(rawPub),
    pkcs8B64u: bytesToBase64Url(pkcs8),
  };
}

export function randomVoteJti(): string {
  const bytes = new Uint8Array(18);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function signContentVote(input: {
  targetKey: string;
  vote: VoteValue;
  voterDid: string;
  privateKey: CryptoKey | string;
  issuedAt?: string;
  jti?: string;
}): Promise<SignedContentVotePayload> {
  const targetKey = normalizeVoteTargetKey(input.targetKey);
  if (!targetKey) throw new Error("Invalid targetKey.");
  if (input.vote !== -1 && input.vote !== 0 && input.vote !== 1) {
    throw new Error("vote must be -1, 0, or 1.");
  }
  const issuedAt = input.issuedAt ?? new Date().toISOString();
  const jti = input.jti ?? randomVoteJti();

  let keyObj: CryptoKey;
  if (typeof input.privateKey === "string") {
    const pkcs8Bytes = base64UrlToBytes(input.privateKey);
    if (!pkcs8Bytes) throw new Error("Invalid pkcs8B64u private key.");
    keyObj = await globalThis.crypto.subtle.importKey(
      "pkcs8",
      pkcs8Bytes,
      { name: "Ed25519" },
      false,
      ["sign"]
    );
  } else {
    keyObj = input.privateKey;
  }

  const msg = canonicalVoteMessage({
    targetKey,
    vote: input.vote,
    voterDid: input.voterDid,
    issuedAt,
    jti,
  });
  const sigBuf = await globalThis.crypto.subtle.sign(
    { name: "Ed25519" },
    keyObj,
    new TextEncoder().encode(msg)
  );
  return {
    targetKey,
    vote: input.vote,
    voterDid: input.voterDid,
    issuedAt,
    jti,
    signature: bytesToBase64Url(new Uint8Array(sigBuf)),
  };
}

export async function verifySignedContentVote(
  payload: unknown,
  now: Date = new Date()
): Promise<VerifyVoteResult> {
  if (!payload || typeof payload !== "object") {
    return {
      valid: false,
      status: 400,
      error: "invalid_payload",
      message: "El cuerpo del voto debe ser un objeto JSON.",
    };
  }
  const raw = payload as Record<string, unknown>;

  const targetKey = normalizeVoteTargetKey(raw.targetKey);
  if (!targetKey) {
    return {
      valid: false,
      status: 400,
      error: "invalid_target",
      message: "targetKey debe ser una ruta relativa válida.",
    };
  }

  const vote = raw.vote;
  if (vote !== -1 && vote !== 0 && vote !== 1) {
    return {
      valid: false,
      status: 400,
      error: "invalid_vote",
      message: "vote debe ser -1, 0 o 1.",
    };
  }

  const voterDid = typeof raw.voterDid === "string" ? raw.voterDid.trim() : "";
  const pubKey = await importEd25519PublicKeyFromDid(voterDid);
  if (!pubKey) {
    return {
      valid: false,
      status: 400,
      error: "invalid_did",
      message: "voterDid debe ser un did:key Ed25519 válido.",
    };
  }

  const issuedAtRaw = typeof raw.issuedAt === "string" ? raw.issuedAt.trim() : "";
  const issuedAtMs = Date.parse(issuedAtRaw);
  if (!issuedAtRaw || !Number.isFinite(issuedAtMs)) {
    return {
      valid: false,
      status: 400,
      error: "invalid_issued_at",
      message: "issuedAt debe ser una fecha ISO-8601 válida.",
    };
  }
  if (Math.abs(now.getTime() - issuedAtMs) > VOTE_CLOCK_SKEW_MS) {
    return {
      valid: false,
      status: 401,
      error: "vote_timestamp_out_of_window",
      message: "La marca temporal del voto está fuera de la ventana de ±5 minutos.",
    };
  }
  const issuedAt = new Date(issuedAtMs).toISOString();

  const jti = typeof raw.jti === "string" ? raw.jti.trim() : "";
  if (!VOTE_JTI_RE.test(jti)) {
    return {
      valid: false,
      status: 400,
      error: "invalid_jti",
      message: "jti debe ser alfanumérico/URL-safe de 16 a 64 caracteres.",
    };
  }

  const signature = typeof raw.signature === "string" ? raw.signature.trim() : "";
  const sigBytes = base64UrlToBytes(signature);
  if (!sigBytes || sigBytes.length !== 64) {
    return {
      valid: false,
      status: 401,
      error: "invalid_signature",
      message: "La firma Ed25519 es inválida.",
    };
  }

  const canonical = canonicalVoteMessage({
    targetKey,
    vote,
    voterDid,
    issuedAt,
    jti,
  });
  // Note: also allow verifying against raw.issuedAt if caller signed non-normalized ISO string,
  // but require exact canonical match with issuedAtRaw first, then normalized ISO if different.
  let verified = false;
  try {
    verified = await globalThis.crypto.subtle.verify(
      { name: "Ed25519" },
      pubKey,
      sigBytes,
      new TextEncoder().encode(
        canonicalVoteMessage({
          targetKey,
          vote,
          voterDid,
          issuedAt: issuedAtRaw,
          jti,
        })
      )
    );
  } catch {
    verified = false;
  }

  if (!verified) {
    return {
      valid: false,
      status: 401,
      error: "invalid_signature",
      message: "La firma criptográfica del voto no corresponde al voterDid.",
    };
  }

  return {
    valid: true,
    value: {
      targetKey,
      vote,
      voterDid,
      issuedAt,
      jti,
      signature,
    },
  };
}
