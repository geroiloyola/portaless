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

export {
  compareSemver,
  isCoreManagedPath,
  isSafeRelativePath,
  isUserOwnedPath,
  isValidReleaseTag,
  planCoreUpgrade,
  resolveAppliedVersion,
} from "./core-upgrade-core.mjs";
