// Test-only helper for building historical v1 read-only verification fixtures.
// v2.1.0 (Phase 4): public v1 emission APIs (signHybridV1, sealGusTimestamp) are
// retired from @portaless/pqc-crypto; this helper lives strictly inside tests/
// so historical read-only verification paths remain thoroughly tested.

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";
import {
  PQC_HYBRID_ALG,
  SLH_DSA_ALG,
  SLH_SEAL_DOMAIN,
  SLH_SEAL_SCHEMA,
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalGusSealPayload,
  domainSeparatedMessage,
  isValidGusTimestamp,
  type GusSealInput,
  type HybridSignatureEnvelope,
  type PqcDomain,
  type SlhDsaTimestampSeal,
} from "@portaless/pqc-crypto";
import { formatGusCanonicalFromUtcDate } from "../../../src/lib/gus-time";

const textEncoder = new TextEncoder();

/** Test-only helper for historical v1 read-only UTC->gt-* fixtures. */
export function formatHistoricalGusV1UtcFixture(input?: string | Date | number | null): string | null {
  if (input === null || input === undefined || input === "") return null;
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return null;
  return `gt-${formatGusCanonicalFromUtcDate(date)}`;
}

export async function buildHistoricalHybridV1Fixture(input: {
  domain: PqcDomain;
  payload: string | Uint8Array;
  ed25519PrivateKeyJwk: JsonWebKey;
  mlDsa65SecretKeyB64u: string;
}): Promise<HybridSignatureEnvelope> {
  const message = domainSeparatedMessage(input.domain, input.payload);
  const edKey = await crypto.subtle.importKey(
    "jwk",
    input.ed25519PrivateKeyJwk,
    { name: "Ed25519" } as Algorithm,
    false,
    ["sign"]
  );
  const edSig = new Uint8Array(
    await crypto.subtle.sign("Ed25519", edKey, message as unknown as BufferSource)
  );
  const secretKey = base64UrlToBytes(input.mlDsa65SecretKeyB64u);
  if (!secretKey) throw new Error("Invalid ML-DSA-65 secret key (base64url expected)");
  const mlSig = ml_dsa65.sign(message, secretKey);
  return {
    alg: PQC_HYBRID_ALG,
    ed25519: bytesToBase64Url(edSig),
    mlDsa65: bytesToBase64Url(mlSig),
  };
}

export async function buildHistoricalSlhV1SealFixture(
  input: GusSealInput & { keyId: string; secretKeyB64u: string }
): Promise<SlhDsaTimestampSeal> {
  if (!isValidGusTimestamp(input.gusTimestamp)) {
    throw new Error(`Invalid canonical GUS timestamp: "${input.gusTimestamp}"`);
  }
  const secretKey = base64UrlToBytes(input.secretKeyB64u);
  if (!secretKey) throw new Error("Invalid SLH-DSA secret key (base64url expected)");
  const message = textEncoder.encode(`${SLH_SEAL_DOMAIN}\u0000${canonicalGusSealPayload(input)}`);
  const signature = slh_dsa_sha2_128s.sign(message, secretKey);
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
