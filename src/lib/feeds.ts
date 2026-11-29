// Pure RSS 2.0 (<content:encoded>) & Atom 1.0 (RFC 4287) feed generator.
// Zero Node-only imports and zero functions/ imports so static Astro build,
// Cloudflare Pages Functions, self-host Node runtime, and unit tests share it.

import {
  escapeHtml,
  getRepostLabel,
  renderSafeMarkdown,
  type PublicationRepostOf,
} from "./publications";

export interface FeedItem {
  slug: string;
  title: string;
  description?: string;
  url: string;
  bodyMarkdown: string;
  flairs?: string[];
  pubDate: Date | string;
  updatedAt?: Date | string;
  lang?: string;
  repostOf?: PublicationRepostOf | null;
}

function renderRepostBlockquote(repostOf: PublicationRepostOf | null | undefined): string {
  if (!repostOf || !repostOf.url) return "";
  const label = escapeHtml(getRepostLabel(repostOf.kind));
  const title = escapeHtml(repostOf.title || repostOf.url);
  const author = repostOf.author ? ` — ${escapeHtml(repostOf.author)}` : "";
  const excerpt = repostOf.excerpt ? `<p>${escapeHtml(repostOf.excerpt)}</p>` : "";
  return `<blockquote><p><strong>${label}:</strong> <a href="${escapeHtml(repostOf.url)}">${title}</a>${author}</p>${excerpt}</blockquote>`;
}

export interface FeedBuildInput {
  siteTitle: string;
  siteDescription?: string;
  siteUrl: string;
  feedUrl: string;
  lang?: string;
  items: readonly FeedItem[];
}

export function escapeXml(str: unknown): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function wrapCdata(html: string): string {
  const safe = String(html ?? "").replace(/\]\]>/g, "]]]]><![CDATA[>");
  return `<![CDATA[${safe}]]>`;
}

export function absolutizeHtmlUrls(html: string, siteOrigin: string): string {
  const raw = String(html ?? "");
  if (!siteOrigin) return raw;
  let origin = siteOrigin.trim().replace(/\/+$/, "");
  try {
    origin = new URL(siteOrigin).origin;
  } catch {
    // Keep trimmed origin if not a full URL
  }
  if (!origin || origin === "/") return raw;

  return raw.replace(
    /\b(href|src)="(\/(?!\/)[^"]*)"/gi,
    (_m, attr: string, path: string) => `${attr}="${escapeXml(`${origin}${path}`)}"`
  );
}

