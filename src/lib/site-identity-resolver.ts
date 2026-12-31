/**
 * Server/build-time APW site identity resolver for SiteIdentityBadge.
 *
 * Single composition point consumed by ContentPage.astro, blog/[...slug].astro,
 * and LineagePill.astro.
 *
 * Guardrails:
 * - 0 network / DNS calls when `ENABLE_PROVENANCE_BADGE=false` (default).
 * - Uses `@verared/apw/resolver` (`resolveApwIdentity`) with bounded timeout
 *   and per-build memoization (0 `@noble/*` imports — satellite-pqc-guard safe).
 * - Fail-closed: any DNS error, timeout, network error, key/DID mismatch, or
 *   `revoked: true` in either local or remote `did.json` NEVER produces a
 *   positive `verified` state.
 * - Static builds always record an explicit ISO verification date (`verifiedAt`)
 *   when live DNS + key binding succeeds.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveApwIdentity } from "@verared/apw/resolver";
import {
  isApwSiteDid,
  readSiteIdentityEnv,
  type SiteIdentityBadgeInput,
  type SiteIdentityStatus,
} from "./site-identity-badge";

const DEFAULT_TIMEOUT_MS = 4000;

export interface ApwIdentityResolutionLike {
  verified: boolean;
  reason: string;
  domain?: string;
  did?: string;
  didDocument?: Record<string, unknown> | null;
}

export type ResolveApwIdentityFn = (
  domain: string,
  fetchImpl?: typeof fetch
) => Promise<ApwIdentityResolutionLike>;

export interface ResolveSiteIdentityOptions {
  env?: Record<string, string | undefined>;
  cwd?: string;
  fetchImpl?: typeof fetch;
  resolveApwIdentityImpl?: ResolveApwIdentityFn;
  now?: () => Date;
  timeoutMs?: number;
  /** Force live APW resolution even when PORTALESS_IDENTITY_STATUS is pre-set (except revoked). */
  forceLive?: boolean;
  /** Disable process-level memoization (useful in tests). */
  bypassCache?: boolean;
}

export interface LiveApwIdentityOutcome {
  status: SiteIdentityStatus | null;
  verifiedAt: string | null;
  didDocumentPresent: boolean;
  reason: string;
}

const buildCache = new Map<string, Promise<SiteIdentityBadgeInput>>();

export function clearSiteIdentityResolverCache(): void {
  buildCache.clear();
}

/**
 * Extracts the DNS domain from a `did:apw:<domain>` (or `did:apw:<domain>:...`)
 * identifier. Returns null for non-APW DIDs or malformed hosts.
 */
export function extractApwDomain(did: string | null | undefined): string | null {
  if (!isApwSiteDid(did)) return null;
  const rest = did.slice("did:apw:".length);
  const firstSegment = rest.split(":")[0]?.trim().toLowerCase() ?? "";
  if (!firstSegment || !firstSegment.includes(".")) return null;
  if (!/^[a-z0-9.-]+$/.test(firstSegment) || firstSegment.startsWith(".") || firstSegment.endsWith(".")) {
    return null;
  }
  return firstSegment;
}

function readLocalDidStatus(
  cwd: string,
  explicitPath?: string
): { present: boolean; revoked: boolean } {
  const staticPath = join(cwd, "public/.well-known/did.json");
  const pageJsonPath = join(cwd, "src/pages/.well-known/did.json");
  const pageTsPath = join(cwd, "src/pages/.well-known/did.json.ts");
  const customPath = typeof explicitPath === "string" && explicitPath.trim() ? explicitPath.trim() : null;

  const hasStatic = existsSync(staticPath);
  const hasPageJson = existsSync(pageJsonPath);
  const hasPageTs = existsSync(pageTsPath);
  const hasCustom = Boolean(customPath && existsSync(customPath));
  const present = hasStatic || hasPageJson || hasPageTs || hasCustom;

  const jsonCandidates = [customPath, staticPath, pageJsonPath].filter((p): p is string => Boolean(p));
  for (const candidate of jsonCandidates) {
    if (!existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(readFileSync(candidate, "utf8")) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && parsed.revoked === true) {
        return { present: true, revoked: true };
      }
    } catch {
      // Malformed static did.json cannot grant positive verification.
    }
  }
  return { present, revoked: false };
}

function withTimeoutFetch(baseFetch: typeof fetch, timeoutMs: number): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await baseFetch(input, {
        ...init,
        signal: init?.signal ?? controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }) as typeof fetch;
}

/**
 * Resolves a `did:apw:` identity live against DNS `_apw.<domain>` TXT and
 * `/.well-known/did.json` via `resolveApwIdentity`, checking `revoked: true`
 * fail-closed.
 */
