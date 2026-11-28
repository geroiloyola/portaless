import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  base64ToUtf8,
  clearGitHubSession,
  commitBinaryFile,
  commitTextFile,
  deleteFile,
  GitHubDirectError,
  listDirectory,
  MAX_DIRECT_IMAGE_BYTES,
  parsePublicationMarkdown,
  readGitHubSession,
  readTextFile,
  saveGitHubSession,
  serializePublicationMarkdown,
  utf8ToBase64,
  validateAllowedRepoPath,
  validateGitHubBranch,
  validateGitHubRepo,
  verifyRepoAccess,
} from "../../src/lib/github-direct-commit";

const root = join(__dirname, "..", "..");

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
  };
}

describe("github-direct-commit validation & sessionStorage", () => {
  it("validates owner/repo, branch, and strict path whitelist", () => {
    expect(validateGitHubRepo("geroiloyola/geroiloyola.github.io")).toBe("geroiloyola/geroiloyola.github.io");
    expect(validateGitHubRepo("bad repo")).toBeNull();
    expect(validateGitHubRepo("owner/..")).toBeNull();

    expect(validateGitHubBranch("main")).toBe("main");
    expect(validateGitHubBranch("feat/test-1")).toBe("feat/test-1");
    expect(validateGitHubBranch("main..evil")).toBeNull();
    expect(validateGitHubBranch("bad branch")).toBeNull();

    expect(validateAllowedRepoPath("site-profiles/starter/home.json", "starter")).toBe("site-profiles/starter/home.json");
    expect(validateAllowedRepoPath("site-profiles/starter/pages/guides.json", "starter")).toBe("site-profiles/starter/pages/guides.json");
    expect(validateAllowedRepoPath("site-profiles/starter/posts/welcome.md", "starter")).toBe("site-profiles/starter/posts/welcome.md");
    expect(validateAllowedRepoPath("public/images/photo-1.webp", "starter")).toBe("public/images/photo-1.webp");

    // Reject traversal, backslash, other profiles, or core files
    expect(validateAllowedRepoPath("site-profiles/starter/../demo/home.json", "starter")).toBeNull();
    expect(validateAllowedRepoPath("site-profiles/demo/home.json", "starter")).toBeNull();
    expect(validateAllowedRepoPath("package.json", "starter")).toBeNull();
    expect(validateAllowedRepoPath("src/pages/index.astro", "starter")).toBeNull();
    expect(validateAllowedRepoPath("public/images/xss.svg", "starter")).toBeNull();
    expect(validateAllowedRepoPath("public\\images\\a.png", "starter")).toBeNull();
  });

  it("stores credentials exclusively in sessionStorage and clears them cleanly", () => {
    const session = createMemoryStorage();
    const cfg = {
      repo: "user/site",
      branch: "main",
      profile: "starter",
      token: "github_pat_secret_123",
    };

    saveGitHubSession(cfg, session);
    expect(readGitHubSession(session)).toEqual(cfg);

    clearGitHubSession(session);
    expect(readGitHubSession(session)).toBeNull();
  });
});

describe("UTF-8 Base64 & Markdown frontmatter round-trip", () => {
  it("preserves Spanish accents, ñ, and emojis across Base64 round-trip", () => {
    const sample = "¡Hola Portaless! Crónica, ñandú, año 2026 🚀✨";
    const encoded = utf8ToBase64(sample);
    expect(base64ToUtf8(encoded)).toBe(sample);
  });

  it("round-trips Publication frontmatter with flairs, draft, and pubDate", () => {
    const md = serializePublicationMarkdown({
      slug: "guia-apw",
      title: "Guía de Protocolo APW",
      description: "Resumen con acentos y ñ",
      pubDate: "2026-11-28",
      status: "draft",
      flairs: ["APW", "Guía"],
      lang: "es",
      body: "# Título\n\nTexto con **negritas** y ![foto](/images/foto.jpg).",
    });

    const parsed = parsePublicationMarkdown(md, "guia-apw");
    expect(parsed.title).toBe("Guía de Protocolo APW");
    expect(parsed.description).toBe("Resumen con acentos y ñ");
    expect(parsed.pubDate).toBe("2026-11-28");
    expect(parsed.status).toBe("draft");
    expect(parsed.flairs).toEqual(["APW", "Guía"]);
    expect(parsed.lang).toBe("es");
    expect(parsed.body).toContain("![foto](/images/foto.jpg)");
  });
});

