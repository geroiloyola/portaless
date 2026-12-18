export interface CoreManifest {
  schema: string;
  upstreamRepo: string;
  appliedVersion?: string;
  corePaths: string[];
  userOwnedPaths: string[];
}

export interface CoreUpgradePlan {
  toCreate: string[];
  toUpdate: string[];
  skippedUserOwned: string[];
  unchanged: string[];
}

export interface ReleaseManifest {
  schemaVersion: number;
  repo: string;
  tag: string;
  version: string;
  tarballUrl: string;
  tarballSha256: string;
  sizeBytes: number;
  publishedAt: string;
  signerDid: string;
  signature: string;
}

export interface ReleaseManifestSignatureResult {
  valid: boolean;
  reason: string;
  signerDid: string | null;
}

export interface TarballIntegrityResult {
  valid: boolean;
  reason: string;
  actualSha256?: string;
  actualBytes?: number;
  expectedBytes?: number;
}

export {
  compareSemver,
  isCoreManagedPath,
  isSafeRelativePath,
  isUserOwnedPath,
  isValidReleaseTag,
  planCoreUpgrade,
  resolveAppliedVersion,
  OFFICIAL_PLUGIN_SIGNING_DIDS,
  canonicalReleaseManifestPayload,
  validateReleaseManifestShape,
  verifyReleaseManifestSignature,
  verifyTarballIntegrity,
  readResponseWithByteLimit,
  MAX_TARBALL_BYTES,
  MAX_RELEASE_MANIFEST_BYTES,
  RELEASE_MANIFEST_SCHEMA,
  RELEASE_MANIFEST_SCHEMA_VERSION,
  RELEASE_MANIFEST_SCHEMA_V2,
  RELEASE_MANIFEST_SCHEMA_VERSION_V2,
  RELEASE_MANIFEST_HYBRID_ALG,
  resolveReleaseManifestVersion,
} from "./core-upgrade-core.mjs";
