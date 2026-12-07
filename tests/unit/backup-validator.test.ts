import { describe, expect, it } from "vitest";
import {
  BACKUP_SCHEMA,
  buildBackupPayload,
  filterBackupEntries,
  parseAndValidateBackup,
  validateBackupPath,
} from "../../src/lib/admin/backup-validator";

describe("Portaless backup validator & path security guard", () => {
  it("accepts a valid backup with posts, pages, and appearance entries", () => {
    const payload = buildBackupPayload(
      [
        {
          path: "src/content/blog/hello-world.md",
          content: "---\ntitle: Hello\n---\nBody text",
          category: "posts",
        },
        {
          path: "src/content/pages/about.json",
          content: JSON.stringify({ title: "About", elements: [] }),
          category: "pages",
        },
        {
          path: "src/config/site-skin.json",
          content: JSON.stringify({ skin: "base", tokens: {} }),
          category: "appearance",
        },
        {
          path: "src/config/header.json",
          content: JSON.stringify({ links: [] }),
          category: "appearance",
        },
      ],
      { version: "1.2.0", site: "https://example.org" }
    );

    const result = parseAndValidateBackup(JSON.stringify(payload));
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.metadata.schema).toBe(BACKUP_SCHEMA);
    expect(result.summary).toEqual({ posts: 1, pages: 1, appearance: 2, total: 4 });
    expect(result.entries).toHaveLength(4);
  });

  it("rejects path traversal, absolute paths, backslashes, and null bytes", () => {
    expect(validateBackupPath("../src/pages/index.astro")).toBe("path_traversal_rejected");
    expect(validateBackupPath("src/content/../../package.json")).toBe("path_traversal_rejected");
    expect(validateBackupPath("/etc/passwd")).toBe("path_absolute_rejected");
    expect(validateBackupPath("C:\\src\\content\\post.md")).toBe("path_absolute_rejected");
    expect(validateBackupPath("src\\content\\post.md")).toBe("path_backslash_rejected");
    expect(validateBackupPath("src/content/post.md\0.txt")).toBe("path_control_chars");
  });

  it("rejects any file inside corePaths", () => {
    const corePaths = [
      "src/lib/admin/i18n.ts",
      "src/pages/admin/backups.astro",
      "src/components/AdminShell.astro",
      "core-manifest.json",
      "package.json",
      "functions/admin/api/backups/restore.js",
      "public/sw.js",
    ];

    for (const p of corePaths) {
      const reason = validateBackupPath(p);
      expect(reason, `Expected ${p} to be rejected`).toBe("path_core_protected");
    }

    const res = parseAndValidateBackup({
      schema: BACKUP_SCHEMA,
      entries: [
        { path: "src/lib/admin/i18n.ts", content: "hack", category: "appearance" },
        { path: "core-manifest.json", content: "{}", category: "appearance" },
      ],
    });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes("path_core_protected"))).toBe(true);
  });

  it("rejects malformed JSON, missing entries, and unsupported schemas", () => {
    expect(parseAndValidateBackup("{not-json").valid).toBe(false);
    expect(parseAndValidateBackup("").valid).toBe(false);
    expect(parseAndValidateBackup({ schema: "unknown/v9", entries: [] }).valid).toBe(false);
    expect(parseAndValidateBackup({ schema: BACKUP_SCHEMA, entries: [] }).valid).toBe(false);
  });

  it("filters validated entries by selected categories", () => {
    const result = parseAndValidateBackup({
      schema: BACKUP_SCHEMA,
      entries: [
        { path: "src/content/blog/a.md", content: "# A", category: "posts" },
        { path: "src/content/pages/home.json", content: "{}", category: "pages" },
        { path: "src/config/site-skin.json", content: "{}", category: "appearance" },
      ],
    });
    expect(result.valid).toBe(true);

    const onlyPostsAndAppearance = filterBackupEntries(result.entries, ["posts", "appearance"]);
    expect(onlyPostsAndAppearance).toHaveLength(2);
    expect(onlyPostsAndAppearance.map((e) => e.category)).toEqual(["posts", "appearance"]);
  });
});
