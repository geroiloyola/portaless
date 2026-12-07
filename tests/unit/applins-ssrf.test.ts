import { describe, expect, it } from "vitest";
import {
  APPLINS_MAX_INDEX_BYTES,
  ApplinsFetchError,
  fetchSafeApplinsJson,
  validateApplinsRepoUrl,
} from "../../functions/_shared/applins-fetch.js";

describe("applins-fetch anti-SSRF and size guardrails", () => {
  const blockedUrls = [
    "http://applins.example.org/index.json",
    "https://localhost/index.json",
    "https://127.0.0.1/index.json",
    "https://10.0.0.1/index.json",
    "https://169.254.169.254/latest/meta-data/",
    "https://192.168.1.1/index.json",
    "https://[::1]/index.json",
    "https://[fc00::1]/index.json",
  ];

  for (const url of blockedUrls) {
    it(`blocks unsafe URL: ${url}`, () => {
      expect(() => validateApplinsRepoUrl(url)).toThrow(ApplinsFetchError);
    });
  }

  it("accepts a valid public HTTPS repository URL", () => {
    const normalized = validateApplinsRepoUrl("https://applins.example.org/index.json");
    expect(normalized).toBe("https://applins.example.org/index.json");
  });

  it("blocks redirects to private/internal IP targets", async () => {
    const mockFetch = async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://169.254.169.254/latest/meta-data/" },
      });

    await expect(
      fetchSafeApplinsJson("https://applins.example.org/index.json", {
        fetchImpl: mockFetch as typeof fetch,
      })
    ).rejects.toThrow(ApplinsFetchError);
  });

  it("blocks responses larger than 512 KiB", async () => {
    const oversized = JSON.stringify({ data: "x".repeat(APPLINS_MAX_INDEX_BYTES + 1024) });
    const mockFetch = async () =>
      new Response(oversized, {
        status: 200,
        headers: { "content-type": "application/json" },
      });

    await expect(
      fetchSafeApplinsJson("https://applins.example.org/index.json", {
        fetchImpl: mockFetch as typeof fetch,
      })
    ).rejects.toThrow(ApplinsFetchError);
  });

  it("fetches and parses valid HTTPS JSON within size limits", async () => {
    const mockFetch = async () =>
      new Response(JSON.stringify({ schema: "portaless-applins-index/v1", applins: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });

    const result = await fetchSafeApplinsJson("https://applins.example.org/index.json", {
      fetchImpl: mockFetch as typeof fetch,
    });
    expect(result.data.schema).toBe("portaless-applins-index/v1");
    expect(result.url).toBe("https://applins.example.org/index.json");
  });
});
