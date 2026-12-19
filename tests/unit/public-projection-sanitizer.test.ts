import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exportPublicProjection } from "../../scripts/export-public-projection.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CLI_SCRIPT = resolve(ROOT, "scripts/export-public-projection.mjs");
const FIXED_NOW = "2026-12-19T12:00:00Z";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFixtureFile(root: string, relPath: string, content: string | Buffer): void {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createBasePrivateFixture(src: string): void {
  // Published posts
  writeFixtureFile(
    src,
    "src/content/posts/hello-world.md",
    [
      "---",
      "title: Hello Public World",
      "description: First published post",
      "pubDate: 2026-12-01",
      "publishAt: 2026-12-10T00:00:00Z",
      "draft: false",
      "private: false",
      "tags: [portaless, privacy]",
      "internalNotes: DO_NOT_LEAK_INTERNAL_NOTE",
      "author_id: usr_42",
      "authorId: usr_42_camel",
      "updatedBy: admin@priv.local",
      "reviewerEmail: reviewer@priv.local",
      "userId: 999",
      "customSecretField: top-secret-value",
      "---",
      "",
      "Welcome! Here is an image: ![Used](/uploads/used.png)",
      "",
    ].join("\n")
  );

  writeFixtureFile(
    src,
    "src/content/docs/guide.mdx",
    [
      "---",
      "title: Public Guide",
      "description: MDX guide",
      "---",
      "",
      '<img src="/images/diagram.svg" alt="diagram" />',
      "",
    ].join("\n")
  );

  // Excluded posts: draft boolean, draft string, private boolean, future scheduled
  writeFixtureFile(
    src,
    "src/content/posts/draft-bool.md",
    [
      "---",
      "title: Draft Bool",
      "pubDate: 2026-12-01",
      "draft: true",
      "---",
      "![DraftOnly](/uploads/draft-only.png)",
    ].join("\n")
  );

  writeFixtureFile(
    src,
    "src/content/posts/draft-string.md",
    [
      "---",
      "title: Draft String",
      "pubDate: 2026-12-01",
      'draft: "true"',
      "---",
      "Secret draft body",
    ].join("\n")
  );

  writeFixtureFile(
    src,
    "src/content/posts/private-post.md",
    [
      "---",
      "title: Private Post",
      "pubDate: 2026-12-01",
      "private: true",
      "---",
      "Private content",
    ].join("\n")
  );

  writeFixtureFile(
    src,
    "src/content/posts/scheduled-future.md",
    [
      "---",
      "title: Future Post",
      "pubDate: 2026-12-25",
      "publishAt: 2026-12-25T00:00:00Z",
      "---",
      "Scheduled for Christmas",
    ].join("\n")
  );

  // Allowlisted config & static files
  writeFixtureFile(
    src,
    "src/config/header.json",
    JSON.stringify({ siteTitle: "My Site", logoUrl: "/images/logo.svg" }, null, 2)
  );
  writeFixtureFile(src, "src/config/site-skin.json", JSON.stringify({ skin: "editorial" }));
  writeFixtureFile(src, "src/config/redirects.json", JSON.stringify({ "/old": "/new" }));
  writeFixtureFile(src, "src/styles/custom.css", "body { color: #111; }\n");
  writeFixtureFile(src, "CNAME", "example.org\n");

  // Media: referenced vs orphan/draft-only
  writeFixtureFile(src, "public/uploads/used.png", Buffer.from("PNG_USED"));
  writeFixtureFile(src, "public/images/diagram.svg", "<svg/>");
  writeFixtureFile(src, "public/images/logo.svg", "<svg>logo</svg>");
  writeFixtureFile(src, "public/uploads/draft-only.png", Buffer.from("PNG_DRAFT_ONLY"));
  writeFixtureFile(src, "public/images/orphan.png", Buffer.from("PNG_ORPHAN"));

  // Non-allowlisted / sensitive files in private repo
  writeFixtureFile(src, ".env", "SESSION_SECRET=supersecret\n");
  writeFixtureFile(src, ".env.production", "API_KEY=prodsecret\n");
  writeFixtureFile(src, "data/app.sqlite", "SQLITE_DATA");
  writeFixtureFile(src, "backups/portaless-backup-2026.json", '{"users":[]}');
  writeFixtureFile(src, "wrangler.toml", 'name = "priv"\n');
  writeFixtureFile(src, "src/config/private-secrets.json", '{"token":"x"}');
  writeFixtureFile(src, "keys/signing.pem", "PEM");
}

describe("public-projection-sanitizer gate", () => {
  it("projects only allowlisted published content, config, static files, and referenced media", async () => {
    const src = makeTempDir("portaless-priv-");
    const out = makeTempDir("portaless-pub-");
    createBasePrivateFixture(src);

    const report = await exportPublicProjection({
      sourceDir: src,
      outDir: out,
      now: FIXED_NOW,
    });

    expect(report.ok).toBe(true);
    expect(report.summary.excludedDrafts).toBe(2);
    expect(report.summary.excludedPrivate).toBe(1);
    expect(report.summary.excludedScheduled).toBe(1);
    expect(report.summary.referencedMediaCopied).toBe(3);
    expect(report.summary.skippedUnreferencedMedia).toEqual([
      "public/images/orphan.png",
      "public/uploads/draft-only.png",
    ]);
    expect(report.summary.strippedFrontmatterKeys).toBe(9);

    // Included files exist in outDir
    expect(existsSync(join(out, "src/content/posts/hello-world.md"))).toBe(true);
    expect(existsSync(join(out, "src/content/docs/guide.mdx"))).toBe(true);
    expect(existsSync(join(out, "src/config/header.json"))).toBe(true);
    expect(existsSync(join(out, "src/config/site-skin.json"))).toBe(true);
    expect(existsSync(join(out, "src/config/redirects.json"))).toBe(true);
    expect(existsSync(join(out, "src/styles/custom.css"))).toBe(true);
    expect(existsSync(join(out, "CNAME"))).toBe(true);
    expect(existsSync(join(out, "public/uploads/used.png"))).toBe(true);
    expect(existsSync(join(out, "public/images/diagram.svg"))).toBe(true);
    expect(existsSync(join(out, "public/images/logo.svg"))).toBe(true);

    // Excluded & unreferenced & non-allowlisted files do NOT exist in outDir
    const forbiddenOutputs = [
      "src/content/posts/draft-bool.md",
      "src/content/posts/draft-string.md",
      "src/content/posts/private-post.md",
      "src/content/posts/scheduled-future.md",
      "public/uploads/draft-only.png",
      "public/images/orphan.png",
      ".env",
      ".env.production",
      "data/app.sqlite",
      "backups/portaless-backup-2026.json",
      "wrangler.toml",
      "src/config/private-secrets.json",
      "keys/signing.pem",
    ];
    for (const rel of forbiddenOutputs) {
      expect(existsSync(join(out, rel)), `Forbidden file leaked: ${rel}`).toBe(false);
    }

    // Sanitized frontmatter stripped all private/non-allowlisted keys and their values
    const projectedPost = readFileSync(join(out, "src/content/posts/hello-world.md"), "utf8");
    expect(projectedPost).toContain("title:");
    for (const leakedToken of [
      "internalNotes",
      "DO_NOT_LEAK_INTERNAL_NOTE",
      "author_id",
      "authorId",
      "updatedBy",
      "reviewerEmail",
      "userId",
      "customSecretField",
      "top-secret-value",
      "draft:",
      "private:",
    ]) {
      expect(projectedPost).not.toContain(leakedToken);
    }
  });

  it("fails closed on malformed YAML frontmatter or invalid publishAt", async () => {
    const srcBadYaml = makeTempDir("portaless-bad-yaml-");
    writeFixtureFile(srcBadYaml, "src/content/posts/broken.md", "---\ntitle: [unclosed\n---\nBody");
    await expect(
      exportPublicProjection({ sourceDir: srcBadYaml, dryRun: true, now: FIXED_NOW })
    ).rejects.toThrow(/Malformed frontmatter YAML/i);

    const srcBadDate = makeTempDir("portaless-bad-date-");
    writeFixtureFile(
      srcBadDate,
      "src/content/posts/bad-date.md",
      "---\ntitle: Bad Date\npubDate: 2026-12-01\npublishAt: not-a-date\n---\nBody"
    );
    await expect(
      exportPublicProjection({ sourceDir: srcBadDate, dryRun: true, now: FIXED_NOW })
    ).rejects.toThrow(/Malformed publishAt/i);
  });

  it("fails closed on symlinks in content/media and path traversal in media references or --clean", async () => {
    // 1. Symlink inside src/content/
    const srcSymContent = makeTempDir("portaless-sym-content-");
    const secretExternal = join(makeTempDir("portaless-ext-"), "secret.md");
    writeFileSync(secretExternal, "---\ntitle: Ext\n---\nSecret");
    mkdirSync(join(srcSymContent, "src/content/posts"), { recursive: true });
    symlinkSync(secretExternal, join(srcSymContent, "src/content/posts/link.md"));

    await expect(
      exportPublicProjection({ sourceDir: srcSymContent, dryRun: true, now: FIXED_NOW })
    ).rejects.toThrow(/Symlink rejected/i);

    // 2. Symlink inside public/uploads/
    const srcSymMedia = makeTempDir("portaless-sym-media-");
    mkdirSync(join(srcSymMedia, "public/uploads"), { recursive: true });
    symlinkSync(secretExternal, join(srcSymMedia, "public/uploads/evil.png"));

    await expect(
      exportPublicProjection({ sourceDir: srcSymMedia, dryRun: true, now: FIXED_NOW })
    ).rejects.toThrow(/Symlink rejected/i);

    // 3. Path traversal in media reference (/uploads/../../.env)
    const srcTrav = makeTempDir("portaless-trav-");
    writeFixtureFile(
      srcTrav,
      "src/content/posts/trav.md",
      "---\ntitle: Traversal\npubDate: 2026-12-01\n---\n![x](/uploads/../../.env)"
    );
    await expect(
      exportPublicProjection({ sourceDir: srcTrav, dryRun: true, now: FIXED_NOW })
    ).rejects.toThrow(/Unsafe media reference/i);

    // 4. --clean on symlink outDir or outDir === sourceDir
    const outParent = makeTempDir("portaless-clean-");
    const realTarget = join(outParent, "real-dir");
    const symOut = join(outParent, "sym-out");
    mkdirSync(realTarget);
    symlinkSync(realTarget, symOut);

    await expect(
      exportPublicProjection({ sourceDir: srcTrav, outDir: symOut, clean: true, now: FIXED_NOW })
    ).rejects.toThrow(/Symlink rejected/i);

    await expect(
      exportPublicProjection({ sourceDir: srcTrav, outDir: srcTrav, clean: true, now: FIXED_NOW })
    ).rejects.toThrow(/sourceDir/i);
  });

  it("aborts fail-closed when secret scanner detects secrets without writing outDir or printing raw secret", async () => {
    const vectors = [
      { label: "stripe", secret: ["pk_live_", "51SuperSecretToken999999"].join("") },
      { label: "pem", secret: ["-----BEGIN ", "PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0"].join("") },
      { label: "gh_pat", secret: ["github_pat_", "11ABCDEF0123456789_SECRET"].join("") },
      { label: "ml_dsa_key", secret: `"${["mlDsa65", "SecretKey"].join("")}": "abc123"` },
      { label: "release_key", secret: `${["PORTALESS_RELEASE_", "SIGNING_KEY"].join("")}=xyz` },
    ];

    for (const vec of vectors) {
      const src = makeTempDir(`portaless-sec-${vec.label}-`);
      const out = join(makeTempDir(`portaless-sec-out-${vec.label}-`), "projected");
      writeFixtureFile(
        src,
        "src/content/posts/leak.md",
        `---\ntitle: Leak Test\npubDate: 2026-12-01\n---\n\n${vec.secret}\n`
      );

      let caught: Error | null = null;
      try {
        await exportPublicProjection({ sourceDir: src, outDir: out, now: FIXED_NOW });
      } catch (err) {
        caught = err as Error;
      }

      expect(caught, `Expected leak scanner to reject ${vec.label}`).not.toBeNull();
      expect(caught!.message).toMatch(/Leak scanner blocked/i);
      expect(caught!.message).not.toContain("51SuperSecretToken999999");
      expect(caught!.message).not.toContain("MIIEvQIBADANBgkqhkiG9w0");
      expect(caught!.message).not.toContain("11ABCDEF0123456789_SECRET");
      expect(existsSync(out)).toBe(false);
    }
  });

  it("supports --dry-run without creating outDir and produces deterministic hashes across runs", async () => {
    const src = makeTempDir("portaless-det-src-");
    const nonExistentOut = join(makeTempDir("portaless-det-out-"), "never-created");
    createBasePrivateFixture(src);

    const run1 = await exportPublicProjection({
      sourceDir: src,
      outDir: nonExistentOut,
      dryRun: true,
      now: FIXED_NOW,
    });
    expect(existsSync(nonExistentOut)).toBe(false);

    const run2 = await exportPublicProjection({
      sourceDir: src,
      outDir: nonExistentOut,
      dryRun: true,
      now: FIXED_NOW,
    });
    expect(run1.files).toEqual(run2.files);
    expect(run1.summary).toEqual(run2.summary);

    // Also test CLI invocation with --json
    const cliOut = execFileSync(
      process.execPath,
      [CLI_SCRIPT, "--source", src, "--dry-run", "--json", "--now", FIXED_NOW],
      { encoding: "utf8" }
    );
    const parsed = JSON.parse(cliOut);
    expect(parsed.ok).toBe(true);
    expect(parsed.files).toEqual(run1.files);
  });

  it("F-1/F-3: rejects outDir inside sourceDir (existing, non-existent, or via symlink alias) with or without --clean", async () => {
    const src = makeTempDir("portaless-f1-src-");
    createBasePrivateFixture(src);
    mkdirSync(join(src, ".git"), { recursive: true });
    writeFileSync(join(src, ".git/HEAD"), "ref: refs/heads/main\n");
    const sentinelBefore = readFileSync(join(src, "src/config/header.json"), "utf8");
    const gitHeadBefore = readFileSync(join(src, ".git/HEAD"), "utf8");

    const insideTargets = [
      join(src, "public"),
      join(src, ".git"),
      join(src, "dist-public"),
    ];

    for (const target of insideTargets) {
      for (const cleanFlag of [true, false]) {
        await expect(
          exportPublicProjection({
            sourceDir: src,
            outDir: target,
            clean: cleanFlag,
            now: FIXED_NOW,
          })
        ).rejects.toThrow(/inside sourceDir/i);
      }
    }

    // Symlink alias: external linkToSource -> src, then outDir = linkToSource/sub
    const aliasParent = makeTempDir("portaless-f1-alias-");
    const linkToSource = join(aliasParent, "linkToSource");
    symlinkSync(src, linkToSource);
    await expect(
      exportPublicProjection({
        sourceDir: src,
        outDir: join(linkToSource, "sub"),
        clean: true,
        now: FIXED_NOW,
      })
    ).rejects.toThrow(/inside sourceDir/i);

    // Verify sourceDir remains 100% untouched
    expect(existsSync(join(src, "dist-public"))).toBe(false);
    expect(readFileSync(join(src, "src/config/header.json"), "utf8")).toBe(sentinelBefore);
    expect(readFileSync(join(src, ".git/HEAD"), "utf8")).toBe(gitHeadBefore);
  });

  it("F-2: recursively strips non-allowlisted sub-keys inside provenance, apwc, certification, repostOf, and translations", async () => {
    const src = makeTempDir("portaless-f2-src-");
    const out = makeTempDir("portaless-f2-out-");
    writeFixtureFile(
      src,
      "src/content/posts/nested.md",
      [
        "---",
        "title: Nested Sanitization",
        "pubDate: 2026-12-01",
        "provenance:",
        "  type: manual",
        "  publisher: did:key:z6MkPublic",
        "  reviewerEmail: secret@corp.internal",
        "  internalNotes: DO_NOT_LEAK",
        "  author_id: usr_42",
        "apwc:",
        "  code: abcdefghijklmnopqrstu",
        "  subjectDid: did:apw:pub.example",
        "  version: 1",
        "  contentHash: deadbeef",
        "  internalSecret: HIDDEN",
        "translations:",
        "  es: hola-mundo",
        '  "bad key with spaces": should-be-stripped',
        "---",
        "",
        "Clean body.",
        "",
      ].join("\n")
    );

    const report = await exportPublicProjection({
      sourceDir: src,
      outDir: out,
      now: FIXED_NOW,
    });

    expect(report.ok).toBe(true);
    expect(report.summary.strippedFrontmatterKeys).toBe(5);

    const projected = readFileSync(join(out, "src/content/posts/nested.md"), "utf8");
    expect(projected).toContain("type:");
    expect(projected).toContain("did:key:z6MkPublic");
    expect(projected).toContain("code:");
    expect(projected).toContain("hola-mundo");

    for (const leaked of [
      "reviewerEmail",
      "secret@corp.internal",
      "internalNotes",
      "DO_NOT_LEAK",
      "author_id",
      "usr_42",
      "internalSecret",
      "HIDDEN",
      "bad key with spaces",
      "should-be-stripped",
    ]) {
      expect(projected).not.toContain(leaked);
    }
  });

  it("F-5: leak scanner blocks sk_live_, gho_, and AWS AKIA keys without writing outDir", async () => {
    const vectors = [
      { label: "sk_live", secret: ["sk_", "live_", "1234567890abcdef"].join("") },
      { label: "gho", secret: ["gho_", "1234567890abcdef1234"].join("") },
      { label: "aws_akia", secret: ["AKIA", "IOSFODNN7EXAMPLE"].join("") },
    ];

    for (const vec of vectors) {
      const src = makeTempDir(`portaless-f5-${vec.label}-`);
      const out = join(makeTempDir(`portaless-f5-out-${vec.label}-`), "projected");
      writeFixtureFile(
        src,
        "src/content/posts/f5.md",
        `---\ntitle: F5 Test\npubDate: 2026-12-01\n---\n\n${vec.secret}\n`
      );

      await expect(
        exportPublicProjection({ sourceDir: src, outDir: out, now: FIXED_NOW })
      ).rejects.toThrow(/Leak scanner blocked/i);
      expect(existsSync(out)).toBe(false);
    }
  });
});

