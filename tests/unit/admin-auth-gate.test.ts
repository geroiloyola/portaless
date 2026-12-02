import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectRecommendedAccessMode,
  inferGitHubPagesRepo,
  probeBackendSession,
  resolveVerifiedAdminSession,
  verifyGitHubRepoWriteAccess,
} from "../../src/lib/admin-auth-gate";

const root = join(__dirname, "../..");

describe("admin-auth-gate pure logic (v0.5.1)", () => {
  it("infers owner/repo/branch for *.github.io hosts and returns null otherwise", () => {
    expect(inferGitHubPagesRepo("geroiloyola.github.io")).toEqual({
      owner: "geroiloyola",
      repo: "geroiloyola.github.io",
      fullRepo: "geroiloyola/geroiloyola.github.io",
      branch: "main",
      isGitHubPagesHost: true,
    });
    expect(inferGitHubPagesRepo("My-Org.github.io")).toEqual({
      owner: "my-org",
      repo: "my-org.github.io",
      fullRepo: "my-org/my-org.github.io",
      branch: "main",
      isGitHubPagesHost: true,
    });
    expect(inferGitHubPagesRepo("example.com")).toBeNull();
    expect(inferGitHubPagesRepo("a.b.github.io")).toBeNull();
    expect(inferGitHubPagesRepo("github.io")).toBeNull();
  });

  it("detects recommended access mode from runtimeData and hostname", () => {
    expect(
      detectRecommendedAccessMode({ hostname: "geroiloyola.github.io", runtimeData: null })
    ).toBe("github");
    expect(
      detectRecommendedAccessMode({ hostname: "example.com", runtimeData: { mode: "github-direct" } })
    ).toBe("github");
    expect(
      detectRecommendedAccessMode({ hostname: "my-site.pages.dev", runtimeData: null })
    ).toBe("cloudflare");
    expect(
      detectRecommendedAccessMode({ hostname: "localhost", runtimeData: null })
    ).toBe("node");
  });

  it("verifyGitHubRepoWriteAccess rejects 401, 404, and permissions.push === false, and accepts permissions.push === true", async () => {
    const res401 = await verifyGitHubRepoWriteAccess({
      repo: "geroiloyola/geroiloyola.github.io",
      token: "bad_token",
      fetchImpl: async () => new Response("Unauthorized", { status: 401 }),
    });
    expect(res401.ok).toBe(false);
    if (!res401.ok) expect(res401.code).toBe("unauthorized");

    const res404 = await verifyGitHubRepoWriteAccess({
      repo: "geroiloyola/missing",
      token: "tok",
      fetchImpl: async () => new Response("Not Found", { status: 404 }),
    });
    expect(res404.ok).toBe(false);
    if (!res404.ok) expect(res404.code).toBe("not_found");

    const resReadOnly = await verifyGitHubRepoWriteAccess({
      repo: "geroiloyola/geroiloyola.github.io",
      token: "readonly_tok",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            full_name: "geroiloyola/geroiloyola.github.io",
            permissions: { pull: true, push: false, admin: false },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        ),
    });
    expect(resReadOnly.ok).toBe(false);
    if (!resReadOnly.ok) expect(resReadOnly.code).toBe("no_write_permission");

    const resWrite = await verifyGitHubRepoWriteAccess({
      repo: "geroiloyola/geroiloyola.github.io",
      token: "write_tok",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            full_name: "geroiloyola/geroiloyola.github.io",
            permissions: { pull: true, push: true, admin: false },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        ),
    });
    expect(resWrite).toEqual({
      ok: true,
      repo: "geroiloyola/geroiloyola.github.io",
      permissions: { push: true, admin: false },
    });
  });

  it("probeBackendSession rejects static github-direct and 401/403, accepts valid node/cloudflare session", async () => {
    const staticProbe = await probeBackendSession({
      mode: "cloudflare",
      fetchImpl: async () =>
        new Response(JSON.stringify({ mode: "github-direct" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    expect(staticProbe.ok).toBe(false);

    const unauthProbe = await probeBackendSession({
      mode: "node",
      fetchImpl: async () => new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401 }),
    });
    expect(unauthProbe.ok).toBe(false);

    const okProbe = await probeBackendSession({
      mode: "node",
      fetchImpl: async () =>
        new Response(JSON.stringify({ id: "admin-1", role: "admin" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    expect(okProbe).toEqual({ ok: true, id: "admin-1", role: "admin" });
  });

  it("resolveVerifiedAdminSession stays locked on static mode without PAT and unlocks on node session", async () => {
    const locked = await resolveVerifiedAdminSession({
      runtimeData: { mode: "github-direct" },
      hostname: "geroiloyola.github.io",
      githubSession: null,
    });
    expect(locked).toBeNull();

    const nodeSession = await resolveVerifiedAdminSession({
      runtimeData: { id: "u1", role: "admin" },
      hostname: "localhost",
      githubSession: null,
    });
    expect(nodeSession).toEqual({ kind: "node", id: "u1", role: "admin" });

    const cfSession = await resolveVerifiedAdminSession({
      runtimeData: { id: "u1", role: "editor" },
      hostname: "my-site.pages.dev",
      githubSession: null,
    });
    expect(cfSession).toEqual({ kind: "cloudflare", id: "u1", role: "editor" });
  });

  it("AdminAuthGate.astro, WizardSessionBanner.astro, and wizard step-2 follow CSP A-07 and gate all 6 admin surfaces", () => {
    const gateSrc = readFileSync(join(root, "src/components/AdminAuthGate.astro"), "utf8");
    const wizBannerSrc = readFileSync(join(root, "src/components/WizardSessionBanner.astro"), "utf8");
    const wiz1Src = readFileSync(
      join(root, "src/pages/admin/wizard/step-1-intent.astro"),
      "utf8"
    );
    const wiz2Src = readFileSync(
      join(root, "src/pages/admin/wizard/step-2-infrastructure.astro"),
      "utf8"
    );
    const gateCss = readFileSync(join(root, "src/styles/admin/gate.css"), "utf8");
    expect(gateSrc).toContain('import "../styles/admin/gate.css"');
    expect(gateCss).toContain(".ag-shell [hidden]");
    expect(gateCss).toContain("display: none !important;");
    expect(wiz1Src).toContain("<WizardSessionBanner />");
    expect(wiz2Src).toContain("<WizardSessionBanner />");

    for (const src of [gateSrc, wizBannerSrc, wiz1Src, wiz2Src]) {
      expect(src).not.toContain("innerHTML");
      expect(src).not.toMatch(/\son[a-z]+\s*=/i);
    }

    for (const rel of [
      "src/pages/admin/index.astro",
      "src/pages/admin/editor.astro",
      "src/pages/admin/publications.astro",
      "src/pages/admin/appearance.astro",
      "src/pages/admin/plugins.astro",
      "src/pages/admin/updates.astro",
    ]) {
      const pageSrc = readFileSync(join(root, rel), "utf8");
      expect(pageSrc).toContain("<AdminAuthGate>");
      expect(pageSrc).toContain("</AdminAuthGate>");
    }
  });
});
