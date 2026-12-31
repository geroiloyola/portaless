import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildBlogPostingJsonLd,
  isApwSiteDid,
  readConfiguredSiteDid,
  serializeJsonLd,
} from "../../src/lib/blog-jsonld";

const root = join(__dirname, "../..");

describe("Core minimal JSON-LD BlogPosting & clean PublicationTrustFooter / LineagePill", () => {
  it("readConfiguredSiteDid acepta solo did:apw: válidos", () => {
    expect(readConfiguredSiteDid({ PORTALESS_SITE_DID: "did:apw:example.com" })).toBe(
      "did:apw:example.com"
    );
    expect(readConfiguredSiteDid({ PORTALESS_SITE_DID: "did:web:example.com" })).toBeNull();
    expect(readConfiguredSiteDid({ PORTALESS_SITE_DID: "did:apw:bad did" })).toBeNull();
    expect(readConfiguredSiteDid({})).toBeNull();
    expect(isApwSiteDid("did:apw:example.com")).toBe(true);
  });

  it("buildBlogPostingJsonLd incluye publisher.identifier solo con did:apw válido", () => {
    const withDid = buildBlogPostingJsonLd(
      {
        title: "Hola",
        description: "Desc",
        pubDate: "2026-11-25",
        url: "https://example.com/blog/hola/",
        inLanguage: "es",
      },
      { name: "Sitio", url: "https://example.com", did: "did:apw:example.com" }
    ) as Record<string, any>;

    expect(withDid["@type"]).toBe("BlogPosting");
    expect(withDid.publisher.identifier).toBe("did:apw:example.com");

    const withoutDid = buildBlogPostingJsonLd(
      {
        title: "Hola",
        description: "Desc",
        url: "https://example.com/blog/hola/",
      },
      { name: "Sitio", url: "https://example.com", did: "did:key:z123" }
    ) as Record<string, any>;
    expect(withoutDid.publisher.identifier).toBeUndefined();
  });

  it("paywall fail-closed (M-20A): access != public usa teaser ?? description y serializeJsonLd escapa <", () => {
    const protectedLd = buildBlogPostingJsonLd(
      {
        title: "Premium </script><script>alert(1)</script>",
        description: "Fallback",
        teaser: "Avance público",
        access: "paid",
        url: "https://example.com/blog/pro/",
      },
      { name: "Sitio", url: "https://example.com" }
    ) as Record<string, any>;

    expect(protectedLd.description).toBe("Avance público");
    const serialized = serializeJsonLd(protectedLd);
    expect(serialized).not.toContain("</script>");
    expect(serialized).toContain("\\u003c/script>");
  });

  it("PublicationTrustFooter no usa set:html y LineagePill no acopla badges de identidad de terceros", () => {
    const footer = readFileSync(join(root, "src/components/PublicationTrustFooter.astro"), "utf8");
    expect(footer).not.toMatch(/set:html/);
    expect(footer).toContain("provenanceBadgeModel");
    expect(footer).toContain("certificationBadgeModel");

    const lineage = readFileSync(join(root, "src/components/LineagePill.astro"), "utf8");
    expect(lineage).not.toContain("SiteIdentityBadge");
    expect(lineage).not.toContain("ENABLE_PROVENANCE_BADGE");

    const blogSlug = readFileSync(join(root, "src/pages/blog/[...slug].astro"), "utf8");
    expect(blogSlug).toContain("buildBlogPostingJsonLd");
    expect(blogSlug).toContain('slot="post.meta"');
    expect(blogSlug).toContain('slot="post.footer"');
  });
});
