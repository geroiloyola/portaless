// Isomorphic plugin signature & trust-tier verifier for Portaless.
//
// M-11 (Ola 4 PR-1): la canonicalización, los tipos, la validación de campos
// y la verificación v2 (portaless-plugin-signature/v2 y
// portaless-applins-index/v1) se DELEGAN en @portaless/plugin-sdk/isomorphic
// (MIT, zero node:fs/node:path/node:crypto — apto para satélites, Workers y
// browser). Eso incluye el rechazo fail-closed `key_did_mismatch` (la clave
// Ed25519 declarada debe corresponder al did:key del publicador) incluso
// cuando el caller inyecta un customVerifier.
//
// Se conserva intacta la API pública exportada (nombres, formas de resultado
// y reasons) para que 0 callers se rompan:
//   - Lectura legacy v1 (portaless-plugin-signature/v1) y el branch de solo
//     lectura v2 ed25519-only con requirePqc:false viven aquí (el SDK solo
//     cubre v2 híbrida estricta).
//   - `pqc_unavailable` se preserva cuando no se inyecta verifyMlDsa65 (el
//     SDK verificaría por defecto con @noble; Portaless fail-closed en su
//     lugar en núcleos satelite/browser).
//   - El loop de entradas de verifyApplinsIndex conserva la semántica
//     Portaless (el SDK exige downloadUrl https por entrada; Portaless no).
//
// Los primitivos criptográficos (base58/base64url, did:key, Ed25519 Web
// Crypto, SHA-256) siguen viviente en ./ed25519-signing-core.mjs (zero-deps)
// y se re-exportan sin cambios.
import {
  buildApplinsIndexCanonical as sdkBuildApplinsIndexCanonical,
  buildPluginSignatureV2Canonical as sdkBuildPluginSignatureV2Canonical,
  canonicalJson as sdkCanonicalJson,
  computePublisherFingerprint as sdkComputePublisherFingerprint,
  encodeBase64Url as sdkEncodeBase64Url,
  verifyApplinsIndexV1,
  verifyPluginSignatureV2,
} from "@portaless/plugin-sdk/isomorphic";
import {
  OFFICIAL_PLUGIN_SIGNING_DIDS,
  verifyEd25519Signature,
} from "./ed25519-signing-core.mjs";

export {
  OFFICIAL_PLUGIN_SIGNING_DIDS,
  base58Decode,
  base58Encode,
  decodeBase64Url,
  didKeyToRawEd25519,
  encodeBase64Url,
  rawEd25519ToDidKey,
  sha256Hex,
  timingSafeEqualHex,
  toHex,
  verifyEd25519Signature,
} from "./ed25519-signing-core.mjs";

// Canonicalización delegada en el SDK (byte-idéntica a la implementación
// local histórica; ver tests de paridad).
export const canonicalJson = sdkCanonicalJson;
export const buildPluginSignatureV2Canonical = sdkBuildPluginSignatureV2Canonical;
export const buildApplinsIndexCanonical = sdkBuildApplinsIndexCanonical;
export const computePublisherFingerprint = sdkComputePublisherFingerprint;

export const PLUGIN_SIGNATURE_SCHEMA = "portaless-plugin-signature/v1";

