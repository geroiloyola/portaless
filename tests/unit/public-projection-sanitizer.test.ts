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
import { parseYaml } from "@astrojs/internal-helpers/yaml";
import { exportPublicProjection } from "../../scripts/export-public-projection.mjs";
import { serializeFrontmatter } from "../../scripts/lib/public-projection-core.mjs";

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

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_BYTES = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x24, 0x00, 0x00, 0x00]), Buffer.from("WEBP")]);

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
      '<img src="/images/diagram.webp" alt="diagram" />',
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
    JSON.stringify({ siteTitle: "My Site", logoUrl: "/images/logo.jpg" }, null, 2)
  );
  writeFixtureFile(src, "src/config/site-skin.json", JSON.stringify({ skin: "editorial" }));
  writeFixtureFile(src, "src/config/redirects.json", JSON.stringify({ "/old": "/new" }));
  writeFixtureFile(src, "src/styles/custom.css", "body { color: #111; }\n");
  writeFixtureFile(src, "CNAME", "example.org\n");

  // Media: referenced inert binaries vs orphan/draft-only
  writeFixtureFile(src, "public/uploads/used.png", PNG_BYTES);
  writeFixtureFile(src, "public/images/diagram.webp", WEBP_BYTES);
  writeFixtureFile(src, "public/images/logo.jpg", JPEG_BYTES);
  writeFixtureFile(src, "public/uploads/draft-only.png", PNG_BYTES);
  writeFixtureFile(src, "public/images/orphan.png", PNG_BYTES);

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
    expect(existsSync(join(out, "public/images/diagram.webp"))).toBe(true);
    expect(existsSync(join(out, "public/images/logo.jpg"))).toBe(true);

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

  it("M-13: projects & sanitizes site-profiles/<profile>/{home.json,pages/*.json,posts/*.md} with fail-closed draft/private/publishAt filtering", async () => {
    const src = makeTempDir("portaless-m13-profiles-src-");
    const out = makeTempDir("portaless-m13-profiles-out-");

    // Valid published home.json with private fields to strip and inert media ref
    writeFixtureFile(
      src,
      "site-profiles/starter/home.json",
      JSON.stringify(
        {
          version: "0.1",
          slug: "home",
          title: "Starter Home",
          draft: false,
          private: false,
          internalNotes: "DO_NOT_LEAK_HOME_NOTE",
          authorId: "usr_internal",
          root: [
            {
              id: "hero-1",
              type: "Hero",
              props: { title: "Hi", image: "/images/hero.png", reviewerEmail: "rev@internal" },
            },
          ],
        },
        null,
        2
      )
    );

    // Valid published page + excluded draft/private/scheduled pages
    writeFixtureFile(
      src,
      "site-profiles/starter/pages/about.json",
      JSON.stringify({
        version: "0.1",
        slug: "about",
        title: "About Us",
        updatedBy: "editor@priv.local",
        root: [{ id: "p-1", type: "Paragraph", props: { text: "Public page" } }],
      })
    );
    writeFixtureFile(
      src,
      "site-profiles/starter/pages/draft-page.json",
      JSON.stringify({ version: "0.1", slug: "draft-page", title: "Draft Page", draft: true, root: [] })
    );
    writeFixtureFile(
      src,
      "site-profiles/starter/pages/private-page.json",
      JSON.stringify({ version: "0.1", slug: "private-page", title: "Private Page", private: true, root: [] })
    );
    writeFixtureFile(
      src,
      "site-profiles/starter/pages/future-page.json",
      JSON.stringify({
        version: "0.1",
        slug: "future-page",
        title: "Future Page",
        publishAt: "2026-12-25T00:00:00Z",
        root: [],
      })
    );

    // Published and draft posts in site-profiles/starter/posts/
    writeFixtureFile(
      src,
      "site-profiles/starter/posts/hello-profile.md",
      [
        "---",
        "title: Hello From Profile",
        "pubDate: 2026-12-01",
        "internalNotes: SECRET_PROFILE_NOTE",
        "---",
        "",
        "See ![Doc](/uploads/manual.pdf)",
        "",
      ].join("\n")
    );
    writeFixtureFile(
      src,
      "site-profiles/starter/posts/draft-profile.md",
      "---\ntitle: Profile Draft\npubDate: 2026-12-01\ndraft: true\n---\nNever leak\n"
    );

    // Referenced inert media
    writeFixtureFile(src, "public/images/hero.png", PNG_BYTES);
    writeFixtureFile(src, "public/uploads/manual.pdf", Buffer.from("%PDF-1.7\n%EOF\n"));

    const report = await exportPublicProjection({
      sourceDir: src,
      outDir: out,
      now: FIXED_NOW,
    });

    expect(report.ok).toBe(true);
    expect(report.summary.excludedDrafts).toBe(2);
    expect(report.summary.excludedPrivate).toBe(1);
    expect(report.summary.excludedScheduled).toBe(1);
    expect(report.summary.referencedMediaCopied).toBe(2);

    expect(existsSync(join(out, "site-profiles/starter/home.json"))).toBe(true);
    expect(existsSync(join(out, "site-profiles/starter/pages/about.json"))).toBe(true);
    expect(existsSync(join(out, "site-profiles/starter/posts/hello-profile.md"))).toBe(true);
    expect(existsSync(join(out, "public/images/hero.png"))).toBe(true);
    expect(existsSync(join(out, "public/uploads/manual.pdf"))).toBe(true);

    // Excluded items must never exist in output
    expect(existsSync(join(out, "site-profiles/starter/pages/draft-page.json"))).toBe(false);
    expect(existsSync(join(out, "site-profiles/starter/pages/private-page.json"))).toBe(false);
    expect(existsSync(join(out, "site-profiles/starter/pages/future-page.json"))).toBe(false);
    expect(existsSync(join(out, "site-profiles/starter/posts/draft-profile.md"))).toBe(false);

    const projectedHome = readFileSync(join(out, "site-profiles/starter/home.json"), "utf8");
    expect(projectedHome).not.toContain("DO_NOT_LEAK_HOME_NOTE");
    expect(projectedHome).not.toContain("usr_internal");
    expect(projectedHome).not.toContain("rev@internal");
    expect(projectedHome).not.toContain('"draft"');
    expect(projectedHome).not.toContain('"private"');

    const projectedPost = readFileSync(join(out, "site-profiles/starter/posts/hello-profile.md"), "utf8");
    expect(projectedPost).not.toContain("SECRET_PROFILE_NOTE");
  });

  it("M-13: rejects non-inert media (.svg, .html, .js, .mjs, .xml) and spoofed magic bytes fail-closed", async () => {
    const forbiddenAssets: Array<{ rel: string; content: string | Buffer; pattern: RegExp }> = [
      {
        rel: "public/images/xss.svg",
        content: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        pattern: /Non-inert media extension rejected/i,
      },
      {
        rel: "public/uploads/phish.html",
        content: "<!doctype html><script>alert(1)</script>",
        pattern: /Non-inert media extension rejected/i,
      },
      {
        rel: "public/uploads/payload.js",
        content: "console.log('pwn');",
        pattern: /Non-inert media extension rejected/i,
      },
      {
        rel: "public/uploads/module.mjs",
        content: "export default 1;",
        pattern: /Non-inert media extension rejected/i,
      },
      {
        rel: "public/images/feed.xml",
        content: "<?xml version='1.0'?><root/>",
        pattern: /Non-inert media extension rejected/i,
      },
      {
        rel: "public/uploads/spoofed.png",
        content: "<svg onload=alert(1)>not-a-png</svg>",
        pattern: /Media magic bytes mismatch rejected/i,
      },
      {
        rel: "public/images/spoofed.jpg",
        content: "<html>fake-jpeg</html>",
        pattern: /Media magic bytes mismatch rejected/i,
      },
    ];

    for (const asset of forbiddenAssets) {
      const src = makeTempDir("portaless-m13-media-src-");
      const out = join(makeTempDir("portaless-m13-media-out-"), "projected");
      const refPath = asset.rel.replace(/^public/, "");
      writeFixtureFile(
        src,
        "site-profiles/starter/posts/media-test.md",
        `---\ntitle: Media Test\npubDate: 2026-12-01\n---\n\n![Asset](${refPath})\n`
      );
      writeFixtureFile(src, asset.rel, asset.content);

      await expect(
        exportPublicProjection({ sourceDir: src, outDir: out, now: FIXED_NOW }),
        `Expected fail-closed rejection for ${asset.rel}`
      ).rejects.toThrow(asset.pattern);
      expect(existsSync(out)).toBe(false);
    }
  });
});


