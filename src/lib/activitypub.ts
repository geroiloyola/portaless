// Pure ActivityPub (Read-Only Phase 1) generator:
//   - WebFinger (RFC 7033, application/jrd+json)
//   - ActivityStreams 2.0 Actor (Person, application/activity+json)
//   - ActivityStreams 2.0 Outbox (OrderedCollection of Create -> Article)
//
// Zero Node-only imports and zero functions/ imports so static Astro build,
// Cloudflare Pages Functions, self-host Node runtime, and unit tests share it.

import { absolutizeHtmlUrls } from "./feeds";
import {
  escapeHtml,
  getRepostLabel,
  renderSafeMarkdown,
  type PublicationRepostOf,
} from "./publications";

export const ACTIVITYSTREAMS_CONTEXT = "https://www.w3.org/ns/activitystreams";
export const SECURITY_CONTEXT = "https://w3id.org/security/v1";
export const ACTIVITYSTREAMS_PUBLIC = "https://www.w3.org/ns/activitystreams#Public";
export const MAX_OUTBOX_ITEMS = 50;

export interface ActivityPubSiteConfig {
  handle?: string;
  siteName?: string;
  siteUrl?: string;
}

export interface ParsedWebFingerResource {
  handle: string;
  domain: string;
  subject: string;
}

export interface WebFingerInput {
  handle: string;
  domain: string;
  actorUrl: string;
  profileUrl: string;
}

export interface ActorDocumentInput {
  actorUrl: string;
  outboxUrl: string;
  /**
   * v0.12.0: inbox ActivityPub del nodo (POST /ap/inbox). Solo se declara en
   * Modo Nodo / Cloudflare, donde existe el endpoint; un build estatico no
   * tiene inbox y por eso no lo anuncia en lugar de publicar una URL muerta.
   */
  inboxUrl?: string;
  /** sharedInbox para instancias que agrupan entregas (opcional). */
  sharedInboxUrl?: string;
  handle: string;
  name?: string;
  summary?: string;
  profileUrl: string;
  iconUrl?: string;
  publicKeyMultibase?: string;
  did?: string;
  alsoKnownAs?: string[];
}

export interface OutboxItemInput {
  slug: string;
  title: string;
  description?: string;
  url: string;
  bodyMarkdown: string;
  flairs?: string[];
  pubDate: Date | string;
  updatedAt?: Date | string;
  repostOf?: PublicationRepostOf | null;
}

export interface OutboxCollectionInput {
  outboxUrl: string;
  actorUrl: string;
  siteUrl?: string;
  items: readonly OutboxItemInput[];
}

function oneLine(text: unknown): string {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

function sanitizeHandle(raw: unknown): string {
  const cleaned = String(raw ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-_.]+|[-_.]+$/g, "")
    .replace(/-{2,}/g, "-");
  return cleaned.slice(0, 64);
}

function extractDomain(siteUrl: unknown): string {
  const raw = String(siteUrl ?? "").trim();
  if (!raw) return "localhost";
  try {
    const parsed = new URL(raw);
    return parsed.host.toLowerCase() || "localhost";
  } catch {
    const stripped = raw.replace(/^https?:\/\//i, "").split("/")[0]?.trim().toLowerCase();
    return stripped || "localhost";
  }
}

/**
 * Derives a safe lowercase handle and domain for WebFinger & ActivityPub Actor.
 */
export function resolveActorHandle(siteConfig: ActivityPubSiteConfig = {}): {
  handle: string;
  domain: string;
} {
  const fromHandle = sanitizeHandle(siteConfig.handle);
  const fromName = sanitizeHandle(siteConfig.siteName);
  const handle = fromHandle || fromName || "site";
  const domain = extractDomain(siteConfig.siteUrl);
  return { handle, domain };
}

/**
 * Strictly parses an `acct:<handle>@<domain>` WebFinger resource URI.
 * Rejects invalid schemes, control characters, whitespace, or mismatched domains.
 */
export function parseWebFingerResource(
  resource: string | null | undefined,
  expectedDomain?: string
): ParsedWebFingerResource | null {
  if (typeof resource !== "string") return null;
  const trimmed = resource.trim();
  if (!trimmed || trimmed.length > 320) return null;
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) return null;
  if (!trimmed.toLowerCase().startsWith("acct:")) return null;

  const rest = trimmed.slice(5);
  const atIndex = rest.indexOf("@");
  if (atIndex <= 0 || atIndex !== rest.lastIndexOf("@")) return null;

  const rawHandle = rest.slice(0, atIndex).toLowerCase();
  const rawDomain = rest.slice(atIndex + 1).toLowerCase();

  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(rawHandle)) return null;
  if (!/^[a-z0-9.-]+(?::[0-9]{1,5})?$/.test(rawDomain)) return null;
  if (rawDomain.startsWith(".") || rawDomain.endsWith(".") || rawDomain.includes("..")) {
    return null;
  }

  if (expectedDomain) {
    const expected = expectedDomain.trim().toLowerCase();
    if (expected && rawDomain !== expected) return null;
  }

  return {
    handle: rawHandle,
    domain: rawDomain,
    subject: `acct:${rawHandle}@${rawDomain}`,
  };
}

