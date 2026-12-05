// v0.8.0 E3 (#184/#185): operational CI verification of the signed
// release-manifest.json pipeline.
//   1. The end-to-end check (ephemeral Ed25519 pair, synthetic tarball, real
//      signer + real updater verifier) passes: accept valid, reject tampered.
//   2. The PR workflow actually runs that check.
//   3. The release workflow FAILS its job when the signed asset is missing
//      from the published release (fail-closed, no silent skip).

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runReleaseManifestCiCheck } from "../../scripts/verify-release-manifest-ci.mjs";

const root = join(__dirname, "../..");

describe("E3: release-manifest.json signing pipeline (CI, no production secrets)", () => {
  it("accepts a correctly signed manifest and rejects every tampering variant (fail-closed)", async () => {
    const lines: string[] = [];
    const result = await runReleaseManifestCiCheck({ stdout: (l) => lines.push(l) });
    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
    expect(lines.some((l) => /valid signature \+ matching hashes accepted/.test(l))).toBe(true);
    expect(lines.some((l) => /1-byte-tampered manifest rejected/.test(l))).toBe(true);
    expect(lines.some((l) => /invalid signature rejected/.test(l))).toBe(true);
    expect(lines.some((l) => /untrusted signer DID rejected/.test(l))).toBe(true);
    expect(lines.some((l) => /tampered tarball rejected/.test(l))).toBe(true);
    // v0.9.0: sobre híbrido Ed25519 + ML-DSA-65 (fail-closed en ambas mitades).
    expect(lines.some((l) => /hybrid manifest with tampered Ed25519 half rejected/.test(l))).toBe(true);
    expect(lines.some((l) => /hybrid manifest with tampered ML-DSA-65 half rejected/.test(l))).toBe(true);
    expect(lines.some((l) => /hybrid manifest without its ML-DSA-65 half rejected/.test(l))).toBe(true);
  });

  it("the PR workflow runs the release-manifest CI check", () => {
    const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
    expect(ci).toContain("node scripts/verify-release-manifest-ci.mjs");
  });

  it("the release workflow fails the job when release-manifest.json is missing from the release", () => {
    const workflow = readFileSync(join(root, ".github/workflows/sign-release-manifest.yml"), "utf8");
    // Post-upload verification: query the release assets and exit 1 unless
    // release-manifest.json is attached. Removing this step must fail here.
    expect(workflow).toMatch(/gh release view .* --json assets --jq '\.assets\[\]\.name'/s);
    expect(workflow).toMatch(/grep -qx 'release-manifest\.json'/);
    expect(workflow).toMatch(/release-manifest\.json is missing from release/);
    // and the fail-closed path exits non-zero
    const verificationBlock = workflow.match(/ASSETS="\$\(.+?\)"[\s\S]*?exit 1\s*\n\s*\}/);
    expect(verificationBlock).toBeTruthy();
    expect(verificationBlock!.at(0) ?? "").toContain("::error::");
  });
});
