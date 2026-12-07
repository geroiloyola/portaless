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

// ============================================================================
// v1.3.0 (Phase 0 — Applins for Portaless):
//   - portaless-plugin-signature/v2 (alg + kid + keys bound inside signed bytes)
//   - Dual verifier v1 | v2 (read-only legacy_v1 + strict verified_v2_hybrid)
//   - portaless-applins-index/v1 (F-Droid style signed catalog, hybrid PQC only)
// Zero external dependencies: ML-DSA-65 verification is injected by Node callers
// via options.verifyMlDsa65 (fail-closed "pqc_unavailable" when omitted).
// ============================================================================

export const PLUGIN_SIGNATURE_V2_SCHEMA = "portaless-plugin-signature/v2";
export const PLUGIN_SIGNATURE_V2_DOMAIN = "portaless-plugin-signature/v2\n";
export const APPLINS_INDEX_SCHEMA = "portaless-applins-index/v1";
export const APPLINS_INDEX_DOMAIN = "portaless-applins-index/v1\n";
export const APPLINS_HYBRID_ALG = "ed25519+ml-dsa-65";

export interface PluginSignatureV2FileEntry {
  path: string;
  sha256: string;
}

export interface PluginSignatureV2PluginMeta {
  id: string;
  version: string;
  coreMinVersion: string;
  capabilities: string[];
}

export interface PluginSignatureV2Envelope {
  schema: typeof PLUGIN_SIGNATURE_V2_SCHEMA;
  alg: string;
  kid: string;
  publisherDid: string;
  ed25519PublicKey: string;
  mlDsa65PublicKey?: string;
  plugin: PluginSignatureV2PluginMeta;
  files: PluginSignatureV2FileEntry[];
  signedAt: string;
  signatures: {
    ed25519?: string;
    mlDsa65?: string;
  };
}

export interface ApplinsCatalogEntry {
  id: string;
  name: string;
  category?: string;
  summary?: string;
  version: string;
  capabilities: string[];
  egress?: "none" | "declared" | string;
  signature: PluginSignatureV2Envelope | PluginSignatureEnvelope | Record<string, unknown>;
}

export interface ApplinsIndexV1 {
  schema: typeof APPLINS_INDEX_SCHEMA;
  repoId: string;
  name: string;
  publisherDid: string;
  alg: string;
  kid: string;
  ed25519PublicKey: string;
  mlDsa65PublicKey: string;
  updatedAt: string;
  applins: ApplinsCatalogEntry[];
  signatures: {
    ed25519?: string;
    mlDsa65?: string;
  };
}

export type VerifyEd25519Callback = (
  payloadBytes: Uint8Array,
  signatureB64u: string,
  publicKeyOrDid: string
) => Promise<boolean> | boolean;

export type VerifyMlDsa65Callback = (
  payloadBytes: Uint8Array,
  signatureB64u: string,
  publicKeyB64u: string
) => Promise<boolean | null> | boolean | null;

export interface VerifyPluginSignatureOptions {
  /** Require hybrid PQC (default true for v2; set true to reject legacy v1 too). */
  requirePqc?: boolean;
  /** Optional pinned ML-DSA-65 public key (base64url) for anti-substitution. */
  expectedMlDsa65PublicKey?: string | null;
  /** Optional custom Ed25519 verifier; defaults to Web Crypto did:key verifier. */
  verifyEd25519?: VerifyEd25519Callback;
  /** Injected ML-DSA-65 verifier (Node callers inject from @portaless/pqc-crypto). */
  verifyMlDsa65?: VerifyMlDsa65Callback;
}

export interface VerifyPluginSignatureResult {
  ok: boolean;
  reason: string;
  schema: string | null;
  trustTier: "verified_v2_hybrid" | "legacy_v1" | "untrusted";
  alg?: string;
  kid?: string;
  publisherDid: string | null;
  pluginId: string | null;
  version: string | null;
}

export interface VerifyApplinsIndexOptions extends VerifyPluginSignatureOptions {
  expectedPublisherDid?: string | null;
  expectedFingerprint?: string | null;
}

export interface VerifyApplinsEntryStatus {
  id: string;
  name: string;
  version: string;
  category: string;
  summary: string;
  capabilities: string[];
  egress: string;
  ok: boolean;
  reason: string;
  trustTier: "verified_v2_hybrid" | "legacy_v1" | "untrusted";
}

