import { describe, expect, it } from "vitest";
import { generateApwc, parseApwc } from "../../src/lib/apwc";
import {
  describeApwcFields,
  formatAgentRuntimeLabel,
  formatLineageHumanLine,
  resolveSvriBadge,
} from "../../src/lib/lineage-summary";

describe("lineage-summary (v0.7.5 progressive disclosure provenance)", () => {
  it("strictly omits SVRI badge when provenance.svri is not declared", async () => {
    const code = await generateApwc({
      host: "github_pages",
      entity: "publication",
      scope: "ES",
      channel: "github_direct",
      version: 1,
      customTimestamp: 1796299200,
    });
    const parsedApwc = await parseApwc(code);

    const summary = formatLineageHumanLine({
      apwc: {
        code,
        subjectDid: "did:apw:example.org:publications:nota:v1",
        version: 1,
        contentHash: "sha256:0000000000000000",
      },
      parsedApwc,
      provenance: {
        type: "manual",
        publisher: "@geroiloyola",
      },
      lang: "es",
    });

    expect(summary.svriBadge).toBeNull();
    expect(summary.authorshipKind).toBe("manual");
    expect(summary.humanLine).toBe(
      "Publicado por @geroiloyola · v1 · Manual · ES vía GitHub Pages"
    );
    expect(summary.modalTriggerLabel).toBe("Ver linaje y código APWC");
    expect(summary.lineageChainLabel).toBe("v1");
  });

  it("keeps SVRI strictly decoupled from authorship (manual/mixed/auto)", async () => {
    const code = await generateApwc({
      host: "cloudflare",
      entity: "publication",
      scope: "EN",
      channel: "mcp_agent",
      version: 3,
      customTimestamp: 1796299200,
    });
    const parsedApwc = await parseApwc(code);

    // Auto authorship can legitimately carry SVRI 'confiable'
    const autoTrusted = formatLineageHumanLine({
      apwc: {
        code,
        subjectDid: "did:apw:example.org:publications:auto-post:v3",
        version: 3,
        contentHash: "sha256:0000000000000000",
      },
      parsedApwc,
      provenance: {
        type: "auto",
        publisher: "@geroiloyola",
        agents: [{ provider: "Claude Code", model: "Sonnet 5.5", role: "autonomous" }],
        svri: "confiable",
      },
      lang: "es",
    });

    expect(autoTrusted.svriBadge).not.toBeNull();
    expect(autoTrusted.svriBadge?.level).toBe("confiable");
    expect(autoTrusted.svriBadge?.tone).toBe("emerald");
    expect(autoTrusted.humanLine).toBe(
      "Publicado por @geroiloyola · v3 · Auto · EN vía Claude Code / Sonnet 5.5"
    );
    expect(autoTrusted.modalTriggerLabel).toBe("Ver linaje v1 → v3 y código APWC");

    // Manual authorship can legitimately carry SVRI 'verificar' or 'bajo'
    const manualVerify = formatLineageHumanLine({
      parsedApwc,
      provenance: {
        type: "manual",
        publisher: "@editor",
        svri: "verificar",
      },
      lang: "en",
    });

    expect(manualVerify.authorshipKind).toBe("manual");
    expect(manualVerify.svriBadge?.level).toBe("verificar");
    expect(manualVerify.svriBadge?.tone).toBe("amber");
    expect(manualVerify.humanLine).toBe(
      "Published by @editor · v3 · Manual · EN via Cloudflare Pages"
    );
    expect(manualVerify.modalTriggerLabel).toBe("View v1 → v3 lineage & APWC code");
  });

  it("treats revisada and mixed equivalently and formats agents[] cleanly", async () => {
    const code = await generateApwc({
      host: "github_pages",
      entity: "publication",
      scope: "ES",
      channel: "web_studio",
      version: 2,
      customTimestamp: 1796299200,
    });
    const parsedApwc = await parseApwc(code);

    const mixedSummary = formatLineageHumanLine({
      parsedApwc,
      provenance: {
        type: "mixed",
        publisher: "@geroiloyola",
        agents: [
          { provider: "Google", model: "Gemini 4 Neon Medium", role: "assisted" },
        ],
      },
      lang: "es",
    });

    const revisadaSummary = formatLineageHumanLine({
      parsedApwc,
      provenance: {
        type: "revisada",
        publisher: "@geroiloyola",
        agents: [
          { provider: "Google", model: "Gemini 4 Neon Medium", role: "assisted" },
        ],
      },
      lang: "es",
    });

    expect(mixedSummary.authorshipKind).toBe("mixed");
    expect(revisadaSummary.authorshipKind).toBe("mixed");
    expect(mixedSummary.humanLine).toBe(
      "Publicado por @geroiloyola · v2 · Revisada (Mixed) · ES vía GitHub Pages · Asistido por Google / Gemini 4 Neon Medium"
    );
    expect(revisadaSummary.humanLine).toBe(mixedSummary.humanLine);
  });

  it("respects provenance.display === false without breaking APWC breakdown", async () => {
    const code = await generateApwc({
      host: "node",
      entity: "page",
      scope: "GL",
      channel: "mobile_editor",
      version: 1,
      customTimestamp: 1796299200,
    });
    const parsedApwc = await parseApwc(code);

    const summary = formatLineageHumanLine({
      parsedApwc,
      provenance: {
        type: "manual",
        publisher: "@owner",
        display: false,
      },
      lang: "en",
    });

    expect(summary.hideProvenanceLine).toBe(true);
    expect(summary.apwcBreakdown.length).toBe(6);
    expect(summary.apwcBreakdown.find((f) => f.key === "entity")?.value).toBe("Page");
    expect(summary.apwcBreakdown.find((f) => f.key === "host")?.value).toBe("Portaless Node");
    expect(summary.apwcBreakdown.find((f) => f.key === "channel")?.value).toBe("Mobile Editor");
  });

  it("formats agentRuntime URNs into clean human labels and handles fallbacks", () => {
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

  it("handles organizacion, comunidad, APWC-only, and all 5 SVRI levels", async () => {
    expect(resolveSvriBadge(undefined, "es")).toBeNull();
    expect(resolveSvriBadge("seguro", "es")?.tone).toBe("blue");
    expect(resolveSvriBadge("pendiente", "en")?.tone).toBe("slate");
    expect(resolveSvriBadge("bajo", "es")?.tone).toBe("orange");

    const code = await generateApwc({
      host: "docker",
      entity: "publication",
      scope: "ES",
      channel: "cli",
      version: 1,
      customTimestamp: 1796299200,
    });
    const parsedApwc = await parseApwc(code);

    const org = formatLineageHumanLine({
      parsedApwc,
      provenance: { type: "organizacion" },
      lang: "es",
    });
    expect(org.humanLine).toContain("Organización");

    const comm = formatLineageHumanLine({
      parsedApwc,
      provenance: { type: "comunidad" },
      lang: "en",
    });
    expect(comm.humanLine).toContain("Community");

    const apwcOnly = formatLineageHumanLine({
      parsedApwc,
      provenance: null,
      lang: "es",
    });
    expect(apwcOnly.humanLine).toBe("Trazabilidad APWC · v1 · ES vía Docker");
    expect(describeApwcFields(null, "es")).toEqual([]);
  });
});
