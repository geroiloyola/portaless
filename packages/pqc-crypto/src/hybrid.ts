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
/** Fase 2 / Lote 2.2 (v1.9.0): sobre híbrido v2 — alg, kid, domain y digest del
 *  payload van DENTRO de los bytes canónicos firmados por ambas mitades. */
export const PQC_HYBRID_SCHEMA_V2 = "portaless-pqc-hybrid/v2";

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

/**
 * Sobre híbrido v2 (portaless-pqc-hybrid/v2): `alg`, `kid`, `domain` y
 * `payloadSha256` viajan dentro de la preimagen canónica firmada, además de
 * en el propio sobre — así cualquier sustitución post-firma rompe la firma.
 */
export interface HybridSignatureEnvelopeV2 {
  schema: typeof PQC_HYBRID_SCHEMA_V2;
  version: 2;
  alg: string;
  kid: string;
  domain: string;
  payloadSha256: string;
  ed25519: string;
  mlDsa65: string;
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

// ------------------------------------------- v2: canonical preimage (JCS)

/** JCS (RFC 8785) mínimo: claves ordenadas, sin espacios. Puro, sin imports. */
export function jcsCanonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((v) => jcsCanonicalize(v)).join(",") + "]";
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return "{" + keys.map((k) => `${JSON.stringify(k)}:${jcsCanonicalize(record[k])}`).join(",") + "}";
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? textEncoder.encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Preimagen canónica v2 firmada por ambas mitades: schema + version + alg +
 * kid + domain + payloadSha256, serializados en JCS. Cualquier alteración de
 * alg/kid/payload tras la firma cambia la preimagen y rompe ambas firmas.
 */
export function hybridV2Preimage(input: {
  alg: string;
  kid: string;
  domain: PqcDomain;
  payloadSha256Hex: string;
}): Uint8Array {
  assertPqcDomain(input.domain);
  return textEncoder.encode(
    jcsCanonicalize({
      schema: PQC_HYBRID_SCHEMA_V2,
      version: 2,
      alg: input.alg,
      kid: input.kid,
      domain: input.domain,
      payloadSha256: input.payloadSha256Hex,
    })
  );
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
/**
 * Deriva un `kid` determinista de la clave pública Ed25519 (sha256 del byte
 * crudo `x` de la JWK pública, 16 hex chars con prefijo `k-`): estable por
 * clave, sin entrada del llamador y nunca vacío.
 */
async function deriveKidFromEd25519Jwk(privateJwk: JsonWebKey): Promise<string> {
  const key = await crypto.subtle.importKey(
    "jwk",
    privateJwk as unknown as JsonWebKey,
    { name: "Ed25519" },
    true,
    ["sign"]
  );
  const pubJwk = (await crypto.subtle.exportKey("jwk", key)) as JsonWebKey;
  const x = typeof pubJwk.x === "string" ? pubJwk.x : "";
  const digest = await sha256Hex(x);
  return `k-${digest.slice(0, 16)}`;
}

/**
 * Fase 3 / Lote 3.1: la EMISIÓN POR DEFECTO pasa a sobre v2
 * (portaless-pqc-hybrid/v2, alg + kid dentro de la preimagen JCS firmada).
 * Si no se pasa `kid`, se deriva deterministamente de la clave pública
 * Ed25519 (nunca vacío ni whitespace). El formato histórico v1 queda
 * disponible explícitamente en signHybridV1 (solo fixtures/tests de
 * verificación histórica; nunca un fallback de producción).
 */
export async function signHybrid(input: {
  domain: PqcDomain;
  payload: string | Uint8Array;
  kid?: string;
  ed25519PrivateKeyJwk: JsonWebKey;
  mlDsa65SecretKeyB64u: string;
}): Promise<HybridSignatureEnvelopeV2> {
  const kid =
    typeof input.kid === "string" && input.kid.trim()
      ? input.kid
      : await deriveKidFromEd25519Jwk(input.ed25519PrivateKeyJwk);
  return signHybridV2({
    domain: input.domain,
    payload: input.payload,
    kid,
    ed25519PrivateKeyJwk: input.ed25519PrivateKeyJwk,
    mlDsa65SecretKeyB64u: input.mlDsa65SecretKeyB64u,
  });
}

/**
 * Emisión explícita v1 (portaless-pqc-hybrid/v1) — SOLO para generar fixtures
 * de verificación histórica en tests; la producción emite v2 por defecto.
 */
export async function signHybridV1(input: {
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

/**
 * Firma híbrida v2 (portaless-pqc-hybrid/v2): alg + kid + domain + digest del
 * payload quedan dentro de la preimagen canónica firmada por Ed25519 y
 * ML-DSA-65. Desde el Lote 3.1 es la emisión por defecto (signHybrid delega
 * aquí); aquí se exige `kid` explícito no vacío.
 */
export async function signHybridV2(input: {
  domain: PqcDomain;
  payload: string | Uint8Array;
  kid: string;
  ed25519PrivateKeyJwk: JsonWebKey;
  mlDsa65SecretKeyB64u: string;
}): Promise<HybridSignatureEnvelopeV2> {
  if (typeof input.kid !== "string" || !input.kid.trim()) {
    throw new Error("signHybridV2: kid is required (non-empty string)");
  }
  const payloadSha256 = await sha256Hex(input.payload);
  const message = hybridV2Preimage({
    alg: PQC_HYBRID_ALG,
    kid: input.kid,
    domain: input.domain,
    payloadSha256Hex: payloadSha256,
  });
  const edKey = await importEd25519Private(input.ed25519PrivateKeyJwk);
  const edSig = new Uint8Array(await crypto.subtle.sign("Ed25519", edKey, message as unknown as BufferSource));
  const secretKey = base64UrlToBytes(input.mlDsa65SecretKeyB64u);
  if (!secretKey) throw new Error("Invalid ML-DSA-65 secret key (base64url expected)");
  const mlDsa = await loadMlDsa65();
  const mlSig = mlDsa.sign(message, secretKey);
  return {
    schema: PQC_HYBRID_SCHEMA_V2,
    version: 2,
    alg: PQC_HYBRID_ALG,
    kid: input.kid,
    domain: input.domain,
    payloadSha256,
    ed25519: bytesToBase64Url(edSig),
    mlDsa65: bytesToBase64Url(mlSig),
  };
}

// -------------------------------------------------------------- verification

export interface VerifyHybridInput {
  domain: PqcDomain;
  payload: string | Uint8Array;
  envelope: HybridSignatureEnvelope | HybridSignatureEnvelopeV2 | Record<string, unknown> | null | undefined;
  ed25519PublicKey: JsonWebKey | string;
  mlDsa65PublicKeyB64u?: string | null;
  /** Strict PQC policy: legacy Ed25519-only envelopes are rejected. */
  requirePqc?: boolean;
  /**
   * Minimum envelope version accepted (Fase 2 / Lote 2.2). Default 1: v1
   * envelopes keep working. With `minVersion: 2`, any v1/legacy envelope is
   * rejected fail-closed (no silent downgrade) — ready for v2.0.0 policies.
   */
  minVersion?: 1 | 2;
}

export interface VerifyHybridResult {
  valid: boolean;
  reason: VerifyHybridReason;
}

/** Verifies BOTH halves over `message`; any missing/tampered half rejects. */
async function verifyBothHalves(
  message: Uint8Array,
  env: { ed25519?: string; mlDsa65?: string },
  input: VerifyHybridInput
): Promise<VerifyHybridResult> {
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

/**
 * Fail-closed hybrid verification with deterministic version dispatch:
 *   - envelope v2 (schema "portaless-pqc-hybrid/v2" o version: 2): alg, kid,
 *     domain y payloadSha256 se re-derivan de la preimagen canónica firmada;
 *     NUNCA hay fallback a v1. alg/kid ausentes o alterados, versión
 *     desconocida o cualquiera de las dos mitades inválida => rechazo.
 *   - envelope v1 (sin schema/version, o version: 1): comportamiento
 *     histórico intacto (alg "ed25519+ml-dsa-65" exige ambas firmas; legacy
 *     "ed25519" solo con requirePqc falso).
 *   - `minVersion: 2` rechaza cualquier sobre v1/legacy (pqc_downgrade_rejected).
 */
export async function verifyHybrid(input: VerifyHybridInput): Promise<VerifyHybridResult> {
  if (input.minVersion !== undefined && input.minVersion !== 1 && input.minVersion !== 2) {
    return { valid: false, reason: "invalid_envelope" };
  }
  const env = input.envelope as (HybridSignatureEnvelope & Record<string, unknown>) | null | undefined;
  if (!env || typeof env !== "object" || typeof env.alg !== "string") {
    return { valid: false, reason: "invalid_envelope" };
  }
  const envAny = env as Record<string, unknown>;
  const declaredSchema = envAny.schema;
  const declaredVersion = envAny.version;
  // Dispatch estricto y consistente: v2 exige AMBOS campos (schema v2 + version 2);
  // v1 es el formato histórico sin schema/version (o con ellos explícitos v1).
  const isV2 = declaredSchema === PQC_HYBRID_SCHEMA_V2 && declaredVersion === 2;
  const isV1 =
    (declaredSchema === undefined || declaredSchema === PQC_HYBRID_SCHEMA) &&
    (declaredVersion === undefined || declaredVersion === 1);
  if (!isV2 && !isV1) {
    // Versión/schema desconocido o inconsistente: fail-closed, sin fallback.
    return { valid: false, reason: "invalid_envelope" };
  }
  if ((input.minVersion ?? 1) === 2 && !isV2) {
    return { valid: false, reason: "pqc_downgrade_rejected" };
  }

  if (isV2) {
    // v2: alg y kid dentro de los bytes firmados; validar forma antes de firmar.
    if (envAny.alg !== PQC_HYBRID_ALG) return { valid: false, reason: "invalid_envelope" };
    if (typeof envAny.kid !== "string" || !envAny.kid) return { valid: false, reason: "invalid_envelope" };
    if (typeof envAny.domain !== "string" || !(PQC_DOMAINS as readonly string[]).includes(envAny.domain)) {
      return { valid: false, reason: "unknown_domain" };
    }
    if (envAny.domain !== input.domain) return { valid: false, reason: "unknown_domain" };
    const payloadSha256 = await sha256Hex(input.payload);
    if (envAny.payloadSha256 !== payloadSha256) {
      // El payload cambió tras la firma: la preimagen ya no coincide.
      return { valid: false, reason: "hybrid_signature_incomplete" };
    }
    const message = hybridV2Preimage({
      alg: envAny.alg,
      kid: envAny.kid,
      domain: envAny.domain as PqcDomain,
      payloadSha256Hex: payloadSha256,
    });
    return verifyBothHalves(message, env, input);
  }

  const message = domainSeparatedMessage(input.domain, input.payload);

  if (env.alg === PQC_HYBRID_ALG) {
    return verifyBothHalves(message, env, input);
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

/** Shape check for persisted/transported hybrid envelopes (v1). */
export function isHybridEnvelope(value: unknown): value is HybridSignatureEnvelope {
  return (
    !!value &&
    typeof value === "object" &&
    (value as HybridSignatureEnvelope).alg === PQC_HYBRID_ALG &&
    typeof (value as HybridSignatureEnvelope).ed25519 === "string" &&
    typeof (value as HybridSignatureEnvelope).mlDsa65 === "string"
  );
}

/** Shape check for v2 envelopes (portaless-pqc-hybrid/v2). */
export function isHybridEnvelopeV2(value: unknown): value is HybridSignatureEnvelopeV2 {
  const v = value as HybridSignatureEnvelopeV2 | null;
  return (
    !!v &&
    typeof v === "object" &&
    v.schema === PQC_HYBRID_SCHEMA_V2 &&
    v.version === 2 &&
    v.alg === PQC_HYBRID_ALG &&
    typeof v.kid === "string" &&
    !!v.kid &&
    typeof v.ed25519 === "string" &&
    typeof v.mlDsa65 === "string"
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