export interface VerifyApplinsIndexResult {
  ok: boolean;
  reason: string;
  repoId: string | null;
  name: string | null;
  publisherDid: string | null;
  fingerprint: string | null;
  updatedAt: string | null;
  validEntries: number;
  invalidEntries: number;
  entries: VerifyApplinsEntryStatus[];
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Deterministic canonical UTF-8 payload for portaless-plugin-signature/v2.
 * Binds schema, alg, kid, publisherDid, both public keys, plugin metadata,
 * files, and signedAt — excluding ONLY `signatures`.
 */
export function buildPluginSignatureV2Canonical(
  envelope: Pick<
    PluginSignatureV2Envelope,
    | "schema"
    | "alg"
    | "kid"
    | "publisherDid"
    | "ed25519PublicKey"
    | "mlDsa65PublicKey"
    | "plugin"
    | "files"
    | "signedAt"
  >
): string {
  const payload: Record<string, unknown> = {
    schema: envelope.schema,
    alg: envelope.alg,
    kid: envelope.kid,
    publisherDid: envelope.publisherDid,
    ed25519PublicKey: envelope.ed25519PublicKey,
    ...(envelope.mlDsa65PublicKey !== undefined
      ? { mlDsa65PublicKey: envelope.mlDsa65PublicKey }
      : {}),
    plugin: {
      id: envelope.plugin.id,
      version: envelope.plugin.version,
      coreMinVersion: envelope.plugin.coreMinVersion,
      capabilities: [...envelope.plugin.capabilities],
    },
    files: envelope.files.map((f) => ({ path: f.path, sha256: f.sha256 })),
    signedAt: envelope.signedAt,
  };
  return `${PLUGIN_SIGNATURE_V2_DOMAIN}${canonicalJson(payload)}`;
}

/**
 * Deterministic canonical UTF-8 payload for portaless-applins-index/v1.
 * Excludes ONLY `signatures`.
 */
export function buildApplinsIndexCanonical(
  index: Omit<ApplinsIndexV1, "signatures">
): string {
  const payload = {
    schema: index.schema,
    repoId: index.repoId,
    name: index.name,
    publisherDid: index.publisherDid,
    alg: index.alg,
    kid: index.kid,
    ed25519PublicKey: index.ed25519PublicKey,
    mlDsa65PublicKey: index.mlDsa65PublicKey,
    updatedAt: index.updatedAt,
    applins: index.applins,
  };
  return `${APPLINS_INDEX_DOMAIN}${canonicalJson(payload)}`;
}

/**
 * Deterministic SHA-256 fingerprint for TOFU pinning of an Applins repository publisher.
 */
export async function computePublisherFingerprint(input: {
  publisherDid: string;
  ed25519PublicKey: string;
  mlDsa65PublicKey: string;
}): Promise<string> {
  const material = canonicalJson({
    publisherDid: input.publisherDid,
    ed25519PublicKey: input.ed25519PublicKey,
    mlDsa65PublicKey: input.mlDsa65PublicKey,
  });
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(material) as unknown as BufferSource
  );
  return `sha256:${toHex(digest)}`;
}

async function verifyEd25519Half(
  payloadBytes: Uint8Array,
  signatureB64u: string,
  publisherDid: string,
  ed25519PublicKey: string,
  customVerifier?: VerifyEd25519Callback
): Promise<boolean> {
  if (customVerifier) {
    return Boolean(await customVerifier(payloadBytes, signatureB64u, ed25519PublicKey));
  }
  if (publisherDid.startsWith("did:key:z")) {
    return verifyEd25519Signature(publisherDid, payloadBytes, signatureB64u);
  }
  return false;
}

/**
 * Dual verifier dispatching strictly by `envelope.schema`:
 * - `portaless-plugin-signature/v1` -> read-only legacy verification (`legacy_v1`)
 * - `portaless-plugin-signature/v2` -> strict fail-closed verification (`verified_v2_hybrid`)
 */
