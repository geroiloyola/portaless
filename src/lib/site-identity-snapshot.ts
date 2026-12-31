/**
 * Minimal neutral read-only site identity snapshot for authorized Applins.
 *
 * Core stays minimal: this module returns protocol facts ONLY (`domain`, `did`,
 * `didDocumentUrl`, `didDocumentPresent`, `txtVerified`, `revoked`,
 * `checkedAt`). Zero UI copy, zero badge HTML, zero CSS, zero third-party copy.
 *
 * Fail-closed invariants:
 * - Zero network calls unless explicitly called by a host/capability backend.
 * - Any DNS, HTTP, timeout, or parsing error yields `txtVerified: false`.
 * - Remote or local `did.json` declaring `revoked: true` ALWAYS forces
 *   `revoked: true` and `txtVerified: false`.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveApwIdentity, type ApwIdentityResolution } from "@verared/apw/resolver";

export interface SiteIdentitySnapshot {
  domain: string | null;
  did: string | null;
  didDocumentUrl: string | null;
  didDocumentPresent: boolean;
  txtVerified: boolean;
  revoked: boolean;
  checkedAt: string | null;
}

export interface ReadSiteIdentitySnapshotOptions {
  env?: Record<string, string | undefined>;
  cwd?: string;
  resolveApw?: (
    domain: string,
    fetchImpl?: typeof fetch
  ) => Promise<ApwIdentityResolution>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
  resolveLive?: boolean;
}

const DEFAULT_TIMEOUT_MS = 4000;

export function extractApwDomain(did: unknown): string | null {
  if (typeof did !== "string") return null;
  const trimmed = did.trim();
  if (!trimmed.startsWith("did:apw:") || /[\s\u0000-\u001f]/.test(trimmed)) {
    return null;
  }
  const rest = trimmed.slice("did:apw:".length);
  const host = rest.split(":")[0]?.trim().toLowerCase() ?? "";
  if (!host || !/^[a-z0-9.-]+$/.test(host) || !host.includes(".")) {
    return null;
  }
  return host;
}

function readLocalDidDocument(
  env: Record<string, string | undefined>,
  cwd: string
): { present: boolean; revoked: boolean; did: string | null } {
  const customPath = (env.PORTALESS_DID_DOCUMENT_PATH ?? "").trim();
  const candidates = [
    ...(customPath ? [customPath] : []),
    join(cwd, "public/.well-known/did.json"),
    join(cwd, "src/pages/.well-known/did.json"),
    join(cwd, "src/pages/.well-known/did.json.ts"),
  ];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    if (!candidate.endsWith(".json")) {
      return { present: true, revoked: false, did: null };
    }
    try {
      const parsed = JSON.parse(readFileSync(candidate, "utf8")) as Record<string, unknown>;
      return {
        present: true,
        revoked: parsed?.revoked === true,
        did: typeof parsed?.id === "string" ? parsed.id : null,
      };
    } catch {
      return { present: true, revoked: false, did: null };
    }
  }
  return { present: false, revoked: false, did: null };
}

function isDocRevoked(doc: unknown): boolean {
  return Boolean(
    doc &&
      typeof doc === "object" &&
      !Array.isArray(doc) &&
      (doc as Record<string, unknown>).revoked === true
  );
}

export async function readSiteIdentitySnapshot(
  options: ReadSiteIdentitySnapshotOptions = {}
): Promise<SiteIdentitySnapshot> {
  const env = options.env ?? (typeof process !== "undefined" ? process.env : {});
  const cwd = options.cwd ?? (typeof process !== "undefined" ? process.cwd() : "/");
  const now = options.now ?? (() => new Date());

  const localDoc = readLocalDidDocument(env, cwd);
  const configuredDid = (env.PORTALESS_SITE_DID ?? "").trim() || localDoc.did || null;
  const domain = extractApwDomain(configuredDid);
  const didDocumentUrl = domain ? `https://${domain}/.well-known/did.json` : null;

  if (!configuredDid) {
    return {
      domain: null,
      did: null,
      didDocumentUrl: null,
      didDocumentPresent: localDoc.present,
      txtVerified: false,
      revoked: false,
      checkedAt: null,
    };
  }

  if (localDoc.revoked) {
    return {
      domain,
      did: configuredDid,
      didDocumentUrl,
      didDocumentPresent: true,
      txtVerified: false,
      revoked: true,
      checkedAt: now().toISOString(),
    };
  }

  if (options.resolveLive === false || !domain) {
    return {
      domain,
      did: configuredDid,
      didDocumentUrl,
      didDocumentPresent: localDoc.present,
      txtVerified: false,
      revoked: false,
      checkedAt: null,
    };
  }

  const resolveFn = options.resolveApw ?? resolveApwIdentity;
  const baseFetch = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const timeoutFetch: typeof fetch = (input, init) => {
    const merged: RequestInit = init
      ? { ...init, signal: init.signal ?? controller.signal }
      : { signal: controller.signal };
    return baseFetch(input, merged);
  };

  try {
    const res = await resolveFn(domain, timeoutFetch);
    const checkedAt = now().toISOString();
    const remoteRevoked = isDocRevoked(res?.didDocument);
    if (remoteRevoked) {
      return {
        domain,
        did: configuredDid,
        didDocumentUrl,
        didDocumentPresent: true,
        txtVerified: false,
        revoked: true,
        checkedAt,
      };
    }
    return {
      domain,
      did: configuredDid,
      didDocumentUrl,
      didDocumentPresent: localDoc.present || Boolean(res?.didDocument),
      txtVerified: Boolean(res?.verified),
      revoked: false,
      checkedAt,
    };
  } catch {
    // Fail-closed: network, timeout, or DNS errors never produce txtVerified: true.
    return {
      domain,
      did: configuredDid,
      didDocumentUrl,
      didDocumentPresent: localDoc.present,
      txtVerified: false,
      revoked: false,
      checkedAt: now().toISOString(),
    };
  } finally {
    clearTimeout(timer);
  }
}
