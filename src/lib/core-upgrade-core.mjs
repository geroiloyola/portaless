// Pure, isomorphic Portaless Core Upgrade contract & planner (ESM).
// Re-exported with TypeScript types from src/lib/core-upgrade.ts and consumed
// directly by scripts/upgrade-core.mjs without requiring a TS loader.

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const RELEASE_TAG_RE = /^v?\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/;

export function isValidReleaseTag(tag) {
  return typeof tag === "string" && tag.length > 0 && tag.length <= 64 && RELEASE_TAG_RE.test(tag);
}

/**
 * Rejects absolute paths, Windows drive letters, backslashes, control chars,
 * and '.' or '..' traversal segments.
 */
export function isSafeRelativePath(relPath) {
  if (typeof relPath !== "string") return false;
  if (!relPath || relPath.length > 512) return false;
  if (CONTROL_CHAR_RE.test(relPath)) return false;
  if (relPath.includes("\\") || relPath.startsWith("/") || /^[A-Za-z]:/.test(relPath)) return false;
  const parts = relPath.split("/");
  return parts.every((part) => part !== "" && part !== "." && part !== "..");
}

function normalizePattern(pattern) {
  return String(pattern || "").replace(/^\.\//, "");
}

function matchPattern(relPath, rawPattern) {
  const pattern = normalizePattern(rawPattern);
  if (!pattern) return false;
  if (pattern.endsWith("/")) {
    return relPath.startsWith(pattern);
  }
  if (pattern.includes("*")) {
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
    return new RegExp(`^${escaped}$`).test(relPath);
  }
  return relPath === pattern;
}

/**
 * User-owned paths ALWAYS win over corePaths.
 * Also protects .git/ unconditionally.
 */
export function isUserOwnedPath(relPath, manifest) {
  if (!isSafeRelativePath(relPath)) return false;
  if (relPath === ".git" || relPath.startsWith(".git/")) return true;
  const userPaths = Array.isArray(manifest?.userOwnedPaths) ? manifest.userOwnedPaths : [];
  return userPaths.some((pattern) => matchPattern(relPath, pattern));
}

export function isCoreManagedPath(relPath, manifest) {
  if (!isSafeRelativePath(relPath)) return false;
  if (isUserOwnedPath(relPath, manifest)) return false;
  const corePaths = Array.isArray(manifest?.corePaths) ? manifest.corePaths : [];
  return corePaths.some((pattern) => matchPattern(relPath, pattern));
}

function parseSemver(raw) {
  if (!isValidReleaseTag(raw)) return null;
  const clean = raw.startsWith("v") ? raw.slice(1) : raw;
  const dashIdx = clean.indexOf("-");
  const corePart = dashIdx === -1 ? clean : clean.slice(0, dashIdx);
  const prePart = dashIdx === -1 ? "" : clean.slice(dashIdx + 1);
  const nums = corePart.split(".").map((n) => Number(n));
  if (nums.length !== 3 || nums.some((n) => !Number.isInteger(n) || n < 0)) return null;
  return {
    major: nums[0],
    minor: nums[1],
    patch: nums[2],
    pre: prePart ? prePart.split(".") : [],
  };
}

export function compareSemver(current, latest) {
  const a = parseSemver(current);
  const b = parseSemver(latest);
  if (!a || !b) {
    return current === latest ? 0 : current < latest ? -1 : 1;
  }
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] < b[key]) return -1;
    if (a[key] > b[key]) return 1;
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;

  const len = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < len; i++) {
    const ap = a.pre[i];
    const bp = b.pre[i];
    if (ap === undefined) return -1;
    if (bp === undefined) return 1;
    const aNum = /^\d+$/.test(ap);
    const bNum = /^\d+$/.test(bp);
    if (aNum && bNum) {
      const diff = Number(ap) - Number(bp);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (ap !== bp) {
      return ap < bp ? -1 : 1;
    }
  }
  return 0;
}

function contentEquals(a, b) {
  if (a === undefined) return false;
  const bytesA = typeof a === "string" ? new TextEncoder().encode(a) : a;
  const bytesB = typeof b === "string" ? new TextEncoder().encode(b) : b;
  if (bytesA.byteLength !== bytesB.byteLength) return false;
  for (let i = 0; i < bytesA.byteLength; i++) {
    if (bytesA[i] !== bytesB[i]) return false;
  }
  return true;
}

export function planCoreUpgrade(input) {
  const { sourceFiles, targetFiles, manifest } = input;
  const toCreate = [];
  const toUpdate = [];
  const skippedUserOwned = [];
  const unchanged = [];

  const keys = Object.keys(sourceFiles).sort();
  for (const relPath of keys) {
    if (!isSafeRelativePath(relPath)) {
      throw new Error(`Unsafe relative path rejected: ${relPath}`);
    }
    if (isUserOwnedPath(relPath, manifest)) {
      skippedUserOwned.push(relPath);
      continue;
    }
    if (!isCoreManagedPath(relPath, manifest)) {
      continue;
    }
    const existing = targetFiles[relPath];
    if (existing === undefined) {
      toCreate.push(relPath);
    } else if (contentEquals(existing, sourceFiles[relPath])) {
      unchanged.push(relPath);
    } else {
      toUpdate.push(relPath);
    }
  }

  return { toCreate, toUpdate, skippedUserOwned, unchanged };
}

/** Prioritizes the resolved release tag (without leading 'v') over tarball package.json.version. */
export function resolveAppliedVersion(input) {
  const tag = typeof input?.resolvedTag === "string" ? input.resolvedTag.trim() : "";
  if (tag) return tag.replace(/^v/, "");
  const pkg = typeof input?.sourcePkgVersion === "string" ? input.sourcePkgVersion.trim() : "";
  if (pkg) return pkg;
  const man = typeof input?.manifestVersion === "string" ? input.manifestVersion.trim() : "";
  return man || "0.0.0";
}
