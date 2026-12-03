import { describe, expect, it } from "vitest";
import {
  markAsReviewed,
  normalizeProvenanceUiState,
  requiresAutoPublishConfirmation,
  setProvenanceDisplay,
  toFrontmatterProvenance,
} from "../../src/lib/admin/provenance-ui";
import {
  buildCommitMessage,
  ensureProvenanceTrailer,
} from "../../src/lib/admin/commit-message";
import {
  commitTextFile,
  GitHubConflictError,
  utf8ToBase64,
} from "../../src/lib/github-direct-commit";

describe("provenance-ui, commit-message & GitHubConflictError", () => {
  it("normalizes provenance defaults and enforces explicit confirmation for auto publish", () => {
    const def = normalizeProvenanceUiState(null);
    expect(def).toEqual({ type: "manual", dids: [], display: true });
    expect(requiresAutoPublishConfirmation(def, "published")).toBe(false);

    const autoState = normalizeProvenanceUiState({
      type: "auto",
      dids: ["did:apw:node.example"],
      agentName: "Claude",
      agentRuntime: "urn:apw:agent:anthropic:claude:opus:high",
      generatedAt: "2026-12-01T10:00:00Z",
    });
    expect(requiresAutoPublishConfirmation(autoState, "draft")).toBe(false);
    expect(requiresAutoPublishConfirmation(autoState, "published")).toBe(true);
  });

  it("marks auto content as revisada with reviewedAt while preserving metadata", () => {
    const autoState = normalizeProvenanceUiState({
      type: "auto",
      dids: ["did:apw:node.example"],
      agentName: "Claude",
      generatedAt: "2026-12-01T10:00:00Z",
    });
    const fixedDate = new Date("2026-12-02T15:30:00.000Z");
    const reviewed = markAsReviewed(autoState, "did:apw:geroi", fixedDate);

    expect(reviewed.type).toBe("revisada");
    expect(reviewed.reviewedAt).toBe("2026-12-02T15:30:00.000Z");
    expect(reviewed.reviewedBy).toBe("did:apw:geroi");
    expect(reviewed.agentName).toBe("Claude");
    expect(requiresAutoPublishConfirmation(reviewed, "published")).toBe(false);

    // Opt-out display: false preserves all metadata
    const hidden = setProvenanceDisplay(reviewed, false);
    const fm = toFrontmatterProvenance(hidden);
    expect(fm.display).toBe(false);
    expect(fm.type).toBe("revisada");
    expect(fm.agentName).toBe("Claude");
    expect(fm.reviewedBy).toBe("did:apw:geroi");
    expect(fm.reviewedAt).toBe("2026-12-02T15:30:00.000Z");
    expect(fm.dids).toEqual(["did:apw:node.example"]);
  });

  it("builds conventional commit message with Portaless-Provenance trailer", () => {
    const msg = buildCommitMessage({
      scope: "publications",
      action: "update",
      title: "Guía APW",
      slug: "guia-apw",
      provenanceType: "revisada",
    });
    expect(msg).toContain("content(publications): actualiza «Guía APW» [provenance: revisada]");
    expect(msg).toContain("Portaless-Provenance: revisada");

    const edited = ensureProvenanceTrailer("mi mensaje custom", "auto");
    expect(edited).toBe("mi mensaje custom\n\nPortaless-Provenance: auto");

    const replaced = ensureProvenanceTrailer(
      "custom\n\nPortaless-Provenance: manual",
      "revisada"
    );
    expect(replaced).toBe("custom\n\nPortaless-Provenance: revisada");
  });

  it("throws typed GitHubConflictError with remoteSha and remoteText on 409", async () => {
    const remoteBody = "---\ntitle: \"Remoto\"\n---\nTexto remoto";
    const mockFetch: typeof fetch = async (_url, init) => {
      if (init?.method === "PUT") {
        return new Response(JSON.stringify({ message: "sha does not match" }), {
          status: 409,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          sha: "remote-sha-999",
          content: utf8ToBase64(remoteBody),
          encoding: "base64",
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };

    let caught: unknown = null;
    try {
      await commitTextFile(
        { repo: "owner/repo", branch: "main", profile: "starter", token: "tok" },
        "site-profiles/starter/posts/mi-nota.md",
        "local",
        "msg",
        "stale-sha-111",
        mockFetch
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(GitHubConflictError);
    const conflict = caught as GitHubConflictError;
    expect(conflict.status).toBe(409);
    expect(conflict.path).toBe("site-profiles/starter/posts/mi-nota.md");
    expect(conflict.remoteSha).toBe("remote-sha-999");
    expect(conflict.remoteText).toBe(remoteBody);
  });
});
