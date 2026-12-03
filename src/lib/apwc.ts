/**
 * APWC 1.0 (Air Portaless Websites Code) — 21-char 100% Base-58 identifier
 * and versioned content lineage (v1 -> v2) for Portaless sites, pages, and
 * publications.
 *
 * Zero external dependencies; isomorphic across Browser (Web Crypto) and Node.
 */

export const APWC_BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export const APWC_EPOCH_SECONDS = 1735689600; // 2025-01-01T00:00:00Z
export const APWC_PREFIX = "AW";
export const APWC_LENGTH = 21;

export const APWC_HOSTS = {
  github_pages: "GH",
  cloudflare: "CF",
  node: "ND",
  docker: "DK",
  local: "LC",
} as const;

export const APWC_ENTITIES = {
  site: "ST",
  page: "PG",
  publication: "PB",
  media: "MD",
  plugin: "PL",
  agent_policy: "AP",
} as const;

export const APWC_CHANNELS = {
  web_studio: "WB",
  mobile_editor: "MB",
  mcp_agent: "MC",
  github_direct: "GD",
  cli: "SH",
} as const;

export type ApwcHost = keyof typeof APWC_HOSTS;
export type ApwcEntity = keyof typeof APWC_ENTITIES;
export type ApwcChannel = keyof typeof APWC_CHANNELS;

export interface ApwcInput {
  host: ApwcHost;
  entity: ApwcEntity;
  scope?: string;
  channel: ApwcChannel;
  version?: number;
  /** Unix timestamp in seconds (defaults to Math.floor(Date.now() / 1000)). */
  customTimestamp?: number;
}

export interface ParsedApwc {
  apwc: string;
  prefix: "AW";
  timestamp: number;
  datetime: string;
  version: number;
  host: ApwcHost;
  hostCode: string;
  entity: ApwcEntity;
  entityCode: string;
  scope: string;
  channel: ApwcChannel;
  channelCode: string;
  checksum: string;
  valid: true;
}

export interface ApwcLineage {
  code: string;
  subjectDid: string;
  version: number;
  parentApwc?: string;
  previousHash?: string;
  contentHash: string;
}

export interface ApwcEvolveParams {
  domain?: string;
  siteApwcFallback?: string;
  kind: "pages" | "publications";
  slug: string;
  host: ApwcHost;
  entity: ApwcEntity;
  scope?: string;
  channel: ApwcChannel;
  customTimestamp?: number;
}

const BASE58_INDEX = new Map<string, number>(
  Array.from(APWC_BASE58_ALPHABET).map((ch, idx) => [ch, idx])
);

const HOST_BY_CODE = new Map<string, ApwcHost>(
  (Object.entries(APWC_HOSTS) as Array<[ApwcHost, string]>).map(([k, v]) => [v, k])
);

const ENTITY_BY_CODE = new Map<string, ApwcEntity>(
  (Object.entries(APWC_ENTITIES) as Array<[ApwcEntity, string]>).map(([k, v]) => [v, k])
);

const CHANNEL_BY_CODE = new Map<string, ApwcChannel>(
  (Object.entries(APWC_CHANNELS) as Array<[ApwcChannel, string]>).map(([k, v]) => [v, k])
);

export function isBase58String(value: string): boolean {
  if (!value) return false;
  for (let i = 0; i < value.length; i++) {
    if (!BASE58_INDEX.has(value[i])) return false;
  }
  return true;
}