export async function resolveApwSiteIdentityLive(
  did: string,
  opts: {
    localDidDocumentPresent?: boolean;
    fetchImpl?: typeof fetch;
    resolveApwIdentityImpl?: ResolveApwIdentityFn;
    now?: () => Date;
    timeoutMs?: number;
  } = {}
): Promise<LiveApwIdentityOutcome> {
  const localPresent = opts.localDidDocumentPresent === true;
  const domain = extractApwDomain(did);
  if (!domain) {
    return {
      status: localPresent ? "published" : null,
      verifiedAt: null,
      didDocumentPresent: localPresent,
      reason: "invalid_apw_domain",
    };
  }

  const baseFetch = opts.fetchImpl ?? globalThis.fetch;
  if (typeof baseFetch !== "function" && !opts.resolveApwIdentityImpl) {
    return {
      status: localPresent ? "published" : null,
      verifiedAt: null,
      didDocumentPresent: localPresent,
      reason: "fetch_unavailable",
    };
  }

  const resolver: ResolveApwIdentityFn =
    opts.resolveApwIdentityImpl ??
    ((d, f) => resolveApwIdentity(d, f) as Promise<ApwIdentityResolutionLike>);
  const timedFetch =
    typeof baseFetch === "function"
      ? withTimeoutFetch(baseFetch, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      : undefined;

  let result: ApwIdentityResolutionLike;
  try {
    result = await resolver(domain, timedFetch);
  } catch {
    return {
      status: localPresent ? "published" : null,
      verifiedAt: null,
      didDocumentPresent: localPresent,
      reason: "resolver_network_error",
    };
  }

  const doc = result?.didDocument;
  if (doc && typeof doc === "object" && (doc as Record<string, unknown>).revoked === true) {
    return {
      status: "revoked",
      verifiedAt: null,
      didDocumentPresent: true,
      reason: "identity_revoked",
    };
  }

  if (result?.verified === true) {
    const checkedAt = (opts.now ? opts.now() : new Date()).toISOString();
    return {
      status: "verified",
      verifiedAt: checkedAt,
      didDocumentPresent: true,
      reason: "ok",
    };
  }

  // Fail-closed: DNS failure, key mismatch, DID mismatch, unreachable did.json,
  // or timeout NEVER produce a positive verified state.
  return {
    status: localPresent ? "published" : null,
    verifiedAt: null,
    didDocumentPresent: localPresent,
    reason: typeof result?.reason === "string" && result.reason ? result.reason : "verification_failed",
  };
}

async function computeSiteIdentityForBuild(
  opts: ResolveSiteIdentityOptions
): Promise<SiteIdentityBadgeInput> {
  const env = opts.env ?? process.env;
  const cwd = opts.cwd ?? process.cwd();
  const envInput = readSiteIdentityEnv(env);

  // Strict optionality: 0 fs/network/DNS work when the flag is off.
  if (!envInput.enabled) {
    return {
      ...envInput,
      didDocumentPresent: false,
    };
  }

  const localDid = readLocalDidStatus(cwd, env.PORTALESS_DID_DOCUMENT_PATH);

  // Revocation always wins fail-closed (both env and local did.json).
  if (envInput.status === "revoked" || localDid.revoked) {
    return {
      enabled: true,
      did: envInput.did,
      status: "revoked",
      verifiedAt: null,
      didDocumentPresent: localDid.present || envInput.status === "revoked",
    };
  }

  // Live APW resolution (DNS _apw + did.json + key thumbprint + revoked check)
  // runs whenever ENABLE_PROVENANCE_BADGE=true with a did:apw: and no pre-computed
  // status was injected (or when forceLive is requested).
  if (envInput.did && isApwSiteDid(envInput.did) && (envInput.status === null || opts.forceLive)) {
    const live = await resolveApwSiteIdentityLive(envInput.did, {
      localDidDocumentPresent: localDid.present,
      fetchImpl: opts.fetchImpl,
      resolveApwIdentityImpl: opts.resolveApwIdentityImpl,
      now: opts.now,
      timeoutMs: opts.timeoutMs,
    });
    return {
      enabled: true,
      did: envInput.did,
      status: live.status,
      verifiedAt: live.verifiedAt,
      didDocumentPresent: live.didDocumentPresent,
    };
  }

  return {
    ...envInput,
    didDocumentPresent: localDid.present,
  };
}

/**
 * Resolves the SiteIdentityBadgeInput once per build (memoized by env+cwd
 * unless `bypassCache` or custom fetch/resolver hooks are provided).
 */
export async function resolveSiteIdentityForBuild(
  opts: ResolveSiteIdentityOptions = {}
): Promise<SiteIdentityBadgeInput> {
  const shouldCache =
    !opts.bypassCache && !opts.fetchImpl && !opts.resolveApwIdentityImpl && !opts.now;
  if (!shouldCache) {
    return computeSiteIdentityForBuild(opts);
  }
  const env = opts.env ?? process.env;
  const cwd = opts.cwd ?? process.cwd();
  const key = [
    cwd,
    env.ENABLE_PROVENANCE_BADGE ?? "",
    env.PORTALESS_SITE_DID ?? "",
    env.PORTALESS_IDENTITY_STATUS ?? "",
    env.PORTALESS_IDENTITY_VERIFIED_AT ?? "",
    env.PORTALESS_DID_DOCUMENT_PATH ?? "",
    opts.forceLive ? "live" : "auto",
  ].join("|");
  let pending = buildCache.get(key);
  if (!pending) {
    pending = computeSiteIdentityForBuild(opts);
    buildCache.set(key, pending);
  }
  return pending;
}