/**
 * Builds an RFC 7033 WebFinger JRD document.
 */
export function buildWebFinger(input: WebFingerInput) {
  const subject = `acct:${input.handle}@${input.domain}`;
  const aliases = Array.from(new Set([input.profileUrl, input.actorUrl].filter(Boolean)));
  return {
    subject,
    aliases,
    links: [
      {
        rel: "self",
        type: "application/activity+json",
        href: input.actorUrl,
      },
      {
        rel: "http://webfinger.net/rel/profile-page",
        type: "text/html",
        href: input.profileUrl,
      },
    ],
  };
}

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function encodeBase58Btc(bytes: Uint8Array): string {
  let num = 0n;
  for (const byte of bytes) {
    num = (num << 8n) | BigInt(byte);
  }
  let encoded = "";
  while (num > 0n) {
    const rem = Number(num % 58n);
    num = num / 58n;
    encoded = BASE58_ALPHABET[rem] + encoded;
  }
  for (const byte of bytes) {
    if (byte === 0) encoded = "1" + encoded;
    else break;
  }
  return `z${encoded}`;
}

function decodeBase64Url(b64url: string): Uint8Array | null {
  try {
    const padLen = (4 - (b64url.length % 4)) % 4;
    const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

/**
 * Converts a public Ed25519 JWK (only `x`, never `d`) into a W3C Multikey
 * `publicKeyMultibase` string (`z6Mk...`). Returns null if invalid.
 */
export function ed25519JwkToMultibase(publicKeyJwk: unknown): string | null {
  if (!publicKeyJwk || typeof publicKeyJwk !== "object") return null;
  const jwk = publicKeyJwk as Record<string, unknown>;
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string") {
    return null;
  }
  const raw = decodeBase64Url(jwk.x);
  if (!raw || raw.length !== 32) return null;
  const prefixed = new Uint8Array(2 + raw.length);
  prefixed[0] = 0xed;
  prefixed[1] = 0x01;
  prefixed.set(raw, 2);
  return encodeBase58Btc(prefixed);
}

/**
 * Builds an ActivityStreams 2.0 Actor JSON-LD document.
 * Never emits any private key material.
 */
export function buildActorDocument(input: ActorDocumentInput) {
  const alsoKnownAs = Array.from(
    new Set(
      [
        ...(typeof input.did === "string" && input.did.startsWith("did:") ? [input.did] : []),
        ...(Array.isArray(input.alsoKnownAs) ? input.alsoKnownAs.filter((v) => typeof v === "string" && v.trim()) : []),
      ]
    )
  );

  const doc: Record<string, unknown> = {
    "@context": [ACTIVITYSTREAMS_CONTEXT, SECURITY_CONTEXT],
    id: input.actorUrl,
    type: "Person",
    preferredUsername: input.handle,
    name: oneLine(input.name) || input.handle,
    summary: oneLine(input.summary || ""),
    url: input.profileUrl,
    outbox: input.outboxUrl,
    manuallyApprovesFollowers: false,
    discoverable: true,
  };

  if (alsoKnownAs.length > 0) {
    doc.alsoKnownAs = alsoKnownAs;
  }

  if (input.inboxUrl) {
    doc.inbox = input.inboxUrl;
    const sharedInbox = input.sharedInboxUrl || input.inboxUrl;
    doc.endpoints = { sharedInbox };
  }

  if (input.iconUrl && /^https?:\/\//i.test(input.iconUrl)) {
    doc.icon = {
      type: "Image",
      url: input.iconUrl,
    };
  }

  if (input.publicKeyMultibase && typeof input.publicKeyMultibase === "string") {
    const keyId = `${input.actorUrl}#main-key`;
    doc.assertionMethod = [
      {
        id: keyId,
        type: "Multikey",
        controller: input.actorUrl,
        publicKeyMultibase: input.publicKeyMultibase,
      },
    ];
    doc.publicKey = {
      id: keyId,
      owner: input.actorUrl,
      publicKeyMultibase: input.publicKeyMultibase,
    };
  }

  return doc;
}

function toDate(value: Date | string | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function renderRepostBlockquote(repostOf: PublicationRepostOf | null | undefined): string {
  if (!repostOf || !repostOf.url) return "";
  const label = escapeHtml(getRepostLabel(repostOf.kind));
  const title = escapeHtml(repostOf.title || repostOf.url);
  const author = repostOf.author ? ` — ${escapeHtml(repostOf.author)}` : "";
  const excerpt = repostOf.excerpt ? `<p>${escapeHtml(repostOf.excerpt)}</p>` : "";
  return `<blockquote><p><strong>${label}:</strong> <a href="${escapeHtml(repostOf.url)}">${title}</a>${author}</p>${excerpt}</blockquote>`;
}

function originFromUrl(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

/**
 * Builds an ActivityStreams 2.0 OrderedCollection Outbox with up to 50 live
 * publications projected as `Create` -> `Article`.
 */
export function buildOutboxCollection(input: OutboxCollectionInput) {
  const siteOrigin = (input.siteUrl ? originFromUrl(input.siteUrl) : "") || originFromUrl(input.actorUrl);

  const sorted = [...input.items]
    .sort((a, b) => {
      const ta = toDate(a.pubDate)?.getTime() ?? 0;
      const tb = toDate(b.pubDate)?.getTime() ?? 0;
      if (tb !== ta) return tb - ta;
      return a.slug.localeCompare(b.slug);
    })
    .slice(0, MAX_OUTBOX_ITEMS);

  const orderedItems = sorted.map((item) => {
    const objectUrl = item.url.trim();
    const publishedDate = toDate(item.pubDate) ?? new Date(0);
    const publishedIso = publishedDate.toISOString();
    const sanitizedHtml = absolutizeHtmlUrls(renderSafeMarkdown(item.bodyMarkdown || ""), siteOrigin);
    const content = `${renderRepostBlockquote(item.repostOf)}${sanitizedHtml}`;

    const tags = (item.flairs ?? [])
      .map((f) => oneLine(f).replace(/^#+/, ""))
      .filter(Boolean)
      .slice(0, 12)
      .map((tag) => ({
        type: "Hashtag",
        href: siteOrigin ? `${siteOrigin}/explore/?flair=${encodeURIComponent(tag)}` : `/explore/?flair=${encodeURIComponent(tag)}`,
        name: `#${tag}`,
      }));

    const article: Record<string, unknown> = {
      id: objectUrl,
      type: "Article",
      attributedTo: input.actorUrl,
      name: oneLine(item.title) || item.slug,
      summary: oneLine(item.description || ""),
      content,
      url: objectUrl,
      published: publishedIso,
      to: [ACTIVITYSTREAMS_PUBLIC],
      tag: tags,
    };

    if (item.repostOf?.kind === "reply" && item.repostOf.url) {
      article.inReplyTo = item.repostOf.url;
    }

    return {
      id: `${objectUrl}#create`,
      type: "Create",
      actor: input.actorUrl,
      published: publishedIso,
      to: [ACTIVITYSTREAMS_PUBLIC],
      cc: [],
      object: article,
    };
  });

  return {
    "@context": ACTIVITYSTREAMS_CONTEXT,
    id: input.outboxUrl,
    type: "OrderedCollection",
    totalItems: orderedItems.length,
    orderedItems,
  };
}
