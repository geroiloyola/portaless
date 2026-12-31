/**
 * Entregable B — badge de identidad del sitio (opcional, apagado por defecto),
 * PublicationTrustFooter sin HTML crudo y JSON-LD del blog con
 * publisher.identifier did:apw (paywall fail-closed).
 */
import { describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  formatSelfDeclaredPubDateLabel,
  isApwSiteDid,
  isValidSiteDid,
  readSiteIdentityEnv,
  resolveSiteIdentityBadge,
  type SiteIdentityBadgeInput,
} from "../../src/lib/site-identity-badge";
import {
  clearSiteIdentityResolverCache,
  extractApwDomain,
  resolveApwSiteIdentityLive,
  resolveSiteIdentityForBuild,
} from "../../src/lib/site-identity-resolver";
import { getVerifyIdentityCopy } from "../../src/lib/verify-identity-content";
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

  it("estado published: declara identidad SIN afirmar verificación (es/en/zh/pt) y enlaza a página humana", () => {
    const es = resolveSiteIdentityBadge(input(), { lang: "es" });
    expect(es?.state).toBe("published");
    expect(es?.statusTag).toBe("Solo declarada");
    expect(es?.title).toBe("Este sitio publica una identidad");
    expect(es?.title.toLowerCase()).not.toContain("verificada");
    expect(es?.howToVerifyHref).toBe("/como-comprobarlo/");
    expect(es?.didDocumentHref).toBe("/.well-known/did.json");

    const en = resolveSiteIdentityBadge(input(), { lang: "en", base: "/portaless/" });
    expect(en?.statusTag).toBe("Declared only");
    expect(en?.title).toBe("This site publishes an identity");
    expect(en?.title.toLowerCase()).not.toContain("verified");
    expect(en?.howToVerifyHref).toBe("/portaless/verify-identity/");
    expect(en?.didDocumentHref).toBe("/portaless/.well-known/did.json");

    const zh = resolveSiteIdentityBadge(input(), { lang: "zh" });
    expect(zh?.state).toBe("published");
    expect(zh?.statusTag.length).toBeGreaterThan(0);
    expect(zh?.title.length).toBeGreaterThan(0);

    const pt = resolveSiteIdentityBadge(input(), { lang: "pt" });
    expect(pt?.state).toBe("published");
    expect(pt?.statusTag.length).toBeGreaterThan(0);
    expect(pt?.title.length).toBeGreaterThan(0);

    // status null (sin declarar) también degrada a published honesto
    expect(resolveSiteIdentityBadge(input({ status: null }))?.state).toBe("published");
  });

  it("estado verified: fecha explícita de comprobación y statusTag distinto (es/en/zh/pt)", () => {
    const verified = input({
      status: "verified",
      verifiedAt: "2026-11-26T12:00:00.000Z",
    });
    const es = resolveSiteIdentityBadge(verified, { lang: "es" });
    expect(es?.state).toBe("verified");
    expect(es?.statusTag).toBe("Comprobada");
    expect(es?.title).toContain("Identidad del dominio comprobada el");
    expect(es?.title).toContain("2026");
    expect(es?.verifiedAt).toBe("2026-11-26T12:00:00.000Z");

    const en = resolveSiteIdentityBadge(verified, { lang: "en" });
    expect(en?.statusTag).toBe("Verified");
    expect(en?.title).toContain("Domain identity verified on");
    expect(en?.title).toContain("2026");

    expect(resolveSiteIdentityBadge(verified, { lang: "zh" })?.state).toBe("verified");
    expect(resolveSiteIdentityBadge(verified, { lang: "pt" })?.state).toBe("verified");
  });

  it("verified sin fecha válida degrada honestamente a published", () => {
    const badge = resolveSiteIdentityBadge(
      input({ status: "verified", verifiedAt: null }),
      { lang: "en" }
    );
    expect(badge?.state).toBe("published");
    expect(badge?.title).toBe("This site publishes an identity");
  });

  it("estado revoked: texto honesto sin marca positiva (es/en/zh/pt)", () => {
    const es = resolveSiteIdentityBadge(input({ status: "revoked" }), { lang: "es" });
    expect(es?.state).toBe("revoked");
    expect(es?.statusTag).toBe("Revocada");
    expect(es?.title).toBe("Identidad revocada");
    expect(es?.verifiedAt).toBeNull();

    const en = resolveSiteIdentityBadge(input({ status: "revoked" }), { lang: "en" });
    expect(en?.statusTag).toBe("Revoked");
    expect(en?.title).toBe("Identity revoked");
    expect(en?.body.toLowerCase()).toContain("revoked");

    expect(resolveSiteIdentityBadge(input({ status: "revoked" }), { lang: "zh" })?.state).toBe("revoked");
    expect(resolveSiteIdentityBadge(input({ status: "revoked" }), { lang: "pt" })?.state).toBe("revoked");
  });

  it("formatSelfDeclaredPubDateLabel: rótulo honesto de pubDate en los 4 idiomas", () => {
    expect(formatSelfDeclaredPubDateLabel("es")).toBe("Publicado (según el sitio)");
    expect(formatSelfDeclaredPubDateLabel("en")).toBe("Published (self-declared by site)");
    expect(formatSelfDeclaredPubDateLabel("zh")).toBe("发布时间（站点自声明）");
    expect(formatSelfDeclaredPubDateLabel("pt")).toBe("Publicado (autodeclarado pelo site)");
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

  it("isValidSiteDid / isApwSiteDid / extractApwDomain: solo did:apw califica", () => {
    expect(isValidSiteDid("did:apw:example.github.io:site")).toBe(true);
    expect(isValidSiteDid("did:web:example.com")).toBe(true);
    expect(isValidSiteDid("did:key:z6Mk...")).toBe(true);
    expect(isValidSiteDid("https://example.com")).toBe(false);
    expect(isApwSiteDid("did:apw:example.github.io:site")).toBe(true);
    expect(isApwSiteDid("did:key:z6Mk...")).toBe(false);
    expect(isApwSiteDid("did:web:example.com")).toBe(false);
    expect(extractApwDomain("did:apw:example.com")).toBe("example.com");
    expect(extractApwDomain("did:apw:example.github.io:site")).toBe("example.github.io");
    expect(extractApwDomain("did:key:z6Mk...")).toBeNull();
    expect(extractApwDomain("did:apw:localhost")).toBeNull();
  });
});