/**
 * Canonical payload of a portaless-plugin-signature/v1 envelope (the exact
 * bytes the Ed25519 signature covers, and — for hybrid v0.9.0 envelopes —
 * the same bytes the ML-DSA-65 half covers). Pure: no crypto, no deps.
 * (v1 no existe en el SDK: se mantiene local con canonicalJson delegada.)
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
      const actualHash = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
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
// v1.3.0 (Phase 0 — Applins for Portaless) + M-11 (Ola 4 PR-1):
//   - portaless-plugin-signature/v2 (alg + kid + keys bound inside signed bytes)
//   - Dual verifier v1 | v2 (read-only legacy_v1 + strict verified_v2_hybrid)
//   - portaless-applins-index/v1 (F-Droid style signed catalog, hybrid PQC only)
// La verificación v2 strict se DELEGA en @portaless/plugin-sdk/isomorphic
// (validación de campos + key_did_mismatch + ambas mitades). ML-DSA-65 se
// inyecta por los callers Node vía options.verifyMlDsa65; sin hook se
// preserva el fail-closed "pqc_unavailable" histórico.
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

// ---------------------------------------------------------------------------
// Adaptadores de hooks Portaless (strings base64url) -> SDK isomorphic
// (Uint8Array + contexto). Estado del hook ML-DSA para mapear reasons.
// ---------------------------------------------------------------------------

type MlHookMode = "absent" | "null" | "boolean";

interface SdkHookAdapters {
  verifyEd25519: (
    message: Uint8Array,
    signature: Uint8Array,
    publicKey: Uint8Array,
    context: { publisherDid: string }
  ) => Promise<boolean>;
  verifyMlDsa65: (
    message: Uint8Array,
    signature: Uint8Array,
    publicKey: Uint8Array
  ) => Promise<boolean>;
  mlHookMode: () => MlHookMode;
}

function makeSdkHookAdapters(options: VerifyPluginSignatureOptions): SdkHookAdapters {
  let mlMode: MlHookMode = "absent";
  return {
    verifyEd25519: async (message, signature, publicKey, context) => {
      if (typeof options.verifyEd25519 === "function") {
        // Firma Portaless: (payloadBytes, signatureB64u, publicKeyB64u).
        return Boolean(
          await options.verifyEd25519(message, sdkEncodeBase64Url(signature), sdkEncodeBase64Url(publicKey))
        );
      }
      // Default Portaless: verificar contra el DID (solo did:key:z); cualquier
      // otro formato de DID no puede verificarse en el núcleo isomórfico.
      if (typeof context.publisherDid === "string" && context.publisherDid.startsWith("did:key:z")) {
        return verifyEd25519Signature(context.publisherDid, message, sdkEncodeBase64Url(signature));
      }
      return false;
    },
    verifyMlDsa65: async (message, signature, publicKey) => {
      const hook = options.verifyMlDsa65;
      if (typeof hook !== "function") {
        // Sentinel: el SDK devolvería hybrid_ml_dsa65_invalid; el adaptador lo
        // mapea a pqc_unavailable (comportamiento Portaless histórico).
        mlMode = "absent";
        return false;
      }
      let result: boolean | null;
      try {
        result = await hook(message, sdkEncodeBase64Url(signature), sdkEncodeBase64Url(publicKey));
      } catch {
        // Portaless: un hook que lanza == false (hybrid_ml_dsa65_invalid).
        mlMode = "boolean";
        return false;
      }
      if (result === null) {
        // Portaless: null == PQC no disponible -> pqc_unavailable.
        mlMode = "null";
        return false;
      }
      mlMode = "boolean";
      return Boolean(result);
    },
    mlHookMode: () => mlMode,
  };
}

/**
 * Dual verifier dispatching strictly by `envelope.schema`:
 * - `portaless-plugin-signature/v1` -> read-only legacy verification (`legacy_v1`)
 * - `portaless-plugin-signature/v2` -> strict fail-closed verification
 *   (`verified_v2_hybrid`), delegada en @portaless/plugin-sdk/isomorphic.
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

  // --- Legacy v1 read-only path (local: el SDK solo cubre v2) ---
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

  // --- v2 ---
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

  // Lectura legacy: v2 ed25519-only explícitamente permitido
  // (requirePqc === false). El SDK rechaza siempre alg ed25519
  // (pqc_downgrade_rejected), así que este branch de solo lectura se
  // mantiene local, byte-compatible con v1.3.0.
  if (alg === "ed25519" && options.requirePqc === false) {
    return verifyLegacyV2Ed25519Only(env, options);
  }

  // --- Verificación v2 strict delegada en el SDK isomorphic ---
  const adapters = makeSdkHookAdapters(options);
  const sdkResult = await verifyPluginSignatureV2(rawEnvelope, {
    expectedPublisherDid: null,
    expectedMlDsa65PublicKey: options.expectedMlDsa65PublicKey ?? null,
    expectedFingerprint: null,
    verifyEd25519: adapters.verifyEd25519,
    verifyMlDsa65: adapters.verifyMlDsa65,
  });

  let reason = sdkResult.reason;
  if (!sdkResult.ok && reason === "hybrid_ml_dsa65_invalid" && adapters.mlHookMode() !== "boolean") {
    // Sin hook (o hook que devolvió null): Portaless fail-closed histórico.
    reason = "pqc_unavailable";
  }

  return {
    ok: sdkResult.ok,
    reason: sdkResult.ok ? "ok" : reason,
    schema: sdkResult.schema,
    trustTier: sdkResult.ok ? "verified_v2_hybrid" : "untrusted",
    alg: sdkResult.alg ?? undefined,
    kid: sdkResult.kid ?? undefined,
    publisherDid: sdkResult.publisherDid,
    pluginId: sdkResult.pluginId,
    version: sdkResult.version,
  };
}

/**
 * Branch de solo lectura v2 ed25519-only (requirePqc === false), preservado
 * local por retrocompatibilidad (SEC-07a: el endpoint fuerza requirePqc:true
 * y nunca llega aquí). Misma semántica que v1.3.0.
 */
