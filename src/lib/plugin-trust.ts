// Isomorphic cryptographic plugin signature & trust-tier verifier
// (Web Crypto Ed25519 + SHA-256, zero Node/functions imports).
// Compatible byte-for-byte with `portaless-plugin-signature/v1`.
//
// All cryptographic primitives (canonical JSON, did:key, base58/base64url,
// Ed25519 verify, SHA-256) live in ./ed25519-signing-core.mjs and are
// re-exported here unchanged, so release-manifest verification
// (core-upgrade-core.mjs) and plugin verification share ONE implementation.
import {
  OFFICIAL_PLUGIN_SIGNING_DIDS,
  canonicalJson,
  toHex,
  verifyEd25519Signature,
} from "./ed25519-signing-core.mjs";

export {
  OFFICIAL_PLUGIN_SIGNING_DIDS,
  base58Decode,
  base58Encode,
  canonicalJson,
  decodeBase64Url,
  didKeyToRawEd25519,
  encodeBase64Url,
  rawEd25519ToDidKey,
  sha256Hex,
  timingSafeEqualHex,
  toHex,
  verifyEd25519Signature,
} from "./ed25519-signing-core.mjs";

export const PLUGIN_SIGNATURE_SCHEMA = "portaless-plugin-signature/v1";

/**
 * Canonical payload of a portaless-plugin-signature/v1 envelope (the exact
 * bytes the Ed25519 signature covers, and — for hybrid v0.9.0 envelopes —
 * the same bytes the ML-DSA-65 half covers). Pure: no crypto, no deps.
 */
export function buildPluginSignatureCanonical(envelope: PluginSignatureEnvelope): string {
  return canonicalJson({
    schema: envelope.schema,
    pluginId: envelope.pluginId,
    version: envelope.version,
    trustTier: envelope.trustTier,
    publisherDid: envelope.publisherDid,
    files: envelope.files,
    signedAt: envelope.signedAt,
  });
}

export type PluginTrustTier = "official" | "certified" | "verified" | "community" | "invalid";

export interface PluginPublisherInfo {
  name?: string;
  github?: string;
  did?: string;
}

export interface VerifiablePluginManifest {
  id?: string;
  name?: string;
  version?: string;
  entry?: string;
  trustTier?: string;
  publisher?: PluginPublisherInfo;
}

export interface PluginSignatureEnvelope {
  schema?: string;
  pluginId?: string;
  version?: string;
  trustTier?: string;
  publisherDid?: string;
  files?: Record<string, string>;
  signedAt?: string;
  algorithm?: string;
  signature?: string;
  /** v0.9.0 hibrido: firma ML-DSA-65 sobre el MISMO canonico v1 (base64url). */
  mlDsa65?: string;
  /** Clave publica ML-DSA-65 del publicador (base64url). */
  mlDsa65PublicKey?: string;
}

export interface VerifyPluginTrustInput {
  manifest: VerifiablePluginManifest | Record<string, unknown>;
  signatureEnvelope?: PluginSignatureEnvelope | Record<string, unknown> | null;
  fileContents?: Record<string, string | Uint8Array>;
  officialDids?: readonly string[];
  certifiedDids?: readonly string[];
}

export interface PluginVerificationResult {
  valid: boolean;
  effectiveTier: PluginTrustTier;
  declaredTier: string | null;
  publisherDid: string | null;
  pluginId: string | null;
  version: string | null;
  reasons: string[];
}

export interface TrustBadgeMeta {
  label: string;
  description: string;
  tone: PluginTrustTier;
}

function toUint8Array(input: string | Uint8Array): Uint8Array {
  if (typeof input === "string") {
    return new TextEncoder().encode(input);
  }
  return input;
}

export function getTrustBadgeMeta(tier: PluginTrustTier): TrustBadgeMeta {
  switch (tier) {
    case "official":
      return {
        label: "Oficial",
        description: "Firmado por la clave oficial de Portaless (Ed25519 + did:key).",
        tone: "official",
      };
    case "certified":
      return {
        label: "Certificado",
        description: "Firmado por un publicador certificado y auditado.",
        tone: "certified",
      };
    case "verified":
      return {
        label: "Verificado",
        description: "Firma Ed25519 válida vinculada al DID del publicador.",
        tone: "verified",
      };
    case "community":
      return {
        label: "Comunidad",
        description: "Plugin comunitario sin firma criptográfica.",
        tone: "community",
      };
    case "invalid":
    default:
      return {
        label: "Firma inválida",
        description: "Firma o hashes inválidos, o intento de suplantación de nivel.",
        tone: "invalid",
      };
  }
}