describe("YAML date serialization (v2.3.3 hotfix)", () => {
  // Astro's content layer parses frontmatter with @astrojs/internal-helpers/yaml
  // (yaml pkg, schema "core" + customTags ["timestamp"]). Unquoted YAML
  // timestamps become Date objects; quoted ones stay strings and fail the
  // content schema (pubDate: z.date() -> "Expected type date, received string").
  const extractFrontmatterYaml = (markdown: string): string => {
    const m = markdown.match(/^---\n([\s\S]*?)\n---/);
    expect(m, "projected markdown must keep frontmatter delimiters").not.toBeNull();
    return m![1];
  };

  it("projects pubDate/publishAt unquoted and Astro's parser returns Date objects", async () => {
    const src = makeTempDir("portaless-v233-dates-src-");
    const out = join(makeTempDir("portaless-v233-dates-out-"), "projected");
    writeFixtureFile(
      src,
      "site-profiles/starter/posts/yaml-date-post.md",
      [
        "---",
        'title: "Post: con dos puntos"',
        "pubDate: 2026-11-26",
        "publishAt: 2026-11-26T15:30:00Z",
        "---",
        "",
        "Body del post.",
        "",
      ].join("\n")
    );
    writeFixtureFile(
      src,
      "src/content/blog/yaml-date-blog.md",
      ["---", "title: Blog Date", "pubDate: 2026-11-26", "---", "", "Body del blog.", ""].join("\n")
    );

    const report = await exportPublicProjection({ sourceDir: src, outDir: out, now: FIXED_NOW });
    expect(report.ok).toBe(true);

    for (const rel of [
      "site-profiles/starter/posts/yaml-date-post.md",
      "src/content/blog/yaml-date-blog.md",
    ]) {
      const projected = readFileSync(join(out, rel), "utf8");
      // Regression: v2.3.2 emitted pubDate: "2026-11-26" (quoted string).
      expect(projected).toContain("pubDate: 2026-11-26");
      expect(projected).not.toContain('pubDate: "2026-11-26"');
      // Re-parse with the same YAML parser Astro uses for content frontmatter.
      const fm = parseYaml(extractFrontmatterYaml(projected));
      expect(fm.pubDate).toBeInstanceOf(Date);
      expect(Number.isNaN(fm.pubDate.getTime())).toBe(false);
      expect(fm.pubDate.toISOString()).toBe("2026-11-26T00:00:00.000Z");
    }

    const projectedPost = readFileSync(join(out, "site-profiles/starter/posts/yaml-date-post.md"), "utf8");
    // Full ISO timestamp also unquoted and parsed as Date.
    expect(projectedPost).toContain("publishAt: 2026-11-26T15:30:00Z");
    expect(projectedPost).not.toContain('"2026-11-26T15:30:00Z"');
    const fmPost = parseYaml(extractFrontmatterYaml(projectedPost));
    expect(fmPost.publishAt).toBeInstanceOf(Date);
    expect(fmPost.publishAt.toISOString()).toBe("2026-11-26T15:30:00.000Z");
    // Arbitrary strings keep JSON quoting (YAML-injection protection intact).
    expect(projectedPost).toContain('title: "Post: con dos puntos"');
  });

  it("serializeFrontmatter emits date fields unquoted (strings and Date objects) and quotes the rest", () => {
    const out = serializeFrontmatter({
      title: "A: B",
      pubDate: "2026-11-26",
      updatedDate: "2026-12-01",
      publishAt: "2026-11-26T15:30:00Z",
    });
    expect(out).toContain("pubDate: 2026-11-26\n");
    expect(out).toContain("updatedDate: 2026-12-01\n");
    expect(out).toContain("publishAt: 2026-11-26T15:30:00Z\n");
    expect(out).toContain('title: "A: B"');

    // Date objects: exact UTC midnight -> YYYY-MM-DD; otherwise full ISO-8601 UTC.
    const fromDates = serializeFrontmatter({
      pubDate: new Date(Date.UTC(2026, 10, 26)),
      updatedDate: new Date("2026-12-01T15:30:00Z"),
    });
    expect(fromDates).toContain("pubDate: 2026-11-26\n");
    expect(fromDates).toContain("updatedDate: 2026-12-01T15:30:00.000Z\n");

    // Non-date values in date fields fall back to quoted strings (fail-safe).
    expect(serializeFrontmatter({ pubDate: "not-a-date" })).toContain('pubDate: "not-a-date"');
    expect(serializeFrontmatter({ pubDate: "2026-02-30" })).toContain('pubDate: "2026-02-30"');

    // Round-trip through Astro's parser: every date field comes back as Date.
    const fm = parseYaml(extractFrontmatterYaml(out));
    expect(fm.pubDate).toBeInstanceOf(Date);
    expect(fm.updatedDate).toBeInstanceOf(Date);
    expect(fm.publishAt).toBeInstanceOf(Date);
    expect(Number.isNaN(fm.pubDate.getTime())).toBe(false);
  });
});
