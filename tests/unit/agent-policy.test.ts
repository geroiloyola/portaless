import { describe, expect, it } from "vitest";
import {
  AGENT_POLICY_SCHEMA,
  AGENTS_MD_BLOCK_END,
  AGENTS_MD_BLOCK_START,
  createDefaultAgentPolicy,
  detectSecretPattern,
  evolveAgentPolicy,
  mergeAgentsMdPolicy,
  renderAgentsMdBlock,
  serializeAgentPolicyJson,
  validateAgentPolicy,
} from "../../src/lib/agent-policy";
import { APWC_EPOCH_SECONDS, parseApwc } from "../../src/lib/apwc";

const FIXED_TS = APWC_EPOCH_SECONDS + 31_536_000;

describe("Agent Policy engine (VA7) & APWC entity 'agent_policy'", () => {
  it("creates safe defaults with writeMode 'pr-only' and critical forbiddenPaths", () => {
    const policy = createDefaultAgentPolicy();
    expect(policy.schema).toBe(AGENT_POLICY_SCHEMA);
    expect(policy.writeMode).toBe("pr-only");
    expect(policy.forbiddenPaths).toContain("core-manifest.json");
    expect(policy.forbiddenPaths).toContain(".github/workflows/**");
    expect(policy.forbiddenPaths).toContain("src/lib/**");
    expect(policy.forbiddenPaths).toContain("functions/**");
    expect(policy.forbiddenPaths).toContain("public/.well-known/did.json");
    expect(policy.forbiddenPaths).toContain(".env*");
    expect(policy.provenanceRules.requireProvenance).toBe(true);
    expect(policy.provenanceRules.requireAgentRuntime).toBe(true);
    expect(policy.provenanceRules.requireApwcLineage).toBe(true);

    const validated = validateAgentPolicy(policy);
    expect(validated.ok).toBe(true);
  });

  it("defensively detects and rejects secret/token patterns in instructions and lists", () => {
    // Dynamically constructed dummy strings to avoid triggering static secret scanners
    const fakeGhPat = ["github", "pat", "11ABCDEF1234567890"].join("_");
    const fakeSk = ["sk", "proj", "abcdef1234567890"].join("-");
    const fakePem = `-----BEGIN ${"RSA PRIVATE"} KEY-----`;

    expect(detectSecretPattern("Texto editorial limpio")).toBeNull();
    expect(detectSecretPattern(fakeGhPat)).toContain("github_pat_");
    expect(detectSecretPattern(fakeSk)).toContain("sk-");
    expect(detectSecretPattern(fakePem)).toContain("PEM");

    const base = createDefaultAgentPolicy();
    const res1 = validateAgentPolicy({ ...base, customInstructions: `Usa ${fakeGhPat}` });
    expect(res1.ok).toBe(false);
    if (!res1.ok) expect(res1.errors[0]).toContain("secreto");

    const res2 = validateAgentPolicy({ ...base, allowedPaths: [`posts/${fakeSk}`] });
    expect(res2.ok).toBe(false);

    const res3 = validateAgentPolicy({ ...base, agentAllowlist: [fakePem] });
    expect(res3.ok).toBe(false);
  });

  it("v0.13.0: detecta el formato nuevo ghs_ con separadores `_` (~520 chars)", () => {
    // Construido en runtime para no disparar los escaneres estaticos de secretos.
    const fakeGhs = ["ghs", "1a2b3c4d5e6f", "A1B2C3D4E5F6", "0a1b2c3d4e5f"].join("_");
    expect(fakeGhs).toMatch(/^ghs_/);
    expect(detectSecretPattern(fakeGhs)).toContain("GitHub Token");
    // El charset con `_` tambien cubre los formatos clasicos sin guion bajo.
    expect(detectSecretPattern(["ghp", "abcdef1234567890"].join("_"))).toContain("GitHub Token");
    // y el token completo con separadores internos se detecta entero, no truncado.
    const longGhs = [`ghs_${"a".repeat(36)}`, ...Array(10).fill("B".repeat(36))].join("_");
    expect(detectSecretPattern(longGhs)).toContain("GitHub Token");
    expect(detectSecretPattern("texto con ghs_ pero sin token")).toBeNull();
  });

  it("rejects malformed policy objects, invalid writeMode, invalid schema, and oversized instructions", () => {
    expect(validateAgentPolicy(null).ok).toBe(false);
    expect(validateAgentPolicy([]).ok).toBe(false);

    const base = createDefaultAgentPolicy();
    expect(validateAgentPolicy({ ...base, schema: "other/v1" }).ok).toBe(false);
    expect(validateAgentPolicy({ ...base, writeMode: "sudo-all" }).ok).toBe(false);
    expect(validateAgentPolicy({ ...base, customInstructions: "x".repeat(2001) }).ok).toBe(false);
  });

  it("merges managed block into AGENTS.md preserving handwritten text and remaining idempotent", () => {
    const policyV1 = createDefaultAgentPolicy();
    policyV1.customInstructions = "Mantén el tono sobrio en español.";

    // 1. No existing file -> creates clean AGENTS.md
    const fresh = mergeAgentsMdPolicy(null, policyV1);
    expect(fresh).toContain("# AGENTS.md");
    expect(fresh).toContain(AGENTS_MD_BLOCK_START);
    expect(fresh).toContain(AGENTS_MD_BLOCK_END);

    // 2. Existing handwritten file without markers -> appends cleanly at end
    const handwritten = "# Mis instrucciones manuales\n\nNo borrar este párrafo.\n";
    const merged1 = mergeAgentsMdPolicy(handwritten, policyV1);
    expect(merged1.startsWith("# Mis instrucciones manuales\n\nNo borrar este párrafo.")).toBe(true);
    expect(merged1).toContain("Mantén el tono sobrio en español.");

    // 3. Updating policy replaces ONLY the managed block and preserves surrounding text
    const withTrailing = `${merged1}\n## Notas finales a mano\nConservar intacto.\n`;
    const policyV2 = {
      ...policyV1,
      writeMode: "drafts-only" as const,
      agentAllowlist: ["claude-code"],
      agentDenylist: ["bad-bot"],
      customInstructions: "Solo borradores revisables.",
    };
    const merged2 = mergeAgentsMdPolicy(withTrailing, policyV2);
    expect(merged2).toContain("# Mis instrucciones manuales");
    expect(merged2).toContain("No borrar este párrafo.");
    expect(merged2).toContain("## Notas finales a mano");
    expect(merged2).toContain("Conservar intacto.");
    expect(merged2).toContain("Solo borradores revisables.");
    expect(merged2).not.toContain("Mantén el tono sobrio en español.");
    expect(merged2).toContain("claude-code");
    expect(merged2).toContain("bad-bot");

    // 4. Idempotent when merged again with same policy
    const merged3 = mergeAgentsMdPolicy(merged2, policyV2);
    expect(merged3).toBe(merged2);
    expect(renderAgentsMdBlock(policyV2)).toContain("`drafts-only`");
  });

  it("evolves policy with APWC entityCode 'AP' (v1 -> idempotent -> v2 with parentApwc)", async () => {
    const def = createDefaultAgentPolicy();
    const draft1 = {
      writeMode: def.writeMode,
      allowedPaths: def.allowedPaths,
      forbiddenPaths: def.forbiddenPaths,
      provenanceRules: def.provenanceRules,
      agentAllowlist: def.agentAllowlist,
      agentDenylist: def.agentDenylist,
      customInstructions: "Regla inicial.",
    };

    const v1 = await evolveAgentPolicy(null, draft1, {
      host: "github_pages",
      channel: "github_direct",
      domain: "geroiloyola.github.io",
      scope: "ES",
      customTimestamp: FIXED_TS,
    });
    expect(v1.apwc).toBeDefined();
    expect(v1.apwc!.version).toBe(1);
    const parsedV1 = await parseApwc(v1.apwc!.code);
    expect(parsedV1.entity).toBe("agent_policy");
    expect(parsedV1.entityCode).toBe("AP");
    expect(parsedV1.version).toBe(1);

    // Idempotent when nothing changes
    const v1Again = await evolveAgentPolicy(v1, draft1, {
      host: "github_pages",
      channel: "github_direct",
      domain: "geroiloyola.github.io",
      scope: "ES",
      customTimestamp: FIXED_TS + 60,
    });
    expect(v1Again.apwc).toEqual(v1.apwc);
    expect(v1Again.updatedAt).toBe(v1.updatedAt);

    // Mutate a rule -> evolves to v2 with parentApwc
    const v2 = await evolveAgentPolicy(
      v1,
      { ...draft1, writeMode: "drafts-only" },
      {
        host: "github_pages",
        channel: "github_direct",
        domain: "geroiloyola.github.io",
        scope: "ES",
        customTimestamp: FIXED_TS + 120,
      }
    );
    expect(v2.apwc!.version).toBe(2);
    expect(v2.apwc!.parentApwc).toBe(v1.apwc!.code);
    expect(v2.apwc!.code).not.toBe(v1.apwc!.code);
    expect((await parseApwc(v2.apwc!.code)).entityCode).toBe("AP");

    const json = serializeAgentPolicyJson(v2);
    expect(JSON.parse(json).apwc.parentApwc).toBe(v1.apwc!.code);
    expect(validateAgentPolicy(JSON.parse(json)).ok).toBe(true);
  });

  it("allows policy manifest and AGENTS.md in GitHub Direct allowlist while rejecting sensitive files", async () => {
    const { validateAllowedRepoPath } = await import("../../src/lib/github-direct-commit");
    expect(validateAllowedRepoPath("public/.well-known/portaless-agent-policy.json", "starter")).toBe(
      "public/.well-known/portaless-agent-policy.json"
    );
    expect(validateAllowedRepoPath("AGENTS.md", "starter")).toBe("AGENTS.md");
    expect(validateAllowedRepoPath(".github/workflows/ci.yml", "starter")).toBeNull();
    expect(validateAllowedRepoPath("package.json", "starter")).toBeNull();
  });
});
