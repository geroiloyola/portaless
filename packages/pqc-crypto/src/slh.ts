// SLH-DSA (FIPS 205) long-lived timestamp seals over Gerarion GUS `gt-*`
// timestamps. Stateless-hash signatures are the conservative choice for
// artifacts that must stay verifiable for decades: their security does not
// rely on lattice assumptions.
//
// The seal binds a canonical, deterministic payload:
//   { subjectDid, contentHash, gusTimestamp: "gt-...", utcTimestamp, version }
// and is signed with slh-dsa-sha2-128s over an explicitly domain-separated
// message (`portaless-slh-dsa-timestamp/v1` + NUL + payload), so a signature
// produced for another Portaless surface can never be replayed as a seal.
// Verification is fail-closed: the expected subjectDid/contentHash/gusTimestamp
// must match byte-for-byte — a 1-second shift in gt-* or a 1-byte change in
// contentHash rejects.

import { bytesToBase64Url, base64UrlToBytes, PqcUnavailableError } from "./hybrid.js";

export const SLH_DSA_ALG = "slh-dsa-sha2-128s";
export const SLH_SEAL_SCHEMA = "portaless-gus-seal/v1";
/** Prefijo de dominio explicito del mensaje firmado por SLH-DSA. */
export const SLH_SEAL_DOMAIN = "portaless-slh-dsa-timestamp/v1";
/**
 * Gramatica canonica de un `gt-*` de Gerarion, identica a
 * `formatGusCanonicalFromUtcDate` (src/lib/gus-time.ts) y a la que publica la
 * Conformance Suite:
 *   gt-<YYYY><DY|AY>-<MM>-<DD>-<S|L|M|A|T|V|B>-<hh>:<mm>:<ss>-<SC|LC>-TCJ+0
 */
export const GUS_TIMESTAMP_RE =
  /^gt-[0-9]{4}(?:DY|AY)-[0-9]{2}-[0-9]{2}-[SLMATVB]-[0-9]{2}:[0-9]{2}:[0-9]{2}-(?:SC|LC)-TCJ\+0$/;

export interface GusSealInput {
  subjectDid: string;
  contentHash: string;
  /** Canonical GUS timestamp, e.g. "gt-2031DY-09-14-L-12:00:00-SC-TCJ+0". */
  gusTimestamp: string;
  /** ISO-8601 UTC instant the seal was emitted at. */
  utcTimestamp: string;
  version: number;
}

export interface SlhDsaTimestampSeal extends GusSealInput {
  schema: typeof SLH_SEAL_SCHEMA;
  alg: typeof SLH_DSA_ALG;
  /** Identifier of the sealing key (for key rotation/directory lookup). */
  keyId: string;
  /** SLH-DSA signature over the canonical payload (base64url). */
  signature: string;
}

export type VerifySealReason =
  | "ok"
  | "invalid_seal"
  | "invalid_gus_timestamp"
  | "subject_mismatch"
  | "content_hash_mismatch"
  | "gus_timestamp_mismatch"
  | "pqc_unavailable"
  | "signature_invalid";

const textEncoder = new TextEncoder();

/** Deterministic canonical JSON (sorted keys, no whitespace). */
export function canonicalGusSealPayload(input: GusSealInput): string {
  return JSON.stringify({
    contentHash: input.contentHash,
    gusTimestamp: input.gusTimestamp,
    subjectDid: input.subjectDid,
    utcTimestamp: input.utcTimestamp,
    version: input.version,
  });
}

/** Bytes realmente firmados/verificados: dominio + NUL + payload canonico. */
function sealedMessage(input: GusSealInput): Uint8Array {
  return textEncoder.encode(`${SLH_SEAL_DOMAIN}\u0000${canonicalGusSealPayload(input)}`);
}

export function isValidGusTimestamp(value: unknown): value is string {
  return typeof value === "string" && GUS_TIMESTAMP_RE.test(value);
}

let slhImpl: {
  keygen: (seed?: Uint8Array) => { publicKey: Uint8Array; secretKey: Uint8Array };
  sign: (msg: Uint8Array, secretKey: Uint8Array) => Uint8Array;
  verify: (sig: Uint8Array, msg: Uint8Array, publicKey: Uint8Array) => boolean;
} | null = null;

export function __resetSlhImplCacheForTests(): void {
  slhImpl = null;
}