export function encodeBase58Fixed(value: number, width: number): string {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid Base-58 integer value: ${value}`);
  }
  const max = 58 ** width;
  if (value >= max) {
    throw new Error(`Value ${value} exceeds Base-58 capacity for width ${width}`);
  }
  const chars = new Array<string>(width).fill(APWC_BASE58_ALPHABET[0]);
  let n = value;
  for (let i = width - 1; i >= 0 && n > 0; i--) {
    const rem = n % 58;
    chars[i] = APWC_BASE58_ALPHABET[rem];
    n = Math.floor(n / 58);
  }
  return chars.join("");
}

export function decodeBase58Fixed(str: string): number {
  let acc = 0;
  for (let i = 0; i < str.length; i++) {
    const idx = BASE58_INDEX.get(str[i]);
    if (idx === undefined) {
      throw new Error(`Invalid Base-58 character '${str[i]}'`);
    }
    acc = acc * 58 + idx;
  }
  return acc;
}

async function sha256Bytes(input: string): Promise<Uint8Array> {
  const bytes = new TextEncoder().encode(input);
  if (globalThis.crypto?.subtle?.digest) {
    const buf = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return new Uint8Array(buf);
  }
  const { createHash } = await import("node:crypto");
  return new Uint8Array(createHash("sha256").update(bytes).digest());
}

async function computeChecksumChar(payload20: string): Promise<string> {
  const digest = await sha256Bytes(payload20);
  let mod = 0;
  for (let i = 0; i < digest.length; i++) {
    mod = (mod * 256 + digest[i]) % 58;
  }
  return APWC_BASE58_ALPHABET[mod];
}

function normalizeScope(scope?: string): string {
  const raw = (scope ?? "GL").trim().toUpperCase();
  if (raw.length !== 2 || !isBase58String(raw)) {
    throw new Error(`Invalid APWC scope '${scope}': must be 2 Base-58 characters`);
  }
  return raw;
}

export async function generateApwc(input: ApwcInput): Promise<string> {
  const hostCode = APWC_HOSTS[input.host];
  if (!hostCode) throw new Error(`Unknown APWC host: ${String(input.host)}`);

  const entityCode = APWC_ENTITIES[input.entity];
  if (!entityCode) throw new Error(`Unknown APWC entity: ${String(input.entity)}`);

  const channelCode = APWC_CHANNELS[input.channel];
  if (!channelCode) throw new Error(`Unknown APWC channel: ${String(input.channel)}`);

  const scopeCode = normalizeScope(input.scope);

  const version = input.version ?? 1;
  if (!Number.isInteger(version) || version < 1 || version > 3363) {
    throw new Error(`APWC version must be an integer in 1..3363 (got ${version})`);
  }

  const tsSeconds =
    input.customTimestamp !== undefined
      ? Math.floor(input.customTimestamp)
      : Math.floor(Date.now() / 1000);
  const deltaSeconds = Math.max(0, tsSeconds - APWC_EPOCH_SECONDS);

  const tsPart = encodeBase58Fixed(deltaSeconds, 8);
  const verPart = encodeBase58Fixed(version, 2);
  const payload20 = `${APWC_PREFIX}${tsPart}${verPart}${hostCode}${entityCode}${scopeCode}${channelCode}`;
  const checksum = await computeChecksumChar(payload20);
  return `${payload20}${checksum}`;
}

export async function validateApwc(
  code: string
): Promise<{ valid: boolean; reason?: string }> {
  if (typeof code !== "string" || code.length !== APWC_LENGTH) {
    return { valid: false, reason: "invalid_length" };
  }
  if (!code.startsWith(APWC_PREFIX)) {
    return { valid: false, reason: "invalid_prefix" };
  }
  if (!isBase58String(code)) {
    return { valid: false, reason: "invalid_base58" };
  }

  const verCode = code.slice(10, 12);
  const version = decodeBase58Fixed(verCode);
  if (version < 1 || version > 3363) {
    return { valid: false, reason: "invalid_version" };
  }

  const hostCode = code.slice(12, 14);
  if (!HOST_BY_CODE.has(hostCode)) {
    return { valid: false, reason: "unknown_host" };
  }

  const entityCode = code.slice(14, 16);
  if (!ENTITY_BY_CODE.has(entityCode)) {
    return { valid: false, reason: "unknown_entity" };
  }

  const channelCode = code.slice(18, 20);
  if (!CHANNEL_BY_CODE.has(channelCode)) {
    return { valid: false, reason: "unknown_channel" };
  }

  const payload20 = code.slice(0, 20);
  const expectedChecksum = await computeChecksumChar(payload20);
  if (code[20] !== expectedChecksum) {
    return { valid: false, reason: "invalid_checksum" };
  }

  return { valid: true };
}

export async function parseApwc(code: string): Promise<ParsedApwc> {
  const check = await validateApwc(code);
  if (!check.valid) {
    throw new Error(`Invalid APWC code (${check.reason ?? "unknown"})`);
  }

  const deltaSeconds = decodeBase58Fixed(code.slice(2, 10));
  const timestamp = APWC_EPOCH_SECONDS + deltaSeconds;
  const version = decodeBase58Fixed(code.slice(10, 12));
  const hostCode = code.slice(12, 14);
  const entityCode = code.slice(14, 16);
  const scope = code.slice(16, 18);
  const channelCode = code.slice(18, 20);
  const checksum = code[20];

  return {
    apwc: code,
    prefix: APWC_PREFIX,
    timestamp,
    datetime: new Date(timestamp * 1000).toISOString(),
    version,
    host: HOST_BY_CODE.get(hostCode)!,
    hostCode,
    entity: ENTITY_BY_CODE.get(entityCode)!,
    entityCode,
    scope,
    channel: CHANNEL_BY_CODE.get(channelCode)!,
    channelCode,
    checksum,
    valid: true,
  };
}

export function buildVersionedSubjectDid(
  domain: string,
  kind: "pages" | "publications",
  slug: string,
  version: number,
  siteApwcFallback?: string
): string {
  const cleanDomain = (domain ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/[^a-z0-9.-]/g, "");
  const cleanSlug = (slug ?? "")
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .replace(/\s+/g, "-") || "untitled";
  const v = Number.isInteger(version) && version >= 1 ? version : 1;

  if (cleanDomain) {
    return `did:apw:${cleanDomain}:${kind}:${cleanSlug}:v${v}`;
  }
  const fallback = (siteApwcFallback ?? "").trim();
  if (fallback && isBase58String(fallback)) {
    return `did:apwc:${fallback}:${kind}:${cleanSlug}:v${v}`;
  }
  return `did:apwc:local:${kind}:${cleanSlug}:v${v}`;
}

export async function computeContentHash(content: string): Promise<string> {
  const digest = await sha256Bytes(String(content ?? ""));
  let hex = "";
  for (let i = 0; i < digest.length; i++) {
    hex += digest[i].toString(16).padStart(2, "0");
  }
  return `sha256:${hex}`;
}

export async function evolveApwcLineage(
  current: ApwcLineage | undefined,
  nextContentHash: string,
  params: ApwcEvolveParams
): Promise<ApwcLineage> {
  if (current && current.contentHash === nextContentHash) {
    return { ...current };
  }

  const nextVersion = current ? current.version + 1 : 1;
  const code = await generateApwc({
    host: params.host,
    entity: params.entity,
    scope: params.scope,
    channel: params.channel,
    version: nextVersion,
    customTimestamp: params.customTimestamp,
  });

  const subjectDid = buildVersionedSubjectDid(
    params.domain ?? "",
    params.kind,
    params.slug,
    nextVersion,
    params.siteApwcFallback
  );

  return {
    code,
    subjectDid,
    version: nextVersion,
    ...(current ? { parentApwc: current.code, previousHash: current.contentHash } : {}),
    contentHash: nextContentHash,
  };
}
