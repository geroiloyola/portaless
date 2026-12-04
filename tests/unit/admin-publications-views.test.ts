import { describe, expect, it } from "vitest";
import {
  buildDraftItems,
  classifyPosts,
  editorHref,
  parseLocalPostDraftKey,
  readLocalPostDrafts,
  type EditorialPost,
} from "../../src/lib/admin/publications-views";

const NOW = Date.parse("2026-12-04T12:00:00Z");
const p = (slug: string, o: Partial<EditorialPost> = {}): EditorialPost => ({
  slug,
  title: slug,
  flairs: [],
  pubDate: "2026-11-01",
  ...o,
});

function storage(entries: Record<string, string>) {
  const keys = Object.keys(entries);
  return {
    length: keys.length,
    key: (i: number) => keys[i] ?? null,
    getItem: (k: string) => entries[k] ?? null,
  };
}

describe("publications views", () => {
  const posts = [
    p("pub", { pubDate: "2026-10-01" }),
    p("pub-newer", { pubDate: "2026-11-20" }),
    p("draft-md", { draft: true }),
    p("draft-status", { status: "draft" }),
    p("later", { publishAt: "2027-01-01T00:00:00Z" }),
    p("soon", { publishAt: "2026-12-10T00:00:00Z" }),
    p("past-schedule", { publishAt: "2026-11-01T00:00:00Z" }),
    p("bot", { provenanceType: "auto" }),
    p("bot-draft", { provenanceType: "auto", draft: true }),
    p("rev", { provenanceType: "revisada" }),
  ];

  it("classifies exactly", () => {
    const v = classifyPosts(posts, NOW);
    expect(new Set(v.published.map((x) => x.slug))).toEqual(
      new Set(["pub", "pub-newer", "past-schedule", "bot", "rev"])
    );
    expect(v.published[0].slug).toBe("pub-newer");
    expect(v.scheduled.map((x) => x.slug)).toEqual(["soon", "later"]);
    expect(v.repoDrafts.map((x) => x.slug).sort()).toEqual(["bot-draft", "draft-md", "draft-status"]);
    expect(v.review.map((x) => x.slug)).toEqual(["bot"]);
  });

  it("reads local github:post drafts and merges them with repo drafts", () => {
    const local = readLocalPostDrafts(
      storage({
        "portaless:draft:github:post:mi-nota": JSON.stringify({
          v: 1,
          savedAt: "2026-12-04T10:00:00Z",
          markdown: "---\ntitle: Mi nota\n---\nhola",
        }),
        "portaless:draft:github:page:home": JSON.stringify({ v: 1, savedAt: "x", markdown: "x" }),
        "other:key": "x",
        "portaless:draft:github:post:broken": "{not json",
      })
    );
    expect(local).toHaveLength(1);
    expect(local[0]).toMatchObject({ slug: "mi-nota", title: "Mi nota" });
    const items = buildDraftItems([p("draft-md", { draft: true })], local);
    expect(items.map((i) => [i.slug, i.source])).toEqual([
      ["mi-nota", "local"],
      ["draft-md", "repo"],
    ]);
    expect(parseLocalPostDraftKey("portaless:draft:node:post:abc")).toEqual({ mode: "node", slug: "abc" });
    expect(parseLocalPostDraftKey("portaless:draft:node:page:abc")).toBeNull();
  });

  it("builds editor deep links", () => {
    expect(editorHref("", { slug: "a b", review: true })).toBe("/admin/publications?slug=a%20b&review=1");
    expect(editorHref("/x", { isNew: "manual" })).toBe("/x/admin/publications?new=manual");
  });
});