export async function verifyPluginSignature(
  rawEnvelope: unknown,
  options: VerifyPluginSignatureOptions = {}
): Promise<VerifyPluginSignatureResult> {
  if (!rawEnvelope || typeof rawEnvelope !== "object" || Array.isArray(rawEnvelope)) {
    return {
      ok: false,
      reason: "invalid_envelope",
      schema: null,
      trustTier: "untrusted",
      publisherDid: null,
      pluginId: null,
      version: null,
    };
  }

  const env = rawEnvelope as Record<string, unknown>;
  const schema = typeof env.schema === "string" ? env.schema : null;

  // --- Legacy v1 read-only path ---
  if (schema === PLUGIN_SIGNATURE_SCHEMA) {
    const publisherDid = isNonEmptyString(env.publisherDid) ? env.publisherDid.trim() : null;
    const pluginId = isNonEmptyString(env.pluginId) ? env.pluginId.trim() : null;
    const version = isNonEmptyString(env.version) ? env.version.trim() : null;

    if (options.requirePqc === true) {
      return {
        ok: false,
        reason: "pqc_downgrade_rejected",
        schema,
        trustTier: "untrusted",
        publisherDid,
        pluginId,
        version,
      };
    }

    if (!publisherDid || !pluginId || !version || !isNonEmptyString(env.signature) || !isNonEmptyString(env.signedAt)) {
      return {
        ok: false,
        reason: "invalid_v1_envelope",
        schema,
        trustTier: "untrusted",
        publisherDid,
        pluginId,
        version,
      };
    }

    const canonical = buildPluginSignatureCanonical(env as PluginSignatureEnvelope);
    const bytes = new TextEncoder().encode(canonical);
    let ok = false;
    try {
      ok = options.verifyEd25519
        ? Boolean(await options.verifyEd25519(bytes, env.signature as string, publisherDid))
        : await verifyEd25519Signature(publisherDid, bytes, env.signature as string);
    } catch {
      ok = false;
    }

    if (!ok) {
      return {
        ok: false,
        reason: "invalid_ed25519_signature",
        schema,
        trustTier: "untrusted",
        publisherDid,
        pluginId,
        version,
      };
    }

    return {
      ok: true,
      reason: "ok",
      schema,
      trustTier: "legacy_v1",
      alg: "ed25519",
      publisherDid,
      pluginId,
      version,
    };
  }

  // --- Strict v2 path ---
  if (schema !== PLUGIN_SIGNATURE_V2_SCHEMA) {
    return {
      ok: false,
      reason: "unsupported_schema",
      schema,
      trustTier: "untrusted",
      publisherDid: isNonEmptyString(env.publisherDid) ? env.publisherDid.trim() : null,
      pluginId: null,
      version: null,
    };
  }

  const alg = isNonEmptyString(env.alg) ? env.alg.trim() : "";
  const kid = isNonEmptyString(env.kid) ? env.kid.trim() : "";
  const publisherDid = isNonEmptyString(env.publisherDid) ? env.publisherDid.trim() : null;
  const pluginObj = env.plugin && typeof env.plugin === "object" && !Array.isArray(env.plugin)
    ? (env.plugin as Record<string, unknown>)
    : null;
  const pluginId = pluginObj && isNonEmptyString(pluginObj.id) ? pluginObj.id.trim() : null;
  const version = pluginObj && isNonEmptyString(pluginObj.version) ? pluginObj.version.trim() : null;
  const coreMinVersion = pluginObj && isNonEmptyString(pluginObj.coreMinVersion) ? pluginObj.coreMinVersion.trim() : null;
  const capabilities = pluginObj && Array.isArray(pluginObj.capabilities) && pluginObj.capabilities.every((c) => typeof c === "string")
    ? (pluginObj.capabilities as string[])
    : null;

  const failV2 = (reason: string): VerifyPluginSignatureResult => ({
    ok: false,
    reason,
    schema,
    trustTier: "untrusted",
    alg: alg || undefined,
    kid: kid || undefined,
    publisherDid,
    pluginId,
    version,
  });

  const requirePqc = options.requirePqc !== false;
  if (alg === "ed25519") {
    if (requirePqc) return failV2("pqc_downgrade_rejected");
  } else if (alg !== APPLINS_HYBRID_ALG) {
    return failV2("unsupported_alg");
  }

  if (!kid || !publisherDid || !isNonEmptyString(env.ed25519PublicKey) || !isNonEmptyString(env.signedAt)) {
    return failV2("invalid_v2_envelope");
  }
  if (!pluginId || !version || !coreMinVersion || !capabilities) {
    return failV2("invalid_v2_plugin_meta");
  }
  if (
    !Array.isArray(env.files) ||
    env.files.length === 0 ||
    !env.files.every(
      (f) =>
        f &&
        typeof f === "object" &&
        isNonEmptyString((f as Record<string, unknown>).path) &&
        isNonEmptyString((f as Record<string, unknown>).sha256)
    )
  ) {
    return failV2("invalid_v2_files");
  }

  const sigs = env.signatures && typeof env.signatures === "object" && !Array.isArray(env.signatures)
    ? (env.signatures as Record<string, unknown>)
    : null;
  if (!sigs || !isNonEmptyString(sigs.ed25519)) {
    return failV2("hybrid_signature_incomplete");
  }

  const isHybrid = alg === APPLINS_HYBRID_ALG;
  if (isHybrid) {
    if (!isNonEmptyString(env.mlDsa65PublicKey) || !isNonEmptyString(sigs.mlDsa65)) {
      return failV2("hybrid_signature_incomplete");
    }
    if (options.expectedMlDsa65PublicKey && env.mlDsa65PublicKey !== options.expectedMlDsa65PublicKey) {
      return failV2("pqc_key_mismatch");
    }
  }

  const canonical = buildPluginSignatureV2Canonical({
    schema: PLUGIN_SIGNATURE_V2_SCHEMA,
    alg,
    kid,
    publisherDid,
    ed25519PublicKey: env.ed25519PublicKey as string,
    mlDsa65PublicKey: isNonEmptyString(env.mlDsa65PublicKey) ? (env.mlDsa65PublicKey as string) : undefined,
    plugin: { id: pluginId, version, coreMinVersion, capabilities },
    files: env.files as PluginSignatureV2FileEntry[],
    signedAt: env.signedAt as string,
  });
  const payloadBytes = new TextEncoder().encode(canonical);

  let edOk = false;
  try {
    edOk = await verifyEd25519Half(
      payloadBytes,
      sigs.ed25519 as string,
      publisherDid,
      env.ed25519PublicKey as string,
      options.verifyEd25519
    );
  } catch {
    edOk = false;
  }
  if (!edOk) return failV2("hybrid_ed25519_invalid");

  if (isHybrid) {
    if (typeof options.verifyMlDsa65 !== "function") {
      return failV2("pqc_unavailable");
    }
    let mlOk: boolean | null = null;
    try {
      mlOk = await options.verifyMlDsa65(
        payloadBytes,
        sigs.mlDsa65 as string,
        options.expectedMlDsa65PublicKey ?? (env.mlDsa65PublicKey as string)
      );
    } catch {
      mlOk = false;
    }
    if (mlOk === null) return failV2("pqc_unavailable");
    if (mlOk !== true) return failV2("hybrid_ml_dsa65_invalid");
  }

  return {
    ok: true,
    reason: "ok",
    schema: PLUGIN_SIGNATURE_V2_SCHEMA,
    trustTier: isHybrid ? "verified_v2_hybrid" : "legacy_v1",
    alg,
    kid,
    publisherDid,
    pluginId,
    version,
  };
}

