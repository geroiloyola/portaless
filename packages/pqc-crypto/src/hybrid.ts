// Post-quantum HYBRID signatures for the Portaless core: Ed25519 (classical)
// + ML-DSA-65 (FIPS 204). One canonical envelope, two independent signatures
// over the SAME domain-separated message. Fail-closed verification: when an
// envelope declares the hybrid suite, BOTH signatures must be valid.
//
// Lives in packages/ (NOT in core-manifest corePaths for src/): static
// satellite pages must never import @noble/post-quantum. Consumers are
// functions/ (via functions/_shared/pqc-hybrid.js), packages/ and scripts/.
//
// The @noble/post-quantum import is LAZY: loading this module never throws,
// and every ML-DSA operation reports `pqc_unavailable` explicitly instead of
// crashing (fail-closed and honest when the dependency is missing).

export const PQC_HYBRID_ALG = "ed25519+ml-dsa-65";
export const PQC_HYBRID_SCHEMA = "portaless-pqc-hybrid/v1";

/** Domain separation: every signing surface binds its own context string. */
export const PQC_DOMAINS = Object.freeze([
  "apw-did",
  "apw-vote",
  "apw-federation",
  "apw-provenance",
  "apw-plugin",
  "apw-release",
  "apw-bot-auth",
  // v0.14.0 (Fase R3): Key Event Log de did:apw y recibos de witnessing.
  "apw-did-key-log",
  "apw-witness",
] as const);

export type PqcDomain = (typeof PQC_DOMAINS)[number];

export interface HybridKeyPair {
  alg: typeof PQC_HYBRID_ALG;
  ed25519: { publicKeyJwk: JsonWebKey; privateKeyJwk: JsonWebKey };
  mlDsa65: { publicKeyB64u: string; secretKeyB64u: string };
}

export interface HybridSignatureEnvelope {
  alg: string;
  /** Ed25519 signature over the domain-separated message (base64url). */
  ed25519?: string;
  /** ML-DSA-65 signature over the same message (base64url). */
  mlDsa65?: string;
}

export type VerifyHybridReason =
  | "ok"
  | "invalid_envelope"
  | "unknown_domain"
  | "hybrid_signature_incomplete"
  | "hybrid_ed25519_invalid"
  | "hybrid_ml_dsa65_invalid"
  | "pqc_unavailable"
  | "pqc_downgrade_rejected"
  | "legacy_ed25519_invalid";

