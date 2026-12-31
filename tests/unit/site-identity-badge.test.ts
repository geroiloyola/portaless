/**
 * Entregable B — badge de identidad del sitio (opcional, apagado por defecto),
 * PublicationTrustFooter sin HTML crudo y JSON-LD del blog con
 * publisher.identifier did:apw (paywall fail-closed).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  isApwSiteDid,
  isValidSiteDid,
  readSiteIdentityEnv,
  resolveSiteIdentityBadge,
  type SiteIdentityBadgeInput,
} from "../../src/lib/site-identity-badge";
import {
  buildBlogPostingJsonLd,
  serializeJsonLd,
} from "../../src/lib/blog-jsonld";
import {
  certificationBadgeModel,
  provenanceBadgeModel,
  renderCertificationBadgeHtml,
  renderProvenanceBadgeHtml,
} from "../../src/lib/publications";

const root = join(__dirname, "../..");

function input(overrides: Partial<SiteIdentityBadgeInput> = {}): SiteIdentityBadgeInput {
  return {
    enabled: true,
    did: "did:apw:example.github.io:site",
    status: "published",
    verifiedAt: null,
    didDocumentPresent: true,
    ...overrides,
  };
}

describe("site-identity-badge: apagado por defecto y 4 estados honestos", () => {
  it("ENABLE_PROVENANCE_BADGE apagado → null (0 salida, 0 cambios en el DOM)", () => {
    expect(resolveSiteIdentityBadge(input({ enabled: false }))).toBeNull();
    expect(readSiteIdentityEnv({}).enabled).toBe(false);
    expect(readSiteIdentityEnv({ ENABLE_PROVENANCE_BADGE: "false" }).enabled).toBe(false);
    expect(readSiteIdentityEnv({ ENABLE_PROVENANCE_BADGE: "yes" }).enabled).toBe(false);
    expect(readSiteIdentityEnv({ ENABLE_PROVENANCE_BADGE: "true" }).enabled).toBe(true);
    expect(readSiteIdentityEnv({ ENABLE_PROVENANCE_BADGE: "1" }).enabled).toBe(true);
  });

  it("sin identidad o sin did.json publicado → no renderiza nada", () => {
    expect(resolveSiteIdentityBadge(input({ did: null }))).toBeNull();
    expect(resolveSiteIdentityBadge(input({ didDocumentPresent: false }))).toBeNull();
    expect(resolveSiteIdentityBadge(input({ did: "not-a-did" }))).toBeNull();
    expect(resolveSiteIdentityBadge(input({ did: "did:apw:bad did" }))).toBeNull();
  });

  it("estado published: declara identidad SIN afirmar verificación (es/en/zh/pt)", () => {
    const es = resolveSiteIdentityBadge(input(), { lang: "es" });
    expect(es?.state).toBe("published");
    expect(es?.title).toBe("Este sitio publica una identidad");
    expect(es?.title.toLowerCase()).not.toContain("verificada");
    expect(es?.didDocumentHref).toBe("/.well-known/did.json");

    const en = resolveSiteIdentityBadge(input(), { lang: "en" });
    expect(en?.title).toBe("This site publishes an identity");
    expect(en?.title.toLowerCase()).not.toContain("verified");

    const zh = resolveSiteIdentityBadge(input(), { lang: "zh" });
    expect(zh?.state).toBe("published");
    expect(zh?.title.length).toBeGreaterThan(0);

    const pt = resolveSiteIdentityBadge(input(), { lang: "pt" });
    expect(pt?.state).toBe("published");
    expect(pt?.title.length).toBeGreaterThan(0);

    // status null (sin declarar) también degrada a published honesto
    expect(resolveSiteIdentityBadge(input({ status: null }))?.state).toBe("published");
  });

  it("estado verified: fecha explícita de comprobación (es/en)", () => {
    const verified = input({
      status: "verified",
      verifiedAt: "2026-11-26T12:00:00.000Z",
    });
    const es = resolveSiteIdentityBadge(verified, { lang: "es" });
    expect(es?.state).toBe("verified");
    expect(es?.title).toContain("Identidad del dominio comprobada el");
    expect(es?.title).toContain("2026");
    expect(es?.verifiedAt).toBe("2026-11-26T12:00:00.000Z");

    const en = resolveSiteIdentityBadge(verified, { lang: "en" });
    expect(en?.title).toContain("Domain identity verified on");
    expect(en?.title).toContain("2026");
  });

  it("verified sin fecha válida degrada honestamente a published", () => {
    const badge = resolveSiteIdentityBadge(
      input({ status: "verified", verifiedAt: null }),
      { lang: "en" }
    );
    expect(badge?.state).toBe("published");
    expect(badge?.title).toBe("This site publishes an identity");
  });

  it("estado revoked: texto honesto sin marca positiva (es/en)", () => {
    const es = resolveSiteIdentityBadge(input({ status: "revoked" }), { lang: "es" });
    expect(es?.state).toBe("revoked");
    expect(es?.title).toBe("Identidad revocada");
    expect(es?.verifiedAt).toBeNull();

    const en = resolveSiteIdentityBadge(input({ status: "revoked" }), { lang: "en" });
    expect(en?.title).toBe("Identity revoked");
    expect(en?.body.toLowerCase()).toContain("revoked");
  });

  it("readSiteIdentityEnv: parsing fail-closed de DID, status y fecha", () => {
    const env = readSiteIdentityEnv({
      ENABLE_PROVENANCE_BADGE: "true",
      PORTALESS_SITE_DID: "did:apw:example.github.io:site",
      PORTALESS_IDENTITY_STATUS: "verified",
      PORTALESS_IDENTITY_VERIFIED_AT: "2026-11-26",
    });
    expect(env).toEqual({
      enabled: true,
      did: "did:apw:example.github.io:site",
      status: "verified",
      verifiedAt: "2026-11-26T00:00:00.000Z",
    });

    expect(readSiteIdentityEnv({ PORTALESS_SITE_DID: "javascript:alert(1)" }).did).toBeNull();
    expect(readSiteIdentityEnv({ PORTALESS_IDENTITY_STATUS: "admin" }).status).toBeNull();
    expect(readSiteIdentityEnv({ PORTALESS_IDENTITY_VERIFIED_AT: "no-date" }).verifiedAt).toBeNull();
  });

  it("isValidSiteDid / isApwSiteDid: solo did:apw califica para publisher.identifier", () => {
    expect(isValidSiteDid("did:apw:example.github.io:site")).toBe(true);
    expect(isValidSiteDid("did:web:example.com")).toBe(true);
    expect(isValidSiteDid("did:key:z6Mk...")).toBe(true);
    expect(isValidSiteDid("https://example.com")).toBe(false);
    expect(isApwSiteDid("did:apw:example.github.io:site")).toBe(true);
    expect(isApwSiteDid("did:key:z6Mk...")).toBe(false);
    expect(isApwSiteDid("did:web:example.com")).toBe(false);
  });
});

describe("JSON-LD del blog: publisher.identifier did:apw y paywall fail-closed", () => {
  const site = { name: "Gero", url: "https://example.github.io", did: "did:apw:example.github.io:site" };

  it("emite publisher.identifier solo con did:apw válido", () => {
    const withDid = buildBlogPostingJsonLd(
      { title: "Post", description: "Desc", url: "https://example.github.io/blog/post/", pubDate: "2026-11-26" },
      site
    );
    expect(withDid).not.toBeNull();
    const publisher = withDid?.publisher as Record<string, unknown>;
    expect(publisher.identifier).toBe("did:apw:example.github.io:site");
    expect(withDid?.datePublished).toBe("2026-11-26T00:00:00.000Z");

    const withKeyDid = buildBlogPostingJsonLd(
      { title: "Post", description: "Desc", url: "https://example.github.io/blog/post/" },
      { ...site, did: "did:key:z6Mk..." }
    );
    expect((withKeyDid?.publisher as Record<string, unknown>).identifier).toBeUndefined();

    const noDid = buildBlogPostingJsonLd(
      { title: "Post", description: "Desc", url: "https://example.github.io/blog/post/" },
      { ...site, did: null }
    );
    expect((noDid?.publisher as Record<string, unknown>).identifier).toBeUndefined();
  });

  it("paywall fail-closed: access paid/members usa teaser, nunca el cuerpo", () => {
    const paid = buildBlogPostingJsonLd(
      {
        title: "Post pago",
        description: "Descripción pública",
        teaser: "Teaser público",
        access: "paid",
        url: "https://example.github.io/blog/paid/",
      },
      site
    );
    expect(paid?.description).toBe("Teaser público");

    const membersNoTeaser = buildBlogPostingJsonLd(
      {
        title: "Post miembros",
        description: "Descripción pública",
        access: "members",
        url: "https://example.github.io/blog/members/",
      },
      site
    );
    expect(membersNoTeaser?.description).toBe("Descripción pública");

    const publicPost = buildBlogPostingJsonLd(
      {
        title: "Post público",
        description: "Descripción",
        teaser: "Teaser",
        access: "public",
        url: "https://example.github.io/blog/pub/",
      },
      site
    );
    expect(publicPost?.description).toBe("Descripción");
  });

  it("serializeJsonLd escapa < para que </script> no rompa el bloque", () => {
    const jsonLd = buildBlogPostingJsonLd(
      {
        title: "</script><script>alert(1)</script>",
        description: "x",
        url: "https://example.github.io/blog/x/",
      },
      site
    );
    const serialized = serializeJsonLd(jsonLd ?? {});
    expect(serialized).not.toContain("</script>");
    expect(serialized).toContain("\\u003c/script>");
    // Sigue siendo JSON válido
    expect(() => JSON.parse(serialized)).not.toThrow();
  });
});

describe("PublicationTrustFooter sin HTML crudo (CSP A-07)", () => {
  it("el componente ya no usa set:html y conserva el botón de linaje", () => {
    const content = readFileSync(join(root, "src/components/PublicationTrustFooter.astro"), "utf8");
    expect(content).not.toMatch(/set:html/);
    expect(content).toContain("data-lineage-open-modal");
    expect(content).toContain("publication-trust-footer");
  });

  it("los modelos estructurados reproducen los labels de los renderers legacy", () => {
    const prov = { status: "auto", lastActorDid: "did:key:z6MkhairLossRemainAbstractGoal", agentName: "bot" };
    const model = provenanceBadgeModel(prov, { lang: "es", historyHref: "/blog/x/history" });
    expect(model).not.toBeNull();
    const legacy = renderProvenanceBadgeHtml(prov, { lang: "es", historyHref: "/blog/x/history" });
    expect(legacy).toContain(model?.label ?? "");
    expect(legacy).toContain('title="did:key:z6MkhairLossRemainAbstractGoal"');
    expect(legacy).toContain('href="/blog/x/history"');

    const cert = { certified: true, scoreOutOf10: 9.2, distinctIssuers: 5 };
    const certModel = certificationBadgeModel(cert, { lang: "es" });
    expect(certModel?.className).toBe("badge badge-certified");
    const certLegacy = renderCertificationBadgeHtml(cert, { lang: "es" });
    expect(certLegacy).toContain(certModel?.label ?? "");
    expect(certLegacy).toContain('class="badge badge-certified"');

    expect(provenanceBadgeModel(null)).toBeNull();
    expect(certificationBadgeModel(null)).toBeNull();
    expect(certificationBadgeModel({ certified: false, distinctIssuers: 0 })).toBeNull();
  });

  it("LineagePill integra SiteIdentityBadge en el dialog (Capa 2 forense)", () => {
    const lineage = readFileSync(join(root, "src/components/LineagePill.astro"), "utf8");
    expect(lineage).toContain("SiteIdentityBadge");
    expect(lineage).toContain("readSiteIdentityEnv");
    const badge = readFileSync(join(root, "src/components/SiteIdentityBadge.astro"), "utf8");
    expect(badge).not.toMatch(/set:html/);
    expect(badge).not.toMatch(/\son[a-z]+\s*=/i);
  });

  it("blog/[...slug].astro monta el JSON-LD con publisher.identifier", () => {
    const page = readFileSync(join(root, "src/pages/blog/[...slug].astro"), "utf8");
    expect(page).toContain("buildBlogPostingJsonLd");
    expect(page).toContain("application/ld+json");
    expect(page).toContain("readSiteIdentityEnv");
  });
});
