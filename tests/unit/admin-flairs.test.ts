import { describe, expect, it } from "vitest";
import { countFlairs, readPostFlairs, renameFlairInPosts } from "../../src/lib/admin/flairs";
import { parseFrontmatterDocument } from "../../src/lib/admin/frontmatter";

const post = (slug: string, flairs: string, extra = "") => ({
  path: `site-profiles/starter/posts/${slug}.md`,
  slug,
  raw: `---\ntitle: ${slug}\nflairs: ${flairs}\napwc:\n  code: apwc-1\n  version: 2\n  contentHash: abc\nprovenance:\n  type: auto\n  agentName: bot\n${extra}---\n\nCuerpo ${slug}\n`,
});

const posts = [
  post("a", "[Open Source, Guía]"),
  post("b", "[open source, FOSS]"),
  post("c", "[Guía]"),
];

describe("admin flairs", () => {
  it("counts flairs case-insensitively", () => {
    const usage = countFlairs(posts);
    const os = usage.find((u) => u.name.toLowerCase() === "open source")!;
    expect(os.count).toBe(2);
    expect(os.slugs).toEqual(["a", "b"]);
    expect(usage.find((u) => u.name === "Guía")!.count).toBe(2);
  });

  it("renames Open Source -> FOSS preserving order, case, apwc and provenance", () => {
    const changes = renameFlairInPosts(posts, "Open Source", "FOSS");
    expect(changes.map((c) => c.slug)).toEqual(["a", "b"]);
    const a = changes[0];
    expect(a.after).toEqual(["FOSS", "Guía"]);
    const before = parseFrontmatterDocument(posts[0].raw).fields;
    const after = parseFrontmatterDocument(a.nextRaw).fields;
    expect(after.apwc).toEqual(before.apwc);
    expect(after.provenance).toEqual(before.provenance);
    expect(a.nextRaw).toContain("Cuerpo a");
  });

  it("merges with case-insensitive dedupe when the target already exists", () => {
    const changes = renameFlairInPosts(posts, "Open Source", "foss");
    const b = changes.find((c) => c.slug === "b")!;
    expect(b.after).toEqual(["foss"]);
    expect(readPostFlairs(b.nextRaw)).toEqual(["foss"]);
  });

  it("returns no changes for unused flairs or empty target", () => {
    expect(renameFlairInPosts(posts, "nada", "x")).toEqual([]);
    expect(renameFlairInPosts(posts, "Guía", "  ")).toEqual([]);
  });
});