export class PqcUnavailableError extends Error {
  constructor(message = "@noble/post-quantum is not available") {
    super(message);
    this.name = "PqcUnavailableError";
  }
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// ---------------------------------------------------------------- encoding

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlToBytes(input: string): Uint8Array | null {
  if (typeof input !== "string" || !input) return null;
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

// ------------------------------------------------------- domain separation

export function assertPqcDomain(domain: string): asserts domain is PqcDomain {
  if (!(PQC_DOMAINS as readonly string[]).includes(domain)) {
    throw new Error(`Unknown PQC domain "${domain}". Valid: ${PQC_DOMAINS.join(", ")}`);
  }
}

/** Deterministic domain-separated message bytes: "portaless-pqc/v1\n<domain>\n" + payload. */
export function domainSeparatedMessage(domain: PqcDomain, payload: string | Uint8Array): Uint8Array {
  assertPqcDomain(domain);
  const prefix = textEncoder.encode(`${PQC_HYBRID_SCHEMA}\n${domain}\n`);
  const body = typeof payload === "string" ? textEncoder.encode(payload) : payload;
  const out = new Uint8Array(prefix.length + body.length);
  out.set(prefix, 0);
  out.set(body, prefix.length);
  return out;
}

// ------------------------------------------------------------- lazy loader

let mlDsa65Impl: {
  keygen: (seed?: Uint8Array) => { publicKey: Uint8Array; secretKey: Uint8Array };
  sign: (msg: Uint8Array, secretKey: Uint8Array) => Uint8Array;
  verify: (sig: Uint8Array, msg: Uint8Array, publicKey: Uint8Array) => boolean;
} | null = null;

export function __resetPqcImplCacheForTests(): void {
  mlDsa65Impl = null;
}

async function loadMlDsa65() {
  if (mlDsa65Impl) return mlDsa65Impl;
  try {
    const mod = (await import("@noble/post-quantum/ml-dsa.js")) as typeof import("@noble/post-quantum/ml-dsa.js");
    mlDsa65Impl = mod.ml_dsa65;
    return mlDsa65Impl;
  } catch {
    throw new PqcUnavailableError();
  }
}

// ----------------------------------------------------------- key generation

export async function generateHybridKeyPair(): Promise<HybridKeyPair> {
  // Ed25519 via Web Crypto (Node >= 18 and Workers).
  const ed = await crypto.subtle.generateKey({ name: "Ed25519" } as Algorithm, true, ["sign", "verify"]);
  const edPrivateKeyJwk = await crypto.subtle.exportKey("jwk", ed.privateKey);
  const edPublicKeyJwk = await crypto.subtle.exportKey("jwk", ed.publicKey);
  if (edPrivateKeyJwk.kty !== "OKP" || edPrivateKeyJwk.crv !== "Ed25519") {
    throw new Error("Web Crypto did not produce an Ed25519 key pair");
  }
  // ML-DSA-65 via @noble (pure JS, FIPS 204).
  const mlDsa = await loadMlDsa65();
  const { publicKey, secretKey } = mlDsa.keygen();
  return {
    alg: PQC_HYBRID_ALG,
    ed25519: { publicKeyJwk: edPublicKeyJwk, privateKeyJwk: edPrivateKeyJwk },
    mlDsa65: {
      publicKeyB64u: bytesToBase64Url(publicKey),
      secretKeyB64u: bytesToBase64Url(secretKey),
    },
  };
}

// ----------------------------------------------------------------- signing

async function importEd25519Private(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" } as Algorithm, false, ["sign"]);
}

async function importEd25519Public(key: JsonWebKey | string): Promise<CryptoKey> {
  const jwk =
    typeof key === "string"
      ? ({ kty: "OKP", crv: "Ed25519", x: key } as JsonWebKey)
      : key;
  return crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" } as Algorithm, false, ["verify"]);
}

/**
 * Signs `payload` with BOTH Ed25519 and ML-DSA-65 under `domain`, producing
 * the canonical hybrid envelope { alg, ed25519, mlDsa65 } (base64url).
 */
export async function signHybrid(input: {
  domain: PqcDomain;
  payload: string | Uint8Array;
  ed25519PrivateKeyJwk: JsonWebKey;
  mlDsa65SecretKeyB64u: string;
}): Promise<HybridSignatureEnvelope> {
  const message = domainSeparatedMessage(input.domain, input.payload);
  const edKey = await importEd25519Private(input.ed25519PrivateKeyJwk);
  const edSig = new Uint8Array(await crypto.subtle.sign("Ed25519", edKey, message as unknown as BufferSource));
  const secretKey = base64UrlToBytes(input.mlDsa65SecretKeyB64u);
  if (!secretKey) throw new Error("Invalid ML-DSA-65 secret key (base64url expected)");
  const mlDsa = await loadMlDsa65();
  const mlSig = mlDsa.sign(message, secretKey);
  return {
    alg: PQC_HYBRID_ALG,
    ed25519: bytesToBase64Url(edSig),
    mlDsa65: bytesToBase64Url(mlSig),
  };
}

/** Ed25519-only signature over the same domain-separated message (legacy helper). */
export async function signEd25519Only(input: {
  domain: PqcDomain;
  payload: string | Uint8Array;
  ed25519PrivateKeyJwk: JsonWebKey;
}): Promise<HybridSignatureEnvelope> {
  const message = domainSeparatedMessage(input.domain, input.payload);
  const edKey = await importEd25519Private(input.ed25519PrivateKeyJwk);
  const edSig = new Uint8Array(await crypto.subtle.sign("Ed25519", edKey, message as unknown as BufferSource));
  return { alg: "ed25519", ed25519: bytesToBase64Url(edSig) };
}

// -------------------------------------------------------------- verification

export interface VerifyHybridInput {
  domain: PqcDomain;
  payload: string | Uint8Array;
  envelope: HybridSignatureEnvelope | Record<string, unknown> | null | undefined;
  ed25519PublicKey: JsonWebKey | string;
  mlDsa65PublicKeyB64u?: string | null;
  /** Strict PQC policy: legacy Ed25519-only envelopes are rejected. */
  requirePqc?: boolean;
}

export interface VerifyHybridResult {
  valid: boolean;
  reason: VerifyHybridReason;
}

/**
 * Fail-closed hybrid verification:
 *   - envelope.alg === "ed25519+ml-dsa-65" => BOTH signatures must verify.
 *     A missing half, a tampered byte or a wrong key rejects the envelope.
 *   - envelope.alg === "ed25519" (legacy) => accepted ONLY when the envelope
 *     declares it and `requirePqc` is false. With requirePqc the legacy
 *     envelope is rejected (no silent downgrade of hybrid-marked objects).
 *   - any other alg => invalid envelope.
 */
export async function verifyHybrid(input: VerifyHybridInput): Promise<VerifyHybridResult> {
  const env = input.envelope as HybridSignatureEnvelope | null | undefined;
  if (!env || typeof env !== "object" || typeof env.alg !== "string") {
    return { valid: false, reason: "invalid_envelope" };
  }
  const message = domainSeparatedMessage(input.domain, input.payload);

  if (env.alg === PQC_HYBRID_ALG) {
    if (typeof env.ed25519 !== "string" || !env.ed25519 || typeof env.mlDsa65 !== "string" || !env.mlDsa65) {
      return { valid: false, reason: "hybrid_signature_incomplete" };
    }
    let edOk = false;
    try {
      const edKey = await importEd25519Public(input.ed25519PublicKey);
      const edSig = base64UrlToBytes(env.ed25519);
      edOk =
        !!edSig &&
        (await crypto.subtle.verify("Ed25519", edKey, edSig as unknown as BufferSource, message as unknown as BufferSource));
    } catch {
      edOk = false;
    }
    if (!edOk) return { valid: false, reason: "hybrid_ed25519_invalid" };

    if (!input.mlDsa65PublicKeyB64u) {
      return { valid: false, reason: "hybrid_signature_incomplete" };
    }
    const pub = base64UrlToBytes(input.mlDsa65PublicKeyB64u);
    const sig = base64UrlToBytes(env.mlDsa65);
    if (!pub || !sig) return { valid: false, reason: "hybrid_signature_incomplete" };
    try {
      const mlDsa = await loadMlDsa65();
      if (!mlDsa.verify(sig, message, pub)) {
        return { valid: false, reason: "hybrid_ml_dsa65_invalid" };
      }
    } catch (err) {
      if (err instanceof PqcUnavailableError) return { valid: false, reason: "pqc_unavailable" };
      return { valid: false, reason: "hybrid_ml_dsa65_invalid" };
    }
    return { valid: true, reason: "ok" };
  }

  if (env.alg === "ed25519") {
    if (input.requirePqc) return { valid: false, reason: "pqc_downgrade_rejected" };
    if (typeof env.ed25519 !== "string" || !env.ed25519) {
      return { valid: false, reason: "hybrid_signature_incomplete" };
    }
    try {
      const edKey = await importEd25519Public(input.ed25519PublicKey);
      const edSig = base64UrlToBytes(env.ed25519);
      const ok =
        !!edSig &&
        (await crypto.subtle.verify("Ed25519", edKey, edSig as unknown as BufferSource, message as unknown as BufferSource));
      return ok ? { valid: true, reason: "ok" } : { valid: false, reason: "legacy_ed25519_invalid" };
    } catch {
      return { valid: false, reason: "legacy_ed25519_invalid" };
    }
  }

  return { valid: false, reason: "invalid_envelope" };
}

/** Shape check for persisted/transported hybrid envelopes. */
export function isHybridEnvelope(value: unknown): value is HybridSignatureEnvelope {
  return (
    !!value &&
    typeof value === "object" &&
    (value as HybridSignatureEnvelope).alg === PQC_HYBRID_ALG &&
    typeof (value as HybridSignatureEnvelope).ed25519 === "string" &&
    typeof (value as HybridSignatureEnvelope).mlDsa65 === "string"
  );
}

/**
 * Low-level ML-DSA-65 verification over an arbitrary message (no domain
 * separation) — for surfaces whose canonical payload is already
 * domain-bound by its own schema (e.g. portaless-plugin-signature/v1).
 * Returns null when @noble/post-quantum is unavailable (caller fails closed).
 */
export async function verifyMlDsa65(
  message: string | Uint8Array,
  signatureB64u: string,
  publicKeyB64u: string
): Promise<boolean | null> {
  const sig = base64UrlToBytes(signatureB64u);
  const pub = base64UrlToBytes(publicKeyB64u);
  if (!sig || !pub) return false;
  try {
    const mlDsa = await loadMlDsa65();
    return mlDsa.verify(sig, typeof message === "string" ? textEncoder.encode(message) : message, pub);
  } catch (err) {
    if (err instanceof PqcUnavailableError) return null;
    return false;
  }
}

export { textDecoder, textEncoder };
