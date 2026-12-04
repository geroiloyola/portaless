import { describe, expect, it } from "vitest";
import {
  parseFrontmatterDocument,
  serializeFrontmatterDocument,
  updateFrontmatterFields,
} from "../../src/lib/admin/frontmatter";

describe("frontmatter round-trip (v0.5.0 nested provenance + unknown fields)", () => {
  const samplePost = [
    "---",
    'title: "Nota con procedencia"',
    "pubDate: 2026-12-01",
    'customOrderKey: "conservame"',
    "draft: false",
    "flairs:",
    '  - "apw"',
    '  - "editorial"',
    "provenance:",
    '  type: "revisada"',
    "  dids:",
    '    - "did:apw:example.org"',
    '  agentName: "Claude"',
    '  agentRuntime: "urn:apw:agent:anthropic:claude-code:opus:high"',
    '  generatedAt: "2026-12-01T10:00:00Z"',
    "  display: true",
    "certification:",
    "  certified: true",
    "  scoreOutOf10: 9.4",
    "  distinctIssuers: 4",
    "---",
    "",
    "Cuerpo original en Markdown.",
  ].join("\n");

  it("parses nested provenance, multiline arrays, unknown fields, and preserves key order", () => {
    const doc = parseFrontmatterDocument(samplePost);
    expect(doc.hasFrontmatter).toBe(true);
    expect(doc.order).toEqual([
      "title",
      "pubDate",
      "customOrderKey",
      "draft",
      "flairs",
      "provenance",
      "certification",
    ]);
    expect(doc.fields.customOrderKey).toBe("conservame");
    expect(doc.fields.flairs).toEqual(["apw", "editorial"]);
    expect(doc.fields.provenance).toEqual({
      type: "revisada",
      dids: ["did:apw:example.org"],
      agentName: "Claude",
      agentRuntime: "urn:apw:agent:anthropic:claude-code:opus:high",
      generatedAt: "2026-12-01T10:00:00Z",
      display: true,
    });
    expect(doc.fields.certification).toEqual({
      certified: true,
      scoreOutOf10: 9.4,
      distinctIssuers: 4,
    });
    expect(doc.body).toBe("Cuerpo original en Markdown.");
  });

  it("updates nested provenance without flat keys and without losing unknown fields or key order", () => {
    const updated = updateFrontmatterFields(
      samplePost,
      {
        title: "Nota revisada",
        provenance: {
          type: "revisada",
          display: false,
          reviewedAt: "2026-12-02T12:00:00.000Z",
        },
        publishAt: "2026-12-10T09:00:00.000Z",
      },
      "Nuevo cuerpo."
    );

    // Must NOT contain flat parallel provenance keys
    expect(updated).not.toMatch(/^provenanceDisplay:/m);
    expect(updated).not.toMatch(/^provenance:\s*revisada/m);

    const reparsed = parseFrontmatterDocument(updated);
    expect(reparsed.order.slice(0, 7)).toEqual([
      "title",
      "pubDate",
      "customOrderKey",
      "draft",
      "flairs",
      "provenance",
      "certification",
    ]);
    expect(reparsed.fields.customOrderKey).toBe("conservame");
    expect(reparsed.fields.certification).toEqual({
      certified: true,
      scoreOutOf10: 9.4,
      distinctIssuers: 4,
    });
    expect(reparsed.fields.provenance).toEqual({
      type: "revisada",
      dids: ["did:apw:example.org"],
      agentName: "Claude",
      agentRuntime: "urn:apw:agent:anthropic:claude-code:opus:high",
      generatedAt: "2026-12-01T10:00:00Z",
      display: false,
      reviewedAt: "2026-12-02T12:00:00.000Z",
    });
    expect(reparsed.fields.publishAt).toBe("2026-12-10T09:00:00.000Z");
    expect(reparsed.body).toBe("Nuevo cuerpo.");
  });

  it("handles documents without frontmatter and removes null/undefined patched keys", () => {
    const plain = parseFrontmatterDocument("Solo texto plano.");
    expect(plain.hasFrontmatter).toBe(false);
    expect(plain.body).toBe("Solo texto plano.");

    const serialized = serializeFrontmatterDocument({
      hasFrontmatter: true,
      order: ["title", "lang"],
      fields: { title: 'Con "comillas"', lang: "es", extra: ["a, b", "c"] },
      body: "Hola",
    });
    const back = parseFrontmatterDocument(serialized);
    expect(back.fields.title).toBe('Con "comillas"');
    expect(back.fields.extra).toEqual(["a, b", "c"]);

    const stripped = updateFrontmatterFields(serialized, { extra: null });
    expect(parseFrontmatterDocument(stripped).fields.extra).toBeUndefined();
  });

  it("round-trips nested apwc lineage alongside v0.5.0 provenance without losing unknown keys", () => {
    const updated = updateFrontmatterFields(
      samplePost,
      {
        apwc: {
          code: "AW1111111113GHPBESGD1",
          subjectDid: "did:apw:example.org:publications:nota:v2",
          version: 2,
          parentApwc: "AW1111111112GHPBESGD1",
          contentHash: "sha256:0000000000000000",
        },
      },
      "Cuerpo actualizado v2."
    );

    const reparsed = parseFrontmatterDocument(updated);
    expect(reparsed.fields.customOrderKey).toBe("conservame");
    expect(reparsed.fields.provenance).toEqual({
      type: "revisada",
      dids: ["did:apw:example.org"],
      agentName: "Claude",
      agentRuntime: "urn:apw:agent:anthropic:claude-code:opus:high",
      generatedAt: "2026-12-01T10:00:00Z",
      display: true,
    });
    expect(reparsed.fields.apwc).toEqual({
      code: "AW1111111113GHPBESGD1",
      subjectDid: "did:apw:example.org:publications:nota:v2",
      version: 2,
      parentApwc: "AW1111111112GHPBESGD1",
      contentHash: "sha256:0000000000000000",
    });
    expect(reparsed.body).toBe("Cuerpo actualizado v2.");
  });

  it("enforces canonical status <-> draft synchronization (v0.7.1 regression)", () => {
    const draftDoc = [
      "---",
      'title: "Borrador en produccion"',
      "pubDate: 2026-12-01",
      "draft: true",
      "---",
      "",
      "Contenido del borrador.",
    ].join("\n");

    const published = updateFrontmatterFields(draftDoc, { status: "published" });
    expect(published).toMatch(/^draft:\s*false$/m);
    expect(published).not.toMatch(/^draft:\s*true$/m);
    expect(parseFrontmatterDocument(published).fields.draft).toBe(false);

    const backToDraft = updateFrontmatterFields(published, { status: "draft" });
    expect(backToDraft).toMatch(/^draft:\s*true$/m);
    expect(backToDraft).not.toMatch(/^draft:\s*false$/m);
    expect(parseFrontmatterDocument(backToDraft).fields.draft).toBe(true);

    const scheduled = updateFrontmatterFields(backToDraft, {
      status: "scheduled",
      publishAt: "2026-12-31T10:00:00.000Z",
    });
    expect(scheduled).toMatch(/^draft:\s*false$/m);
    expect(parseFrontmatterDocument(scheduled).fields.publishAt).toBe("2026-12-31T10:00:00.000Z");
  });

  it("strips residual agentRuntime, agentName, and generatedAt when provenance.type becomes manual", async () => {
    const { toFrontmatterProvenance, normalizeProvenanceUiState } = await import(
      "../../src/lib/admin/provenance-ui"
    );

    const manualFromUi = toFrontmatterProvenance(
      normalizeProvenanceUiState({
        type: "manual",
        agentName: "Claude",
        agentRuntime: "urn:apw:agent:anthropic:claude-code:opus:high",
        generatedAt: "2026-12-01T10:00:00Z",
        display: true,
      })
    );
    expect(manualFromUi.agentName).toBeUndefined();
    expect(manualFromUi.agentRuntime).toBeUndefined();
    expect(manualFromUi.generatedAt).toBeUndefined();

    const switched = updateFrontmatterFields(samplePost, {
      provenance: { type: "manual", display: true },
    });
    const reparsed = parseFrontmatterDocument(switched);
    expect(reparsed.fields.provenance).toEqual({
      type: "manual",
      dids: ["did:apw:example.org"],
      display: true,
    });
    expect(switched).not.toContain("agentRuntime");
    expect(switched).not.toContain("generatedAt");
  });

  it("round-trips v0.7.5 provenance fields (mixed, publisher, agents[], svri) without losing v0.5.0 fields", async () => {
    const updated = updateFrontmatterFields(samplePost, {
      provenance: {
        type: "mixed",
        publisher: "@geroiloyola",
        agents: [
          {
            provider: "Google",
            model: "Gemini 4 Neon Medium",
            role: "assisted",
          },
          {
            provider: "Anthropic",
            model: "Sonnet 5.5",
            role: "assisted",
          },
        ],
        svri: "confiable",
      },
    });

    const reparsed = parseFrontmatterDocument(updated);
    expect(reparsed.fields.provenance).toEqual({
      type: "mixed",
      dids: ["did:apw:example.org"],
      agentName: "Claude",
      agentRuntime: "urn:apw:agent:anthropic:claude-code:opus:high",
      generatedAt: "2026-12-01T10:00:00Z",
      display: true,
      publisher: "@geroiloyola",
      agents: [
        {
          provider: "Google",
          model: "Gemini 4 Neon Medium",
          role: "assisted",
        },
        {
          provider: "Anthropic",
          model: "Sonnet 5.5",
          role: "assisted",
        },
      ],
      svri: "confiable",
    });

    // Switching to manual strips agents[] as well
    const backToManual = updateFrontmatterFields(updated, {
      provenance: { type: "manual" },
    });
    const manualParsed = parseFrontmatterDocument(backToManual);
    expect((manualParsed.fields.provenance as Record<string, unknown>).agents).toBeUndefined();
    expect((manualParsed.fields.provenance as Record<string, unknown>).svri).toBe("confiable");
    expect((manualParsed.fields.provenance as Record<string, unknown>).publisher).toBe("@geroiloyola");

    const { toFrontmatterProvenance, normalizeProvenanceUiState } = await import(
      "../../src/lib/admin/provenance-ui"
    );
    const uiProv = toFrontmatterProvenance(
      normalizeProvenanceUiState({ type: "manual", publisher: "@geroiloyola", display: true })
    );
    expect(uiProv.publisher).toBe("@geroiloyola");
  });
});

