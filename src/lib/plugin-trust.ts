// Isomorphic cryptographic plugin signature & trust-tier verifier
// (Web Crypto Ed25519 + SHA-256, zero Node/functions imports).
// Compatible byte-for-byte with `portaless-plugin-signature/v1`.

export const OFFICIAL_PLUGIN_SIGNING_DIDS = [
  "did:key:z6MkrYPryAQgcdExSwCquabDzHjfKunpeLpZT9rgjD8Uo8WC", // gitleaks:allow
  "did:key:z6MkoLCsLN3TxQNZwP9jqJbws4fmnt93RNDqiCy22Vn93jtW", // gitleaks:allow
] as const;

export const PLUGIN_SIGNATURE_SCHEMA = "portaless-plugin-signature/v1";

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

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58Decode(str: string): Uint8Array {
  if (!str) throw new Error("Empty base58 string");
  let num = 0n;
  for (const ch of str) {
    const idx = BASE58_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error(`Invalid base58 character: ${ch}`);
    num = num * 58n + BigInt(idx);
  }
  const bytes: number[] = [];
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

function decodeBase64Url(b64url: string): Uint8Array {
  const padLen = (4 - (b64url.length % 4)) % 4;
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let hex = "";
  for (let i = 0; i < view.length; i++) {
    hex += view[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function toUint8Array(input: string | Uint8Array): Uint8Array {
  if (typeof input === "string") {
    return new TextEncoder().encode(input);
  }
  return input;
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function didKeyToRawEd25519(did: string): Uint8Array {
  if (typeof did !== "string" || !did.startsWith("did:key:z")) {
    throw new Error("invalid_did_key_format");
  }
  const decoded = base58Decode(did.slice("did:key:z".length));
  if (decoded.length !== 34 || decoded[0] !== 0xed || decoded[1] !== 0x01) {
    throw new Error("invalid_did_key_multicodec");
  }
  return decoded.slice(2);
}

async function verifyEd25519Signature(
  did: string,
  payloadBytes: Uint8Array,
  signatureB64Url: string
): Promise<boolean> {
  const rawPub = didKeyToRawEd25519(did);
  const sigBytes = decodeBase64Url(signatureB64Url);
  if (sigBytes.length !== 64) return false;
  const pubKey = await crypto.subtle.importKey(
    "raw",
    rawPub as unknown as BufferSource,
    { name: "Ed25519" },
    false,
    ["verify"]
  );
  return crypto.subtle.verify(
    "Ed25519",
    pubKey,
    sigBytes as unknown as BufferSource,
    payloadBytes as unknown as BufferSource
  );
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
  if (envelope.algorithm && envelope.algorithm !== "Ed25519") {
    return fail(["unsupported_signature_algorithm"], envelopeDid);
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
  const payload = {
    schema: envelope.schema,
    pluginId: envelope.pluginId,
    version: envelope.version,
    trustTier: envelope.trustTier,
    publisherDid: envelope.publisherDid,
    files: envelope.files,
    signedAt: envelope.signedAt,
  };
  const canonical = canonicalJson(payload);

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