async function loadSlh() {
  if (slhImpl) return slhImpl;
  try {
    const mod = (await import("@noble/post-quantum/slh-dsa.js")) as typeof import("@noble/post-quantum/slh-dsa.js");
    slhImpl = mod.slh_dsa_sha2_128s;
    return slhImpl;
  } catch {
    throw new PqcUnavailableError();
  }
}

export interface SlhKeyPair {
  alg: typeof SLH_DSA_ALG;
  keyId: string;
  publicKeyB64u: string;
  secretKeyB64u: string;
}

export async function generateSlhKeyPair(keyId = "slh-seal-1"): Promise<SlhKeyPair> {
  const slh = await loadSlh();
  const { publicKey, secretKey } = slh.keygen();
  return {
    alg: SLH_DSA_ALG,
    keyId,
    publicKeyB64u: bytesToBase64Url(publicKey),
    secretKeyB64u: bytesToBase64Url(secretKey),
  };
}

/** Emits a long-lived SLH-DSA seal over (contentHash + gt-* + subject). */
export async function sealGusTimestamp(input: GusSealInput & { keyId: string; secretKeyB64u: string }): Promise<SlhDsaTimestampSeal> {
  if (!isValidGusTimestamp(input.gusTimestamp)) {
    throw new Error(
      `Invalid canonical GUS timestamp: "${input.gusTimestamp}" (expected gt-YYYYMMDD-hh:mm:ss-TCJ+0)`
    );
  }
  const secretKey = base64UrlToBytes(input.secretKeyB64u);
  if (!secretKey) throw new Error("Invalid SLH-DSA secret key (base64url expected)");
  const slh = await loadSlh();
  const message = sealedMessage(input);
  const signature = slh.sign(message, secretKey);
  return {
    schema: SLH_SEAL_SCHEMA,
    alg: SLH_DSA_ALG,
    subjectDid: input.subjectDid,
    contentHash: input.contentHash,
    gusTimestamp: input.gusTimestamp,
    utcTimestamp: input.utcTimestamp,
    version: input.version,
    keyId: input.keyId,
    signature: bytesToBase64Url(signature),
  };
}

export interface VerifySealInput {
  seal: SlhDsaTimestampSeal | Record<string, unknown> | null | undefined;
  publicKeyB64u: string;
  /** Expected binding — any mismatch rejects fail-closed. */
  expected: { subjectDid: string; contentHash: string; gusTimestamp: string };
}

export interface VerifySealResult {
  valid: boolean;
  reason: VerifySealReason;
}

/** Fail-closed verification of a GUS timestamp seal against the expected binding. */
export async function verifySlhTimestampSeal(input: VerifySealInput): Promise<VerifySealResult> {
  const seal = input.seal as SlhDsaTimestampSeal | null | undefined;
  if (
    !seal ||
    typeof seal !== "object" ||
    seal.alg !== SLH_DSA_ALG ||
    seal.schema !== SLH_SEAL_SCHEMA ||
    typeof seal.signature !== "string" ||
    !seal.signature
  ) {
    return { valid: false, reason: "invalid_seal" };
  }
  if (!isValidGusTimestamp(seal.gusTimestamp)) {
    return { valid: false, reason: "invalid_gus_timestamp" };
  }
  if (seal.subjectDid !== input.expected.subjectDid) {
    return { valid: false, reason: "subject_mismatch" };
  }
  if (seal.contentHash !== input.expected.contentHash) {
    return { valid: false, reason: "content_hash_mismatch" };
  }
  if (seal.gusTimestamp !== input.expected.gusTimestamp) {
    return { valid: false, reason: "gus_timestamp_mismatch" };
  }
  const pub = base64UrlToBytes(input.publicKeyB64u);
  const sig = base64UrlToBytes(seal.signature);
  if (!pub || !sig) return { valid: false, reason: "invalid_seal" };
  const message = sealedMessage({
    subjectDid: seal.subjectDid,
    contentHash: seal.contentHash,
    gusTimestamp: seal.gusTimestamp,
    utcTimestamp: seal.utcTimestamp,
    version: seal.version,
  });
  try {
    const slh = await loadSlh();
    if (!slh.verify(sig, message, pub)) {
      return { valid: false, reason: "signature_invalid" };
    }
  } catch (err) {
    if (err instanceof PqcUnavailableError) return { valid: false, reason: "pqc_unavailable" };
    return { valid: false, reason: "signature_invalid" };
  }
  return { valid: true, reason: "ok" };
}