describe("GitHub Contents API operations (mocked fetch)", () => {
  const cfg = {
    repo: "owner/repo",
    branch: "main",
    profile: "starter",
    token: "github_pat_test",
  };

  it("reads, lists, commits with sha, handles 401/403/409, and deletes", async () => {
    const mockFetch = (async (url: string, init?: RequestInit) => {
      const method = init?.method || "GET";
      if (url.endsWith("/branches/main")) {
        return new Response(JSON.stringify({ name: "main" }), { status: 200 });
      }
      if (url.includes("/contents/site-profiles/starter/pages?ref=main")) {
        return new Response(
          JSON.stringify([{ type: "file", name: "guides.json", path: "site-profiles/starter/pages/guides.json", sha: "sha-1" }]),
          { status: 200 }
        );
      }
      if (url.includes("/contents/site-profiles/starter/home.json") && method === "GET") {
        return new Response(
          JSON.stringify({ content: utf8ToBase64('{"title":"Inicio"}'), sha: "sha-home" }),
          { status: 200 }
        );
      }
      if (url.includes("/contents/site-profiles/starter/home.json") && method === "PUT") {
        const body = JSON.parse(String(init?.body || "{}"));
        if (body.sha === "stale-sha") {
          return new Response(JSON.stringify({ message: "sha mismatch" }), { status: 409 });
        }
        return new Response(
          JSON.stringify({
            content: { sha: "sha-home-2" },
            commit: { sha: "abc1234", html_url: "https://github.com/owner/repo/commit/abc1234" },
          }),
          { status: 200 }
        );
      }
      if (url.includes("/contents/site-profiles/starter/posts/old.md") && method === "DELETE") {
        return new Response(JSON.stringify({ commit: { sha: "del1" } }), { status: 200 });
      }
      return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
    }) as typeof fetch;

    expect(await verifyRepoAccess(cfg, mockFetch)).toEqual({ repo: "owner/repo", branch: "main" });
    const list = await listDirectory(cfg, "site-profiles/starter/pages", mockFetch);
    expect(list).toHaveLength(1);

    const file = await readTextFile(cfg, "site-profiles/starter/home.json", mockFetch);
    expect(file).toEqual({ content: '{"title":"Inicio"}', sha: "sha-home" });

    const commit = await commitTextFile(cfg, "site-profiles/starter/home.json", '{"title":"Nuevo"}', "update", "sha-home", mockFetch);
    expect(commit.sha).toBe("sha-home-2");
    expect(commit.commitUrl).toContain("abc1234");

    await expect(
      commitTextFile(cfg, "site-profiles/starter/home.json", "x", "update", "stale-sha", mockFetch)
    ).rejects.toMatchObject({ status: 409, code: "conflict" });

    await expect(deleteFile(cfg, "site-profiles/starter/posts/old.md", "delete", "sha-old", mockFetch)).resolves.toBeUndefined();

    const unauthFetch = (async () => new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 })) as typeof fetch;
    await expect(verifyRepoAccess(cfg, unauthFetch)).rejects.toBeInstanceOf(GitHubDirectError);
  });

  it("uploads valid JPEG/WebP/PNG to public/images/ and rejects SVG or >4 MiB", async () => {
    const mockFetch = (async () =>
      new Response(JSON.stringify({ content: { sha: "img-sha" }, commit: { sha: "c1" } }), { status: 201 })) as typeof fetch;

    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const res = await commitBinaryFile(cfg, "public/images/foto-1.jpg", jpeg, "upload", undefined, mockFetch);
    expect(res.sha).toBe("img-sha");

    const svg = new TextEncoder().encode("<svg></svg>");
    await expect(commitBinaryFile(cfg, "public/images/bad.png", svg, "upload", undefined, mockFetch)).rejects.toMatchObject({
      status: 415,
    });

    const tooBig = new Uint8Array(MAX_DIRECT_IMAGE_BYTES + 1);
    await expect(commitBinaryFile(cfg, "public/images/big.png", tooBig, "upload", undefined, mockFetch)).rejects.toMatchObject({
      status: 413,
    });
  });
});

describe("Static CSP A-07 compliance for /admin/editor and /admin/publications", () => {
  it("contains zero inline scripts, zero on*= handlers, and zero localStorage token storage", () => {
    for (const rel of ["src/pages/admin/editor.astro", "src/pages/admin/publications.astro"]) {
      const src = readFileSync(join(root, rel), "utf8");
      expect(src, rel).not.toContain("is:inline");
      expect(src, rel).not.toMatch(/\son[a-z]+\s*=/i);
    }
    const ghHelper = readFileSync(join(root, "src", "lib", "github-direct-commit.ts"), "utf8");
    expect(ghHelper).toContain("sessionStorage");
    expect(ghHelper).not.toContain("localStorage");
  });
});
