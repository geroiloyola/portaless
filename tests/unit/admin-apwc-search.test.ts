import { describe, expect, it } from "vitest";
import { generateApwc } from "../../src/lib/apwc";
import {
  buildApwcSearchIndex,
  buildApwcSearchIndexAsync,
  decodeApwcStructural,
  extractAvailableChannels,
  filterApwcSearch,
  normalizeSearchText,
  type ApwcSearchInput,
} from "../../src/lib/admin/apwc-search";

const NOW = Date.parse("2026-12-04T12:00:00Z");

describe("admin apwc-search", () => {
  it("normalizes accents/case and decodes APWC structural segments safely", async () => {
    expect(normalizeSearchText("  Publicación APW · Guía  ")).toBe("publicacion apw · guia");
    expect(decodeApwcStructural(null)).toEqual({ version: null, host: null, scope: null, channel: null });
    expect(decodeApwcStructural("INVALID")).toEqual({ version: null, host: null, scope: null, channel: null });

    const code = await generateApwc({
      host: "github_pages",
      entity: "publication",
      scope: "ES",
      channel: "github_direct",
      version: 2,
      customTimestamp: 1735689700,
    });
    expect(decodeApwcStructural(code)).toEqual({
      version: 2,
      host: "github_pages",
      scope: "ES",
      channel: "github_direct",
    });
  });

  it("indexes publications & pages and filters by title, gemini, github pages, DID, APWC code and chips", async () => {
    const awGh = await generateApwc({
      host: "github_pages",
      entity: "publication",
      scope: "ES",
      channel: "github_direct",
      version: 2,
      customTimestamp: 1735689800,
    });
    const awMcp = await generateApwc({
      host: "cloudflare",
      entity: "page",
      scope: "EN",
      channel: "mcp_agent",
      version: 1,
      customTimestamp: 1735689900,
    });

    const inputs: ApwcSearchInput[] = [
      {
        slug: "guia-apw",
        kind: "publication",
        title: "Guía práctica de APW",
        flairs: ["Open Source", "APW"],
        lang: "es",
        pubDate: "2026-11-20",
        apwc: { code: awGh, subjectDid: "did:apw:web:demo.dev:publications:guia-apw:v2", version: 2 },
        provenance: {
          type: "revisada",
          publisher: "@geroi",
          agents: [{ provider: "Gemini", model: "4 Neon Medium", tool: "antigravity" }],
        },
      },
      {
        slug: "about-en",
        kind: "page",
        title: "About Portaless",
        flairs: ["docs"],
        lang: "en",
        apwc: { code: awMcp, subjectDid: "did:apw:web:demo.dev:pages:about-en:v1" },
        provenance: {
          type: "auto",
          agentName: "Claude Sonnet",
          agentRuntime: "urn:apw:agent:anthropic:mcp:claude-sonnet:high",
        },
      },
      {
        slug: "borrador-manual",
        kind: "publication",
        title: "Nota manual pendiente",
        draft: true,
        lang: "es",
        provenance: "manual",
      },
      {
        slug: "programada",
        kind: "publication",
        title: "Lanzamiento futuro",
        publishAt: "2099-01-01T00:00:00Z",
        apwc: { code: "AW0000000000000000000" }, // invalid checksum fallback
        provenance: { type: "auto", agents: ["Gemini Flash"] },
      },
    ];

    const syncIndex = buildApwcSearchIndex(inputs, NOW);
    const asyncIndex = await buildApwcSearchIndexAsync(inputs, NOW);
    expect(syncIndex).toHaveLength(4);
    expect(asyncIndex).toHaveLength(4);
    expect(asyncIndex[0].host).toBe("github_pages");
    expect(asyncIndex[0].channels).toContain("antigravity");
    expect(asyncIndex[1].channels).toContain("mcp");
    expect(asyncIndex[2].status).toBe("draft");
    expect(asyncIndex[3].status).toBe("scheduled");

    // Search by title (accent-insensitive)
    expect(filterApwcSearch(asyncIndex, { query: "guia practica" }).map((r) => r.slug)).toEqual(["guia-apw"]);
    // Search by "gemini"
    expect(filterApwcSearch(asyncIndex, { query: "gemini" }).map((r) => r.slug).sort()).toEqual([
      "guia-apw",
      "programada",
    ]);
    // Search by "github pages"
    expect(filterApwcSearch(asyncIndex, { query: "github pages" }).map((r) => r.slug)).toEqual(["guia-apw"]);
    // Search by DID
    expect(
      filterApwcSearch(asyncIndex, { query: "did:apw:web:demo.dev:pages:about-en:v1" }).map((r) => r.slug)
    ).toEqual(["about-en"]);
    // Search by exact APWC code
    expect(filterApwcSearch(asyncIndex, { query: awGh }).map((r) => r.slug)).toEqual(["guia-apw"]);

    // Combined filter chips
    expect(
      filterApwcSearch(asyncIndex, { type: "publication", authorship: "revisada", channel: "github_pages", lang: "es" }).map(
        (r) => r.slug
      )
    ).toEqual(["guia-apw"]);
    expect(filterApwcSearch(asyncIndex, { type: "page", authorship: "auto", channel: "mcp", lang: "en" }).map((r) => r.slug)).toEqual([
      "about-en",
    ]);
    expect(filterApwcSearch(asyncIndex, { query: "gemini", authorship: "auto" }).map((r) => r.slug)).toEqual(["programada"]);

    const channels = extractAvailableChannels(asyncIndex);
    expect(channels).toEqual(expect.arrayContaining(["github_pages", "github_direct", "antigravity", "mcp", "cloudflare"]));
  });
});
