import { describe, expect, it } from "vitest";
import { loadDeskData, readLocalDrafts } from "../../src/lib/admin/desk-data";
import { utf8ToBase64 } from "../../src/lib/github-direct-commit";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

describe("desk-data", () => {
  it("loads metrics and recent items in GitHub Direct mode", async () => {
    const postMd = [
      "---",
      'title: "Primera nota"',
      'pubDate: "2026-12-01T10:00:00Z"',
      "draft: false",
      "---",
      "Contenido de prueba.",
    ].join("\n");

    const draftMd = [
      "---",
      'title: "Borrador en curso"',
      'pubDate: "2026-12-02T09:00:00Z"',
      "draft: true",
      "---",
      "Ideas.",
    ].join("\n");

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/contents/site-profiles/starter/posts?")) {
        return new Response(
          JSON.stringify([
            { type: "file", name: "primera-nota.md", path: "site-profiles/starter/posts/primera-nota.md", sha: "1" },
            { type: "file", name: "borrador.md", path: "site-profiles/starter/posts/borrador.md", sha: "2" },
          ]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("primera-nota.md")) {
        return new Response(
          JSON.stringify({ content: utf8ToBase64(postMd), sha: "1" }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("borrador.md")) {
        return new Response(
          JSON.stringify({ content: utf8ToBase64(draftMd), sha: "2" }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("/contents/site-profiles/starter/pages?")) {
        return new Response(
          JSON.stringify([
            { type: "file", name: "about.json", path: "site-profiles/starter/pages/about.json", sha: "3" },
          ]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("Not found", { status: 404 });
    };

    const data = await loadDeskData("github", {
      base: "/",
      currentVersion: "0.5.2",
      githubSession: {
        repo: "demo/demo.github.io",
        branch: "main",
        profile: "starter",
        token: "ghp_test",
      },
      fetchImpl: mockFetch,
      storage: new MemoryStorage(),
    });

    expect(data.pulse.publications).toBe(1);
    expect(data.pulse.drafts).toBe(1);
    expect(data.pulse.pages).toBe(1);
    expect(data.pulse.lastPublishedAt).toBe("2026-12-01T10:00:00Z");
    expect(data.recent.length).toBe(3);
    expect(data.recent[0].title).toBe("Borrador en curso");
    expect(data.recent[0].status).toBe("draft");
  });

  it("loads metrics and recent items in Node mode", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/admin/api/publications")) {
        return new Response(
          JSON.stringify({
            publications: [
              {
                slug: "hola-nodo",
                title: "Hola Nodo",
                status: "published",
                pubDate: "2026-12-02T12:00:00Z",
                provenance: { mode: "revisada" },
              },
              {
                slug: "borrador-nodo",
                title: "Borrador Nodo",
                status: "draft",
                updatedAt: "2026-12-02T14:00:00Z",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.endsWith("/admin/api/pages")) {
        return new Response(
          JSON.stringify({
            pages: [{ slug: "home", title: "Inicio", status: "published" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("Not found", { status: 404 });
    };

    const data = await loadDeskData("node", {
      base: "/",
      fetchImpl: mockFetch,
      storage: new MemoryStorage(),
    });

    expect(data.pulse.publications).toBe(1);
    expect(data.pulse.drafts).toBe(1);
    expect(data.pulse.pages).toBe(1);
    expect(data.pulse.lastPublishedAt).toBe("2026-12-02T12:00:00Z");
    expect(data.recent.some((item) => item.provenance === "revisada")).toBe(true);
  });

  it("degrades metrics to null (never fake 0) on network/HTTP failures", async () => {
    const failingFetch: typeof fetch = async () => new Response("Server error", { status: 500 });

    const nodeData = await loadDeskData("node", {
      fetchImpl: failingFetch,
      storage: new MemoryStorage(),
    });
    expect(nodeData.pulse.publications).toBeNull();
    expect(nodeData.pulse.drafts).toBeNull();
    expect(nodeData.pulse.pages).toBeNull();
    expect(nodeData.pulse.lastPublishedAt).toBeNull();

    const ghData = await loadDeskData("github", {
      githubSession: {
        repo: "demo/demo.github.io",
        branch: "main",
        profile: "starter",
        token: "ghp_bad",
      },
      fetchImpl: failingFetch,
      storage: new MemoryStorage(),
    });
    expect(ghData.pulse.publications).toBeNull();
    expect(ghData.pulse.drafts).toBeNull();
    expect(ghData.pulse.pages).toBeNull();
  });

  it("detects unsynced local drafts in localStorage under portaless:draft:*", async () => {
    const storage = new MemoryStorage();
    storage.setItem(
      "portaless:draft:pub:nota-local",
      JSON.stringify({
        kind: "publication",
        slug: "nota-local",
        title: "Nota sin sincronizar",
        updatedAt: "2026-12-02T16:00:00Z",
      })
    );
    storage.setItem("other:key", "ignored");

    const drafts = readLocalDrafts(storage);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].localDraft).toBe(true);
    expect(drafts[0].title).toBe("Nota sin sincronizar");
    expect(drafts[0].href).toBe("/admin/publications?slug=nota-local");

    const data = await loadDeskData("node", {
      fetchImpl: async () => new Response("error", { status: 404 }),
      storage,
    });
    // Unsynced local drafts live in the Drafts view, not on the desk.
    expect(data.recent).toHaveLength(0);
    expect(data.localDraftCount).toBe(1);
  });
});