/**
 * Verifies an F-Droid-style signed Applins repository index (`portaless-applins-index/v1`).
 * Strictly requires `alg === "ed25519+ml-dsa-65"` (no legacy v1 indexes allowed).
 */
export async function verifyApplinsIndex(
  rawIndex: unknown,
  options: VerifyApplinsIndexOptions = {}
): Promise<VerifyApplinsIndexResult> {
  const emptyFail = (
    reason: string,
    partial: Partial<VerifyApplinsIndexResult> = {}
  ): VerifyApplinsIndexResult => ({
    ok: false,
    reason,
    repoId: partial.repoId ?? null,
    name: partial.name ?? null,
    publisherDid: partial.publisherDid ?? null,
    fingerprint: partial.fingerprint ?? null,
    updatedAt: partial.updatedAt ?? null,
    validEntries: 0,
    invalidEntries: 0,
    entries: [],
  });

  if (!rawIndex || typeof rawIndex !== "object" || Array.isArray(rawIndex)) {
    return emptyFail("invalid_index");
  }
  const idx = rawIndex as Record<string, unknown>;
  if (idx.schema !== APPLINS_INDEX_SCHEMA) {
    return emptyFail("unsupported_index_schema");
  }

  const repoId = isNonEmptyString(idx.repoId) ? idx.repoId.trim() : null;
  const name = isNonEmptyString(idx.name) ? idx.name.trim() : null;
  const publisherDid = isNonEmptyString(idx.publisherDid) ? idx.publisherDid.trim() : null;
  const updatedAt = isNonEmptyString(idx.updatedAt) ? idx.updatedAt.trim() : null;
  const alg = isNonEmptyString(idx.alg) ? idx.alg.trim() : "";
  const kid = isNonEmptyString(idx.kid) ? idx.kid.trim() : "";

  if (alg !== APPLINS_HYBRID_ALG) {
    return emptyFail("index_requires_hybrid_pqc", { repoId, name, publisherDid, updatedAt });
  }
  if (
    !repoId ||
    !name ||
    !publisherDid ||
    !kid ||
    !updatedAt ||
    !isNonEmptyString(idx.ed25519PublicKey) ||
    !isNonEmptyString(idx.mlDsa65PublicKey) ||
    !Array.isArray(idx.applins)
  ) {
    return emptyFail("invalid_index_fields", { repoId, name, publisherDid, updatedAt });
  }

  const sigs = idx.signatures && typeof idx.signatures === "object" && !Array.isArray(idx.signatures)
    ? (idx.signatures as Record<string, unknown>)
    : null;
  if (!sigs || !isNonEmptyString(sigs.ed25519) || !isNonEmptyString(sigs.mlDsa65)) {
    return emptyFail("index_signature_incomplete", { repoId, name, publisherDid, updatedAt });
  }

  const fingerprint = await computePublisherFingerprint({
    publisherDid,
    ed25519PublicKey: idx.ed25519PublicKey as string,
    mlDsa65PublicKey: idx.mlDsa65PublicKey as string,
  });

  if (options.expectedPublisherDid && publisherDid !== options.expectedPublisherDid) {
    return emptyFail("publisher_did_mismatch", { repoId, name, publisherDid, fingerprint, updatedAt });
  }
  if (options.expectedFingerprint && fingerprint !== options.expectedFingerprint) {
    return emptyFail("fingerprint_mismatch", { repoId, name, publisherDid, fingerprint, updatedAt });
  }

  const canonical = buildApplinsIndexCanonical({
    schema: APPLINS_INDEX_SCHEMA,
    repoId,
    name,
    publisherDid,
    alg,
    kid,
    ed25519PublicKey: idx.ed25519PublicKey as string,
    mlDsa65PublicKey: idx.mlDsa65PublicKey as string,
    updatedAt,
    applins: idx.applins as ApplinsCatalogEntry[],
  });
  const payloadBytes = new TextEncoder().encode(canonical);

  let edOk = false;
  try {
    edOk = await verifyEd25519Half(
      payloadBytes,
      sigs.ed25519 as string,
      publisherDid,
      idx.ed25519PublicKey as string,
      options.verifyEd25519
    );
  } catch {
    edOk = false;
  }
  if (!edOk) {
    return emptyFail("index_ed25519_invalid", { repoId, name, publisherDid, fingerprint, updatedAt });
  }

  if (typeof options.verifyMlDsa65 !== "function") {
    return emptyFail("pqc_unavailable", { repoId, name, publisherDid, fingerprint, updatedAt });
  }

  let mlOk: boolean | null = null;
  try {
    mlOk = await options.verifyMlDsa65(
      payloadBytes,
      sigs.mlDsa65 as string,
      idx.mlDsa65PublicKey as string
    );
  } catch {
    mlOk = false;
  }
  if (mlOk === null) {
    return emptyFail("pqc_unavailable", { repoId, name, publisherDid, fingerprint, updatedAt });
  }
  if (mlOk !== true) {
    return emptyFail("index_ml_dsa65_invalid", { repoId, name, publisherDid, fingerprint, updatedAt });
  }

  const entries: VerifyApplinsEntryStatus[] = [];
  let validEntries = 0;
  let invalidEntries = 0;

  for (const rawEntry of idx.applins) {
    const entry = rawEntry && typeof rawEntry === "object" ? (rawEntry as Record<string, unknown>) : {};
    const sigResult = await verifyPluginSignature(entry.signature, {
      requirePqc: true,
      verifyEd25519: options.verifyEd25519,
      verifyMlDsa65: options.verifyMlDsa65,
    });
    if (sigResult.ok) validEntries += 1;
    else invalidEntries += 1;

    entries.push({
      id: isNonEmptyString(entry.id) ? entry.id.trim() : sigResult.pluginId ?? "unknown",
      name: isNonEmptyString(entry.name) ? entry.name.trim() : sigResult.pluginId ?? "Unknown Applin",
      version: isNonEmptyString(entry.version) ? entry.version.trim() : sigResult.version ?? "0.0.0",
      category: isNonEmptyString(entry.category) ? entry.category.trim() : "tools",
      summary: isNonEmptyString(entry.summary) ? entry.summary.trim() : "",
      capabilities: Array.isArray(entry.capabilities)
        ? entry.capabilities.filter((c): c is string => typeof c === "string")
        : [],
      egress: isNonEmptyString(entry.egress) ? entry.egress.trim() : "none",
      ok: sigResult.ok,
      reason: sigResult.reason,
      trustTier: sigResult.trustTier,
    });
  }

  return {
    ok: true,
    reason: invalidEntries === 0 ? "ok" : "index_valid_with_invalid_entries",
    repoId,
    name,
    publisherDid,
    fingerprint,
    updatedAt,
    validEntries,
    invalidEntries,
    entries,
  };
}