function oneLine(text: string): string {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

function toDate(value: Date | string | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function sortFeedItemsDesc(items: readonly FeedItem[]): FeedItem[] {
  return [...items].sort((a, b) => {
    const ta = toDate(a.pubDate)?.getTime() ?? 0;
    const tb = toDate(b.pubDate)?.getTime() ?? 0;
    if (tb !== ta) return tb - ta;
    return a.slug.localeCompare(b.slug);
  });
}

export function mergeFeedItems(
  staticItems: readonly FeedItem[],
  dynamicItems: readonly FeedItem[]
): FeedItem[] {
  const bySlug = new Map<string, FeedItem>();
  for (const item of staticItems) {
    if (item?.slug) bySlug.set(item.slug, item);
  }
  for (const dyn of dynamicItems) {
    if (!dyn?.slug) continue;
    const prev = bySlug.get(dyn.slug);
    if (!prev) {
      bySlug.set(dyn.slug, dyn);
      continue;
    }
    const prevTs = toDate(prev.updatedAt ?? prev.pubDate)?.getTime() ?? 0;
    const dynTs = toDate(dyn.updatedAt ?? dyn.pubDate)?.getTime() ?? 0;
    bySlug.set(dyn.slug, dynTs >= prevTs ? dyn : prev);
  }
  return sortFeedItemsDesc(Array.from(bySlug.values()));
}

export function buildRssXml(input: FeedBuildInput): string {
  const channelTitle = oneLine(input.siteTitle) || "Portaless";
  const siteUrl = String(input.siteUrl || "/").replace(/\/+$/, "") || "/";
  const language = input.lang || "es";
  const sorted = sortFeedItemsDesc(input.items);

  let latestDate: Date | null = null;
  for (const item of sorted) {
    const d = toDate(item.pubDate);
    if (d && (!latestDate || d.getTime() > latestDate.getTime())) {
      latestDate = d;
    }
  }

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${escapeXml(channelTitle)}</title>`,
    `    <link>${escapeXml(siteUrl)}</link>`,
    `    <description>${escapeXml(oneLine(input.siteDescription || ""))}</description>`,
    `    <language>${escapeXml(language)}</language>`,
    `    <atom:link href="${escapeXml(input.feedUrl)}" rel="self" type="application/rss+xml" />`,
  ];

  if (latestDate) {
    lines.push(`    <lastBuildDate>${escapeXml(latestDate.toUTCString())}</lastBuildDate>`);
  }

  for (const item of sorted) {
    const url = item.url.trim();
    const pubDate = toDate(item.pubDate);
    const description = item.description ? oneLine(item.description) : "";
    const html = `${renderRepostBlockquote(item.repostOf)}${absolutizeHtmlUrls(renderSafeMarkdown(item.bodyMarkdown || ""), siteUrl)}`;

    lines.push("    <item>");
    lines.push(`      <title>${escapeXml(oneLine(item.title) || item.slug)}</title>`);
    if (url) {
      lines.push(`      <link>${escapeXml(url)}</link>`);
      lines.push(`      <guid isPermaLink="true">${escapeXml(url)}</guid>`);
    }
    if (pubDate) {
      lines.push(`      <pubDate>${escapeXml(pubDate.toUTCString())}</pubDate>`);
    }
    if (description) {
      lines.push(`      <description>${escapeXml(description)}</description>`);
    }
    for (const flair of item.flairs ?? []) {
      const cleanFlair = oneLine(flair);
      if (cleanFlair) {
        lines.push(`      <category>${escapeXml(cleanFlair)}</category>`);
      }
    }
    lines.push(`      <content:encoded>${wrapCdata(html)}</content:encoded>`);
    lines.push("    </item>");
  }

  lines.push("  </channel>", "</rss>", "");
  return lines.join("\n");
}

export function buildAtomXml(input: FeedBuildInput): string {
  const feedTitle = oneLine(input.siteTitle) || "Portaless";
  const siteUrl = String(input.siteUrl || "/").replace(/\/+$/, "") || "/";
  const language = input.lang || "es";
  const sorted = sortFeedItemsDesc(input.items);

  let latestDate: Date | null = null;
  for (const item of sorted) {
    const d = toDate(item.updatedAt ?? item.pubDate);
    if (d && (!latestDate || d.getTime() > latestDate.getTime())) {
      latestDate = d;
    }
  }
  const feedUpdatedIso = (latestDate ?? new Date(0)).toISOString();

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="${escapeXml(language)}">`,
    `  <id>${escapeXml(input.feedUrl)}</id>`,
    `  <title>${escapeXml(feedTitle)}</title>`,
    `  <subtitle>${escapeXml(oneLine(input.siteDescription || ""))}</subtitle>`,
    `  <updated>${escapeXml(feedUpdatedIso)}</updated>`,
    `  <link href="${escapeXml(input.feedUrl)}" rel="self" type="application/atom+xml" />`,
    `  <link href="${escapeXml(siteUrl)}" rel="alternate" type="text/html" />`,
  ];

  for (const item of sorted) {
    const url = item.url.trim() || `${siteUrl}/${encodeURIComponent(item.slug)}/`;
    const pubDate = toDate(item.pubDate);
    const updatedDate = toDate(item.updatedAt ?? item.pubDate) ?? pubDate;
    const summary = item.description ? oneLine(item.description) : "";
    const html = `${renderRepostBlockquote(item.repostOf)}${absolutizeHtmlUrls(renderSafeMarkdown(item.bodyMarkdown || ""), siteUrl)}`;

    lines.push("  <entry>");
    lines.push(`    <id>${escapeXml(url)}</id>`);
    lines.push(`    <title>${escapeXml(oneLine(item.title) || item.slug)}</title>`);
    lines.push(`    <link href="${escapeXml(url)}" rel="alternate" type="text/html" />`);
    if (pubDate) {
      lines.push(`    <published>${escapeXml(pubDate.toISOString())}</published>`);
    }
    if (updatedDate) {
      lines.push(`    <updated>${escapeXml(updatedDate.toISOString())}</updated>`);
    }
    if (summary) {
      lines.push(`    <summary>${escapeXml(summary)}</summary>`);
    }
    for (const flair of item.flairs ?? []) {
      const cleanFlair = oneLine(flair);
      if (cleanFlair) {
        lines.push(`    <category term="${escapeXml(cleanFlair)}" />`);
      }
    }
    lines.push(`    <content type="html">${escapeXml(html)}</content>`);
    lines.push("  </entry>");
  }

  lines.push("</feed>", "");
  return lines.join("\n");
}