export async function verifyPluginTrust(
  input: VerifyPluginTrustInput
): Promise<PluginVerificationResult> {
  const manifest = (input?.manifest ?? {}) as VerifiablePluginManifest;
  const pluginId =
    typeof manifest.id === "string" && manifest.id.trim()
      ? manifest.id.trim()
      : typeof manifest.name === "string" && manifest.name.trim()
        ? manifest.name.trim()
        : null;
  const version =
    typeof manifest.version === "string" && manifest.version.trim()
      ? manifest.version.trim()
      : null;
  const declaredTier =
    typeof manifest.trustTier === "string" && manifest.trustTier.trim()
      ? manifest.trustTier.trim()
      : null;
  const manifestPublisherDid =
    typeof manifest.publisher?.did === "string" && manifest.publisher.did.trim()
      ? manifest.publisher.did.trim()
      : null;

  const fail = (
    reasons: string[],
    publisherDid: string | null = manifestPublisherDid
  ): PluginVerificationResult => ({
    valid: false,
    effectiveTier: "invalid",
    declaredTier,
    publisherDid,
    pluginId,
    version,
    reasons,
  });

  if (!pluginId || !version) {
    return fail(["invalid_manifest_metadata"]);
  }

  const envelope = input?.signatureEnvelope as PluginSignatureEnvelope | null | undefined;
  if (!envelope) {
    if (declaredTier === "official" || declaredTier === "certified") {
      return fail(["unsigned_privileged_tier"]);
    }
    return {
      valid: true,
      effectiveTier: "community",
      declaredTier,
      publisherDid: manifestPublisherDid,
      pluginId,
      version,
      reasons: ["unsigned_community_plugin"],
    };
  }

  const envelopeDid =
    typeof envelope.publisherDid === "string" && envelope.publisherDid.trim()
      ? envelope.publisherDid.trim()
      : null;

  if (envelope.schema !== PLUGIN_SIGNATURE_SCHEMA) {
    return fail(["unsupported_signature_schema"], envelopeDid);
  }
  if (envelope.algorithm && envelope.algorithm !== "Ed25519" && envelope.algorithm !== "ed25519+ml-dsa-65") {
    return fail(["unsupported_signature_algorithm"], envelopeDid);
  }
  // v0.9.0 PQC: un sobre hibrido NO puede declararse valido desde el nucleo
  // satelite zero-deps (la mitad ML-DSA-65 exige @noble en el runtime del
  // nodo). Fail-closed aqui; la verificacion completa (AMBAS mitades) vive
  // en functions/admin/api/plugins/verify.js.
  if (envelope.algorithm === "ed25519+ml-dsa-65") {
    return fail(["pqc_requires_node_verification"], envelopeDid);
  }
  if (envelope.pluginId !== pluginId) {
    return fail(["plugin_id_mismatch"], envelopeDid);
  }
  if (envelope.version !== version) {
    return fail(["version_mismatch"], envelopeDid);
  }
  if (declaredTier !== null && envelope.trustTier !== declaredTier) {
    return fail(["trust_tier_mismatch"], envelopeDid);
  }
  if (!envelopeDid || !manifestPublisherDid || manifestPublisherDid !== envelopeDid) {
    return fail(["publisher_did_mismatch"], envelopeDid);
  }
  if (!envelope.files || typeof envelope.files !== "object" || Array.isArray(envelope.files)) {
    return fail(["missing_signed_files"], envelopeDid);
  }
  const requiredEntry = typeof manifest.entry === "string" && manifest.entry.trim() ? manifest.entry.trim() : "dist/plugin-entry.js";
  if (!envelope.files["manifest.json"] || !envelope.files[requiredEntry]) {
    return fail(["missing_required_signed_file_entries"], envelopeDid);
  }
  if (typeof envelope.signedAt !== "string" || !envelope.signedAt.trim()) {
    return fail(["missing_signed_at"], envelopeDid);
  }
  if (typeof envelope.signature !== "string" || !envelope.signature.trim()) {
    return fail(["missing_signature"], envelopeDid);
  }

  // Verify SHA-256 hashes when fileContents are provided
  if (input.fileContents) {
    for (const [relPath, expectedHash] of Object.entries(envelope.files)) {
      const content = input.fileContents[relPath];
      if (content === undefined || content === null) {
        return fail([`missing_signed_file:${relPath}`], envelopeDid);
      }
      const digest = await crypto.subtle.digest(
        "SHA-256",
        toUint8Array(content) as unknown as BufferSource
      );
      const actualHash = toHex(digest);
      if (actualHash !== expectedHash) {
        return fail([`hash_mismatch:${relPath}`], envelopeDid);
      }
    }
  }

  // Reconstruct exact canonical payload from portaless-plugin-signature/v1
  const canonical = buildPluginSignatureCanonical(envelope);

  let sigOk = false;
  try {
    sigOk = await verifyEd25519Signature(
      envelopeDid,
      new TextEncoder().encode(canonical),
      envelope.signature
    );
  } catch {
    sigOk = false;
  }

  if (!sigOk) {
    return fail(["invalid_ed25519_signature"], envelopeDid);
  }

  const officialSet = new Set<string>(input.officialDids ?? OFFICIAL_PLUGIN_SIGNING_DIDS);
  const certifiedSet = new Set<string>(input.certifiedDids ?? []);

  if (declaredTier === "official") {
    if (!officialSet.has(envelopeDid)) {
      return fail(["unauthorized_official_tier"], envelopeDid);
    }
    return {
      valid: true,
      effectiveTier: "official",
      declaredTier,
      publisherDid: envelopeDid,
      pluginId,
      version,
      reasons: ["verified_official_signature"],
    };
  }

  if (declaredTier === "certified") {
    if (!certifiedSet.has(envelopeDid)) {
      return fail(["unauthorized_certified_tier"], envelopeDid);
    }
    return {
      valid: true,
      effectiveTier: "certified",
      declaredTier,
      publisherDid: envelopeDid,
      pluginId,
      version,
      reasons: ["verified_certified_signature"],
    };
  }

  if (declaredTier && declaredTier !== "verified" && declaredTier !== "community") {
    return fail(["unknown_trust_tier"], envelopeDid);
  }

  return {
    valid: true,
    effectiveTier: "verified",
    declaredTier,
    publisherDid: envelopeDid,
    pluginId,
    version,
    reasons: ["verified_publisher_signature"],
  };
}
