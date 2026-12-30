import { isPubliclyPublishable } from "@portaless/deploy-engine/draft-filter";
import { versionHref, type ContentPage } from "./content-pages";
import { publishedPosts } from "./llms-txt";
import { isProtectedAccess, normalizePostAccess } from "./post-access";
import {
  extractPagePlainText,
  stripMarkupToPlainText,
  type SearchEntry,
} from "./static-search";

export interface SearchIndexPostInput {
  id: string;
  body?: string;
  data: {
    title: string;
    description?: string;
    pubDate: Date | string;
    publishAt?: Date | string | null;
    draft?: boolean;
    tags?: string[];
    lang?: string;
    /** M-20A: control de acceso (paywall fail-closed en el indice de busqueda). */
    access?: "public" | "members" | "paid";
    offerSlug?: string;
    teaser?: string;
  };
}

export interface BuildSearchIndexInput {
  pages: readonly ContentPage[];
  posts: readonly SearchIndexPostInput[];
  basePath?: string;
  now?: Date;
}

function normalizeBasePath(basePath = "/"): string {
  const trimmed = String(basePath || "/").trim();
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

function toIsoDate(value: Date | string | undefined): string {
  if (!value) return "";
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "" : value.toISOString().slice(0, 10);
  }
  const str = String(value).trim();
  if (!str) return "";
  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? str.slice(0, 10) : parsed.toISOString().slice(0, 10);
}

export function buildSearchIndexItems(input: BuildSearchIndexInput): SearchEntry[] {
  const base = normalizeBasePath(input.basePath ?? "/");
  const baseNoSlash = base === "/" ? "" : base.replace(/\/+$/, "");
  const entries: SearchEntry[] = [];

  for (const page of input.pages) {
    if (!page?.primary || !isPubliclyPublishable(page.primary.layout)) continue;
    for (const version of page.versions) {
      if (!isPubliclyPublishable(version.layout)) continue;
      const url = versionHref(version, base);
      const flairs = Array.isArray(version.layout.flairs)
        ? version.layout.flairs.map((f) => String(f).trim()).filter(Boolean)
        : [];
      entries.push({
        id: `page:${version.slug}:${version.locale}:${version.primary ? "primary" : "tr"}`,
        kind: "page",
        title: String(version.layout.title || version.slug),
        description: String(version.layout.description ?? ""),
        url,
        flairs,
        lang: String(version.locale || "en"),
        date: "",
        text: extractPagePlainText(version.layout, 1500),
      });
    }
  }

  const visiblePosts = publishedPosts(
    input.posts.map((p) => ({
      ...p,
      data: {
        ...p.data,
        pubDate: p.data.pubDate instanceof Date ? p.data.pubDate : new Date(p.data.pubDate),
      },
    })),
    input.now,
  );

  for (const post of visiblePosts) {
    const slugSegments = String(post.id)
      .split("/")
      .filter((s) => s && s !== "." && s !== "..")
      .map((s) => encodeURIComponent(s))
      .join("/");
    const url = `${baseNoSlash}/blog/${slugSegments}/`;
    const flairs = Array.isArray(post.data.tags)
      ? post.data.tags.map((t) => String(t).trim()).filter(Boolean)
      : [];
    // M-20A (paywall fail-closed): un post protegido aporta CERO caracteres de
    // su cuerpo al indice — el texto indexable es solo el teaser (o vacio).
    const protectedPost = isProtectedAccess(post.data.access);
    const bodyText = protectedPost
      ? String(post.data.teaser ?? "").slice(0, 600)
      : stripMarkupToPlainText(post.body ?? "").slice(0, 1500);
    entries.push({
      id: `publication:${post.id}`,
      kind: "publication",
      title: String(post.data.title || post.id),
      description: String(post.data.description ?? ""),
      url,
      flairs,
      lang: String(post.data.lang || "en"),
      date: toIsoDate(post.data.pubDate),
      text: bodyText,
      access: normalizePostAccess(post.data.access),
      ...(post.data.offerSlug ? { offerSlug: post.data.offerSlug } : {}),
    });
  }

  return entries;
}