async function verifyLegacyV2Ed25519Only(
  env: Record<string, unknown>,
  options: VerifyPluginSignatureOptions
): Promise<VerifyPluginSignatureResult> {
  const schema = PLUGIN_SIGNATURE_V2_SCHEMA;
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
    if (typeof options.verifyEd25519 === "function") {
      edOk = Boolean(
        await options.verifyEd25519(payloadBytes, sigs.ed25519 as string, env.ed25519PublicKey as string)
      );
    } else if (publisherDid.startsWith("did:key:z")) {
      edOk = await verifyEd25519Signature(publisherDid, payloadBytes, sigs.ed25519 as string);
    }
  } catch {
    edOk = false;
  }
  if (!edOk) return failV2("hybrid_ed25519_invalid");

  return {
    ok: true,
    reason: "ok",
    schema: PLUGIN_SIGNATURE_V2_SCHEMA,
    trustTier: "legacy_v1",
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
 *
 * M-11: la verificación de nivel índice (schema, campos, firma híbrida,
 * fingerprint TOFU, key_did_mismatch) se DELEGA en
 * @portaless/plugin-sdk/isomorphic `verifyApplinsIndexV1`. El loop de
 * entradas conserva la semántica Portaless (forma de entradas y reasons
 * históricas; el SDK además exige downloadUrl https por entrada, lo que
 * Portaless no exige).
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

  const adapters = makeSdkHookAdapters(options);
  const sdkResult = await verifyApplinsIndexV1(rawIndex, {
    expectedPublisherDid: options.expectedPublisherDid ?? null,
    expectedFingerprint: options.expectedFingerprint ?? null,
    verifyEd25519: adapters.verifyEd25519,
    verifyMlDsa65: adapters.verifyMlDsa65,
  });

  // Reasons de nivel índice (antes del loop de entradas del SDK).
  const INDEX_LEVEL_REASONS = new Set([
    "invalid_index",
    "unsupported_index_schema",
    "pqc_downgrade_rejected",
    "index_requires_hybrid_pqc",
    "invalid_kid",
    "invalid_publisher_did",
    "invalid_index_fields",
    "invalid_ed25519_public_key",
    "key_did_mismatch",
    "invalid_ml_dsa65_public_key",
    "index_signature_incomplete",
    "index_ed25519_invalid",
    "index_ml_dsa65_invalid",
    "publisher_did_mismatch",
    "fingerprint_mismatch",
  ]);

  if (!sdkResult.ok && INDEX_LEVEL_REASONS.has(sdkResult.reason)) {
    let reason = sdkResult.reason;
    // Portaless histórico: cualquier alg no híbrido (incluido "ed25519") en un
    // índice se rechaza con index_requires_hybrid_pqc.
    if (reason === "pqc_downgrade_rejected") {
      reason = "index_requires_hybrid_pqc";
    }
    // Sin hook ML-DSA (o hook null): fail-closed pqc_unavailable histórico.
    if (reason === "index_ml_dsa65_invalid" && adapters.mlHookMode() !== "boolean") {
      reason = "pqc_unavailable";
    }
    return emptyFail(reason, {
      repoId: sdkResult.repoId,
      name: sdkResult.name,
      publisherDid: sdkResult.publisherDid,
      fingerprint: sdkResult.fingerprint,
      updatedAt: sdkResult.updatedAt,
    });
  }

  // El nivel índice verificó (ok, o solo fallaron entradas según las reglas
  // del SDK). El loop de entradas conserva la semántica Portaless.
  const repoId = sdkResult.repoId;
  const name = sdkResult.name;
  const publisherDid = sdkResult.publisherDid;
  const fingerprint = sdkResult.fingerprint;
  const updatedAt = sdkResult.updatedAt;

  const entries: VerifyApplinsEntryStatus[] = [];
  let validEntries = 0;
  let invalidEntries = 0;

  for (const rawEntry of (idx.applins as unknown[]) ?? []) {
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
