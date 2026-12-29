import { describe, expect, it } from "vitest";
import { generateApwc, parseApwc } from "../../src/lib/apwc";
import {
  describeApwcFields,
  formatAgentRuntimeLabel,
  formatGusTimestamp,
  formatLineageHumanLine,
  formatLineageTriggerLabel,
  formatListingProvenanceBadge,
  resolveDocumentLang,
  resolveSiteOwnerHandle,
  resolveSvriBadge,
} from "../../src/lib/lineage-summary";
import { renderProvenanceBadgeHtml } from "../../src/lib/publications";

describe("lineage-summary (v0.7.6 asymmetric human signaling & provenance)", () => {
  it("resolves document language with priority: explicitLang -> slug prefix -> siteLang", () => {
    expect(resolveDocumentLang({ explicitLang: "es", slug: "en-post", siteLang: "en" })).toBe("es");
    expect(resolveDocumentLang({ explicitLang: "en-US", slug: "hola", siteLang: "es" })).toBe("en");
    expect(resolveDocumentLang({ explicitLang: undefined, slug: "en-guide", siteLang: "es" })).toBe("en");
    expect(resolveDocumentLang({ explicitLang: undefined, slug: "en/about", siteLang: "es" })).toBe("en");
    expect(resolveDocumentLang({ explicitLang: undefined, slug: "es-guia", siteLang: "en" })).toBe("es");
    expect(resolveDocumentLang({ explicitLang: undefined, slug: "mi-post", siteLang: "es" })).toBe("es");
    expect(resolveDocumentLang({ explicitLang: undefined, slug: "my-post", siteLang: "en" })).toBe("en");
    expect(resolveDocumentLang({ explicitLang: undefined, slug: "mi-post", siteLang: undefined })).toBe("es");
  });

  it("formats asymmetric Layer 1 trigger labels (human modes show suffix, auto does not)", async () => {
    const code = await generateApwc({
      host: "github_pages",
      entity: "publication",
      scope: "ES",
      channel: "github_direct",
      version: 2,
      customTimestamp: 1796299200,
    });
    const parsedApwc = await parseApwc(code);

    const manualEs = formatLineageHumanLine({
      parsedApwc,
      provenance: { type: "manual", publisher: "@geroiloyola" },
      lang: "es",
    });
    expect(manualEs.triggerAuthorshipSuffix).toBe("Publicación manual");
    expect(
      formatLineageTriggerLabel({
        formattedDate: "3 dic 2026",
        version: manualEs.version,
        triggerAuthorshipSuffix: manualEs.triggerAuthorshipSuffix,
        lang: manualEs.lang,
      })
    ).toBe("3 dic 2026 • v2 • Publicación manual");

    const manualEn = formatLineageHumanLine({
      parsedApwc,
      provenance: { type: "manual", publisher: "@geroiloyola" },
      lang: "en",
    });
    expect(manualEn.triggerAuthorshipSuffix).toBe("Manual Publication");
    expect(
      formatLineageTriggerLabel({
        formattedDate: "Dec 3, 2026",
        version: manualEn.version,
        triggerAuthorshipSuffix: manualEn.triggerAuthorshipSuffix,
        lang: manualEn.lang,
      })
    ).toBe("Dec 3, 2026 • v2 • Manual Publication");

    const reviewedEs = formatLineageHumanLine({
      parsedApwc,
      provenance: { type: "mixed", publisher: "@geroiloyola" },
      lang: "es",
    });
    expect(reviewedEs.triggerAuthorshipSuffix).toBe("Publicación revisada");
    expect(
      formatLineageTriggerLabel({
        formattedDate: "3 dic 2026",
        version: 4,
        triggerAuthorshipSuffix: reviewedEs.triggerAuthorshipSuffix,
        lang: "es",
      })
    ).toBe("3 dic 2026 • v4 • Publicación revisada");

    const reviewedEn = formatLineageHumanLine({
      parsedApwc,
      provenance: { type: "revisada", publisher: "@geroiloyola" },
      lang: "en",
    });
    expect(reviewedEn.triggerAuthorshipSuffix).toBe("Reviewed Publication");

    const autoEs = formatLineageHumanLine({
      parsedApwc,
      provenance: {
        type: "auto",
        publisher: "@geroiloyola",
        agents: [{ provider: "Google", model: "Gemini 4 Neon Medium", role: "autonomous" }],
      },
      lang: "es",
    });
    expect(autoEs.triggerAuthorshipSuffix).toBeNull();
    expect(
      formatLineageTriggerLabel({
        formattedDate: "3 dic 2026",
        version: 3,
        triggerAuthorshipSuffix: autoEs.triggerAuthorshipSuffix,
        lang: "es",
      })
    ).toBe("3 dic 2026 • v3");
  });

  it("formats exact Layer 2 human lines for manual, revisada/mixed, and auto (ES & EN) with graceful publisher fallback", async () => {
    const codeEs = await generateApwc({
      host: "github_pages",
      entity: "publication",
      scope: "ES",
      channel: "github_direct",
      version: 2,
      customTimestamp: 1796299200,
    });
    const parsedEs = await parseApwc(codeEs);

    const codeEn = await generateApwc({
      host: "github_pages",
      entity: "publication",
      scope: "EN",
      channel: "github_direct",
      version: 2,
      customTimestamp: 1796299200,
    });
    const parsedEn = await parseApwc(codeEn);

    // Manual ES & EN
    const manualEs = formatLineageHumanLine({
      parsedApwc: parsedEs,
      provenance: { type: "manual", publisher: "@geroiloyola" },
      lang: "es",
    });
    expect(manualEs.svriBadge).toBeNull();
    expect(manualEs.humanLine).toBe(
      "Publicado y revisado por @geroiloyola en Español vía GitHub Pages"
    );
    expect(manualEs.modalTriggerLabel).toBe("Ver versiones e historial APWC");

    const manualEn = formatLineageHumanLine({
      parsedApwc: parsedEn,
      provenance: { type: "manual", publisher: "geroiloyola" },
      lang: "en",
    });
    expect(manualEn.humanLine).toBe(
      "Published and reviewed by @geroiloyola in English via GitHub Pages"
    );
    expect(manualEn.modalTriggerLabel).toBe("See versions and APWC history");

    // Revisada / Mixed ES & EN
    const mixedEs = formatLineageHumanLine({
      parsedApwc: parsedEs,
      provenance: { type: "mixed", publisher: "@geroiloyola" },
      lang: "es",
    });
    expect(mixedEs.humanLine).toBe("Revisado por @geroiloyola en Español vía GitHub Direct");

    const revisadaEn = formatLineageHumanLine({
      parsedApwc: parsedEn,
      provenance: { type: "revisada" },
      siteOwner: "geroiloyola",
      lang: "en",
    });
    expect(revisadaEn.humanLine).toBe("Reviewed by @geroiloyola in English via GitHub Direct");

    // Auto ES & EN with tool ("Antigravity") and agent model
    const autoEs = formatLineageHumanLine({
      parsedApwc: parsedEs,
      provenance: {
        type: "auto",
        publisher: "@geroiloyola",
        tool: "Antigravity",
        agents: [{ provider: "Google", model: "Gemini 4 Neon Medium", role: "autonomous" }],
      },
      lang: "es",
    });
    expect(autoEs.humanLine).toBe(
      "Instrucciones de @geroiloyola y publicado automáticamente por el agente (Gemini 4 Neon Medium), originalmente en Español vía Antigravity"
    );

    const autoEn = formatLineageHumanLine({
      parsedApwc: parsedEs,
      provenance: {
        type: "auto",
        publisher: "@geroiloyola",
        via: "Antigravity",
        agents: [{ provider: "Google", model: "Gemini 4 Neon Medium", role: "autonomous" }],
      },
      lang: "en",
    });
    expect(autoEn.humanLine).toBe(
      "Instructions by @geroiloyola and published automatically by Agent (Gemini 4 Neon Medium), originally in Español via Antigravity"
    );

    // Graceful omission when publisher and siteOwner are missing (never 'undefined' or bare '@')
    const noPublisherManual = formatLineageHumanLine({
      parsedApwc: parsedEs,
      provenance: { type: "manual" },
      lang: "es",
    });
    expect(noPublisherManual.humanLine).toBe("Publicado y revisado en Español vía GitHub Pages");
    expect(noPublisherManual.humanLine).not.toContain("undefined");
    expect(noPublisherManual.humanLine).not.toContain("@");

    const noPublisherAuto = formatLineageHumanLine({
      parsedApwc: parsedEs,
      provenance: {
        type: "auto",
        agentName: "Sonnet 5.5",
      },
      lang: "en",
    });
    expect(noPublisherAuto.humanLine).toBe(
      "Published automatically by Agent (Sonnet 5.5), originally in Español via GitHub Direct"
    );
  });

  it("formats asymmetric listing badges for /explore/ and /blog/ (null for auto and display:false)", () => {
    expect(formatListingProvenanceBadge({ type: "manual" }, "es")).toBe("Publicado a mano");
    expect(formatListingProvenanceBadge({ type: "manual" }, "en")).toBe("Published by hand");
    expect(formatListingProvenanceBadge({ type: "revisada" }, "es")).toBe("Revisado en persona");
    expect(formatListingProvenanceBadge({ type: "mixed" }, "en")).toBe("Reviewed in person");
    expect(formatListingProvenanceBadge({ type: "auto" }, "es")).toBeNull();
    expect(formatListingProvenanceBadge({ type: "auto" }, "en")).toBeNull();
    expect(formatListingProvenanceBadge({ type: "manual", display: false }, "es")).toBeNull();
    expect(formatListingProvenanceBadge(null, "es")).toBeNull();
  });

  it("keeps SVRI strictly decoupled from authorship and respects display:false", async () => {
    const code = await generateApwc({
      host: "node",
      entity: "page",
      scope: "GL",
      channel: "mobile_editor",
      version: 1,
      customTimestamp: 1796299200,
    });
    const parsedApwc = await parseApwc(code);

    const autoTrusted = formatLineageHumanLine({
      parsedApwc,
      provenance: { type: "auto", svri: "confiable" },
      lang: "es",
    });
    expect(autoTrusted.svriBadge?.level).toBe("confiable");
    expect(autoTrusted.svriBadge?.tone).toBe("emerald");

    const hidden = formatLineageHumanLine({
      parsedApwc,
      provenance: { type: "manual", publisher: "@owner", display: false },
      lang: "en",
    });
    expect(hidden.hideProvenanceLine).toBe(true);
    expect(hidden.triggerAuthorshipSuffix).toBeNull();
    expect(hidden.apwcBreakdown.length).toBe(6);
    expect(resolveSvriBadge(undefined, "es")).toBeNull();
    expect(resolveSvriBadge("seguro", "es")?.tone).toBe("blue");
    expect(resolveSvriBadge("pendiente", "en")?.tone).toBe("slate");
    expect(resolveSvriBadge("verificar", "es")?.tone).toBe("amber");
    expect(resolveSvriBadge("bajo", "es")?.tone).toBe("orange");
    expect(describeApwcFields(null, "es")).toEqual([]);
  });

  it("formats agentRuntime URNs into clean human labels", () => {
    expect(
      formatAgentRuntimeLabel("urn:apw:agent:gemini-google:neon:medium:editorial-assistant")
    ).toBe("Google / Gemini Neon Medium");
    expect(
      formatAgentRuntimeLabel("urn:apw:agent:anthropic:claude-code:sonnet-5.5")
    ).toBe("Anthropic / Claude Code Sonnet 5.5");
    expect(formatAgentRuntimeLabel("urn:apw:agent:custom-bot")).toBe("Custom Bot");
    expect(formatAgentRuntimeLabel("")).toBeNull();
    expect(formatAgentRuntimeLabel(null)).toBeNull();
  });

  it("resolves siteOwner fallback, Español · ES scope without duplication, GUS gt-* timestamp, and humanized footer labels (v0.7.7)", async () => {
    expect(
      resolveSiteOwnerHandle({
        headerHandle: "geroiloyola",
        githubRepository: "other/repo",
      })
    ).toBe("@geroiloyola");
    expect(
      resolveSiteOwnerHandle({
        headerHandle: "",
        githubRepository: "geroiloyola/geroiloyola.github.io",
      })
    ).toBe("@geroiloyola");
    expect(
      resolveSiteOwnerHandle({
        siteUrl: "https://geroiloyola.github.io",
      })
    ).toBe("@geroiloyola");
    expect(
      resolveSiteOwnerHandle({
        subjectDid: "did:apw:geroiloyola.github.io:publications:nota:v1",
      })
    ).toBe("@geroiloyola");

    const codeEs = await generateApwc({
      host: "github_pages",
      entity: "publication",
      scope: "ES",
      channel: "github_direct",
      version: 1,
      customTimestamp: 1796299200,
    });
    const parsedEs = await parseApwc(codeEs);
    const fieldsEs = describeApwcFields(parsedEs, "es");
    const scopeField = fieldsEs.find((f) => f.key === "scope");
    expect(scopeField?.value).toBe("Español · ES");
    expect(scopeField?.code).toBeUndefined();

    const gus = formatGusTimestamp("2026-11-25T12:00:00.000Z");
    expect(gus).toMatch(/^gt-\d+DY-\d{2}-\d{2}-/);
    expect(formatGusTimestamp(null)).toBeNull();

    const summary = formatLineageHumanLine({
      parsedApwc: parsedEs,
      provenance: { type: "manual" },
      siteOwner: "geroiloyola",
      lang: "es",
    });
    expect(summary.humanLine).toBe(
      "Publicado y revisado por @geroiloyola en Español vía GitHub Pages"
    );
    expect(summary.gusDatetime).toMatch(/^gt-/);

    expect(renderProvenanceBadgeHtml({ status: "manual" }, { lang: "es" })).toContain(
      "Declarada por una persona"
    );
    expect(renderProvenanceBadgeHtml({ status: "manual" }, { lang: "en" })).toContain(
      "Declared by a person"
    );
    expect(renderProvenanceBadgeHtml({ status: "revisada" }, { lang: "es" })).toContain(
      "Declarada revisada"
    );
    expect(renderProvenanceBadgeHtml({ status: "auto" }, { lang: "es" })).toContain(
      "Declarada por un agente"
    );
    expect(renderProvenanceBadgeHtml({ status: "auto" }, { lang: "en" })).toContain(
      "Declared by an agent"
    );
  });

  it("Lote 3.1: formatGusTimestamp (TCJ real por defecto) matches @verared/gerarion-time 100% across 12 varied dates, with zero external deps in src/lib", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const {
      canonicalOf,
      partsFromInstant,
      unixToTcjChecked,
    } = await import("@verared/gerarion-time");
    const { IERS_C_2026_1_TABLE } = await import("../../src/lib/gus-time");
    const table = {
      id: IERS_C_2026_1_TABLE.id,
      digest: IERS_C_2026_1_TABLE.digest,
      validUntilUnixSeconds: IERS_C_2026_1_TABLE.validUntilUnixSeconds,
      smearPolicy: IERS_C_2026_1_TABLE.smearPolicy,
      entries: IERS_C_2026_1_TABLE.entries.map((e) => ({
        fromUnixSeconds: e.fromUnixSeconds,
        taiMinusUtcSeconds: e.taiMinusUtcSeconds,
      })),
    };

    const sampleDates = [
      "2000-01-01T00:00:00.000Z", // Y2K midnight UTC (LC)
      "2000-12-31T23:59:59.000Z", // Leap year end-of-day UTC (LC)
      "2024-02-29T12:00:00.000Z", // Leap day noon UTC (SC)
      "2024-03-20T03:06:00.000Z", // Vernal equinox / Tempalum boundary
      "2025-06-21T02:42:00.000Z", // Summer solstice
      "2025-09-22T18:19:00.000Z", // Autumnal equinox (LC start)
      "2025-12-21T15:03:00.000Z", // Winter solstice (SC)
      "2026-01-01T00:00:00.000Z", // Year start midnight
      "2026-03-19T06:00:00.000Z", // SC boundary (06:00:00)
      "2026-11-25T12:00:00.000Z", // Portaless production date
      "2026-12-03T17:59:59.000Z", // SC upper boundary (17:59:59)
      "2026-12-31T23:59:59.000Z", // Year end 23:59:59
    ];

    for (const iso of sampleDates) {
      const ms = new Date(iso).getTime();
      const unixSec = Math.floor(ms / 1000);
      const nanos = (ms - unixSec * 1000) * 1e6;
      const ref = await unixToTcjChecked({ unixSeconds: BigInt(unixSec), nanos }, table as never, table.digest);
      expect(ref.ok, iso).toBe(true);
      if (!ref.ok) continue;
      const expected = `gt-${canonicalOf(partsFromInstant(ref.value.seconds, ref.value.nanos))}`;
      expect(formatGusTimestamp(iso)).toBe(expected);
    }

    // Satellite regression guard: neither lineage-summary.ts nor gus-time.ts may import @verared/gerarion-time or external npm packages
    const lineageSrc = readFileSync(resolve(process.cwd(), "src/lib/lineage-summary.ts"), "utf8");
    const gusSrc = readFileSync(resolve(process.cwd(), "src/lib/gus-time.ts"), "utf8");
    expect(lineageSrc).not.toContain("@verared/gerarion-time");
    expect(lineageSrc).not.toMatch(/from\s+["'][^.]/);
    expect(lineageSrc).not.toContain("formatGusCanonicalFromUtcDate");
    expect(lineageSrc).not.toContain("formatGusTimestampV1Utc");
    expect(gusSrc).not.toMatch(/^\s*import\s+/m);
    expect(gusSrc).not.toMatch(/\brequire\s*\(/);
  });

  it("M-12 regression: dates beyond IERS horizon (2027-06-01T00:00:00Z) stay honest UTC with no false -TCJ+0 suffix", async () => {
    const postHorizonIso = "2027-06-01T00:00:00Z";
    const postHorizonSec = Math.floor(Date.parse(postHorizonIso) / 1000);
    expect(formatGusTimestamp(postHorizonIso)).toBeNull();

    const code = await generateApwc({
      host: "github_pages",
      entity: "publication",
      scope: "ES",
      channel: "web_studio",
      version: 1,
      customTimestamp: postHorizonSec,
    });
    const parsedApwc = await parseApwc(code);
    const summary = formatLineageHumanLine({
      parsedApwc,
      provenance: { type: "manual", publisher: "@geroiloyola", generatedAt: postHorizonIso },
      pubDate: postHorizonIso,
      lang: "es",
    });

    expect(summary.gusDatetime).toBeNull();
    const dtField = summary.apwcBreakdown.find((f) => f.key === "datetime");
    expect(dtField?.value).toBe("2027-06-01T00:00:00.000Z");
    expect(dtField?.value).not.toContain("-TCJ+0");
    expect(summary.humanLine).not.toContain("-TCJ+0");
  });
});