describe("site-identity-resolver: resolución real APW fail-closed y 0 red cuando está apagado", () => {
  it("ENABLE_PROVENANCE_BADGE=false realiza 0 llamadas de red/DNS y devuelve enabled: false", async () => {
    clearSiteIdentityResolverCache();
    const resolverSpy = vi.fn();
    const fetchSpy = vi.fn();
    const res = await resolveSiteIdentityForBuild({
      env: { ENABLE_PROVENANCE_BADGE: "false", PORTALESS_SITE_DID: "did:apw:example.com" },
      resolveApwIdentityImpl: resolverSpy,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      bypassCache: true,
    });
    expect(res.enabled).toBe(false);
    expect(res.didDocumentPresent).toBe(false);
    expect(resolverSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(resolveSiteIdentityBadge(res)).toBeNull();
  });

  it("resolución APW exitosa produce status verified con fecha ISO explícita", async () => {
    const fixedNow = new Date("2026-12-31T10:00:00.000Z");
    const resolverSpy = vi.fn().mockResolvedValue({
      verified: true,
      reason: "ok",
      domain: "example.com",
      did: "did:apw:example.com",
      didDocument: { id: "did:apw:example.com", verificationMethod: [] },
    });
    const res = await resolveSiteIdentityForBuild({
      env: {
        ENABLE_PROVENANCE_BADGE: "true",
        PORTALESS_SITE_DID: "did:apw:example.com",
      },
      cwd: mkdtempSync(join(tmpdir(), "portaless-sib-ok-")),
      resolveApwIdentityImpl: resolverSpy,
      now: () => fixedNow,
      bypassCache: true,
    });
    expect(resolverSpy).toHaveBeenCalledTimes(1);
    expect(resolverSpy.mock.calls[0][0]).toBe("example.com");
    expect(res).toEqual({
      enabled: true,
      did: "did:apw:example.com",
      status: "verified",
      verifiedAt: "2026-12-31T10:00:00.000Z",
      didDocumentPresent: true,
    });
    const badge = resolveSiteIdentityBadge(res, { lang: "es" });
    expect(badge?.state).toBe("verified");
    expect(badge?.title).toContain("Identidad del dominio comprobada el");
  });

  it("DNS incorrecto, key_mismatch o fallo de red/timeout NUNCA producen estado verified (fail-closed)", async () => {
    const reasons = [
      "no_txt_records",
      "doh_request_failed",
      "key_mismatch",
      "did_mismatch",
      "manifest_without_key",
      "did_document_unreachable",
    ];
    for (const reason of reasons) {
      const outcome = await resolveApwSiteIdentityLive("did:apw:example.com", {
        localDidDocumentPresent: true,
        resolveApwIdentityImpl: async () => ({ verified: false, reason }),
      });
      expect(outcome.status, reason).toBe("published");
      expect(outcome.verifiedAt, reason).toBeNull();
      const badge = resolveSiteIdentityBadge(
        { enabled: true, did: "did:apw:example.com", ...outcome },
        { lang: "en" }
      );
      expect(badge?.state, reason).toBe("published");
    }

    // Sin did.json local + fallo de red -> oculto (null), nunca marca positiva
    const thrown = await resolveApwSiteIdentityLive("did:apw:example.com", {
      localDidDocumentPresent: false,
      resolveApwIdentityImpl: async () => {
        throw new Error("ETIMEDOUT");
      },
    });
    expect(thrown.status).toBeNull();
    expect(thrown.didDocumentPresent).toBe(false);
    expect(
      resolveSiteIdentityBadge({ enabled: true, did: "did:apw:example.com", ...thrown })
    ).toBeNull();
  });

  it("revoked: true en didDocument remoto o en did.json local SIEMPRE fuerza estado revoked sin marca positiva", async () => {
    // Remoto con revoked: true incluso si el resolutor reportara verified: true
    const remoteRevoked = await resolveApwSiteIdentityLive("did:apw:example.com", {
      localDidDocumentPresent: true,
      resolveApwIdentityImpl: async () => ({
        verified: true,
        reason: "ok",
        didDocument: { id: "did:apw:example.com", revoked: true },
      }),
    });
    expect(remoteRevoked.status).toBe("revoked");
    expect(remoteRevoked.verifiedAt).toBeNull();

    // Local did.json con revoked: true anula incluso PORTALESS_IDENTITY_STATUS=verified
    const tmp = mkdtempSync(join(tmpdir(), "portaless-sib-rev-"));
    try {
      mkdirSync(join(tmp, "public/.well-known"), { recursive: true });
      writeFileSync(
        join(tmp, "public/.well-known/did.json"),
        JSON.stringify({ id: "did:apw:example.com", revoked: true })
      );
      const localRevoked = await resolveSiteIdentityForBuild({
        env: {
          ENABLE_PROVENANCE_BADGE: "true",
          PORTALESS_SITE_DID: "did:apw:example.com",
          PORTALESS_IDENTITY_STATUS: "verified",
          PORTALESS_IDENTITY_VERIFIED_AT: "2026-12-31T10:00:00.000Z",
        },
        cwd: tmp,
        bypassCache: true,
      });
      expect(localRevoked.status).toBe("revoked");
      expect(localRevoked.verifiedAt).toBeNull();
      const badge = resolveSiteIdentityBadge(localRevoked, { lang: "es" });
      expect(badge?.state).toBe("revoked");
      expect(badge?.title).toBe("Identidad revocada");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("verify-identity-content: página humana «Cómo comprobarlo» en 4 idiomas", () => {
  it("cubre qué significa, qué NO garantiza, DNS _apw, revoked y fecha estática en es/en/zh/pt", () => {
    for (const lang of ["es", "en", "zh", "pt"] as const) {
      const copy = getVerifyIdentityCopy(lang);
      expect(copy.lang).toBe(lang);
      expect(copy.whatItDoesNotItems.length).toBeGreaterThanOrEqual(4);
      expect(copy.steps.length).toBe(3);
      expect(copy.steps[0].command).toContain("_apw.");
      expect(copy.states.map((s) => s.state)).toEqual(["verified", "published", "revoked"]);
      expect(copy.didDocumentLabel).toContain("/.well-known/did.json");
    }
    const es = getVerifyIdentityCopy("es");
    expect(es.whatItDoesNotItems.join(" ")).toContain("veracidad");
    expect(es.whatItDoesNotItems.join(" ")).toContain("inteligencia artificial");
    expect(es.whatItDoesNotItems.join(" ")).toContain("APWC");

    const en = getVerifyIdentityCopy("en");
    expect(en.whatItDoesNotItems.join(" ")).toContain("factually accurate");
    expect(en.whatItDoesNotItems.join(" ")).toContain("AI assistance");
    expect(en.whatItDoesNotItems.join(" ")).toContain("APWC");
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

describe("PublicationTrustFooter sin HTML crudo (CSP A-07) e integración completa", () => {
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

  it("LineagePill, ContentPage y blog/[...slug] usan resolveSiteIdentityForBuild y 0 JS cliente nuevo", () => {
    const lineage = readFileSync(join(root, "src/components/LineagePill.astro"), "utf8");
    expect(lineage).toContain("SiteIdentityBadge");
    expect(lineage).toContain("resolveSiteIdentityForBuild");
    expect(lineage).toContain("formatSelfDeclaredPubDateLabel");

    const contentPage = readFileSync(join(root, "src/components/ContentPage.astro"), "utf8");
    expect(contentPage).toContain("resolveSiteIdentityForBuild");

    const blogPage = readFileSync(join(root, "src/pages/blog/[...slug].astro"), "utf8");
    expect(blogPage).toContain("buildBlogPostingJsonLd");
    expect(blogPage).toContain("application/ld+json");
    expect(blogPage).toContain("resolveSiteIdentityForBuild");

    const badge = readFileSync(join(root, "src/components/SiteIdentityBadge.astro"), "utf8");
    expect(badge).not.toMatch(/set:html|<script\b|\son[a-z]+\s*=|\sstyle\s*=/i);

    const verifyPage = readFileSync(join(root, "src/components/VerifyIdentityPage.astro"), "utf8");
    expect(verifyPage).not.toMatch(/set:html|<script\b|\son[a-z]+\s*=|\sstyle\s*=/i);
  });
});
