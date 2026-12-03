import { describe, expect, it } from "vitest";
import { computeLineDiff, formatUnifiedPatch } from "../../src/lib/admin/line-diff";

describe("line-diff (Myers + context collapse + unified patch)", () => {
  it("handles identical and empty inputs", () => {
    const empty = computeLineDiff("", "");
    expect(empty.added).toBe(0);
    expect(empty.removed).toBe(0);
    expect(empty.hunks).toEqual([]);

    const same = computeLineDiff("a\nb\nc", "a\nb\nc");
    expect(same.added).toBe(0);
    expect(same.removed).toBe(0);
    expect(same.hunks).toHaveLength(1);
    expect(same.hunks[0].kind).toBe("changes");

    const addOnly = computeLineDiff("", "linea 1\nlinea 2");
    expect(addOnly.added).toBe(2);
    expect(addOnly.removed).toBe(0);

    const delOnly = computeLineDiff("linea 1\nlinea 2", "");
    expect(delOnly.added).toBe(0);
    expect(delOnly.removed).toBe(2);
  });

  it("computes minimal Myers additions, deletions, and unchanged context", () => {
    const before = ["titulo", "intro", "viejo", "cierre"].join("\n");
    const after = ["titulo", "intro", "nuevo 1", "nuevo 2", "cierre"].join("\n");
    const diff = computeLineDiff(before, after, 1);

    expect(diff.added).toBe(2);
    expect(diff.removed).toBe(1);
    expect(diff.lines.map((l) => `${l.kind}:${l.text}`)).toEqual([
      "ctx:titulo",
      "ctx:intro",
      "del:viejo",
      "add:nuevo 1",
      "add:nuevo 2",
      "ctx:cierre",
    ]);
  });

  it("collapses long unchanged context runs into collapsed hunks", () => {
    const beforeLines = Array.from({ length: 20 }, (_, i) => `linea ${i + 1}`);
    const afterLines = [...beforeLines];
    afterLines[1] = "linea 2 editada";
    afterLines[18] = "linea 19 editada";

    const diff = computeLineDiff(beforeLines.join("\n"), afterLines.join("\n"), 2);
    expect(diff.added).toBe(2);
    expect(diff.removed).toBe(2);
    const collapsed = diff.hunks.filter((h) => h.kind === "collapsed");
    expect(collapsed.length).toBeGreaterThanOrEqual(1);
    expect(collapsed[0].kind === "collapsed" && collapsed[0].count).toBeGreaterThan(5);
  });

  it("collapses fully unchanged long documents", () => {
    const doc = Array.from({ length: 20 }, (_, i) => `row ${i}`).join("\n");
    const diff = computeLineDiff(doc, doc, 2);
    expect(diff.hunks).toHaveLength(1);
    expect(diff.hunks[0].kind).toBe("collapsed");
  });

  it("normalizes CRLF and generates valid unified patch", () => {
    const before = "a\r\nb\r\nc";
    const after = "a\nB\nc\nd";
    const patch = formatUnifiedPatch("site-profiles/starter/posts/hola.md", before, after);
    expect(patch).toContain("--- a/site-profiles/starter/posts/hola.md");
    expect(patch).toContain("+++ b/site-profiles/starter/posts/hola.md");
    expect(patch).toContain("@@ -");
    expect(patch).toContain("-b");
    expect(patch).toContain("+B");
    expect(patch).toContain("+d");
  });
});
