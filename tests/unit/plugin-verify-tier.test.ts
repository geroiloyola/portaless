// v2.3.8: promoción de effectiveTier a "official" en POST /admin/api/plugins/verify.
//
// verifyPluginSignature se mockea a nivel de módulo para poder emitir un
// resultado v2 ok con el publisherDid de una raíz oficial (no hay clave
// privada de DID-C/DID-B en el repo, por diseño). La verificación criptográfica
// real de sobres v2 está cubierta en plugin-trust-v2.test.ts; aquí se prueba
// la MAPA result -> effectiveTier del endpoint:
//   ok + DID oficial     -> "official"
//   ok + DID de terceros -> "verified"
//   fallo                -> "invalid"

import { describe, expect, it, vi, beforeEach } from "vitest";

const mockVerifyPluginSignature = vi.fn();

vi.mock("../../src/lib/plugin-trust", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/plugin-trust")>();
  return {
    ...actual,
    verifyPluginSignature: (...args: unknown[]) => mockVerifyPluginSignature(...args),
  };
});

import { onRequestPost, computeEffectiveTier } from "../../functions/admin/api/plugins/verify.js";
import { OFFICIAL_APPLINS_ROOT, OFFICIAL_PLUGIN_SIGNING_DIDS } from "../../src/lib/trust-roots.mjs";
import { PLUGIN_SIGNATURE_V2_SCHEMA, getTrustBadgeMeta } from "../../src/lib/plugin-trust";

function verifyEndpointRequest(body: unknown) {
  return onRequestPost({
    request: new Request("https://node.example/admin/api/plugins/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    data: { user: { username: "admin", role: "admin" } },
  } as never);
}

function v2OkResult(publisherDid: string) {
  return {
    ok: true,
    reason: "ok",
    trustTier: "verified_v2_hybrid",
    schema: PLUGIN_SIGNATURE_V2_SCHEMA,
    alg: "ed25519+ml-dsa-65",
    kid: `${publisherDid}#hybrid-1`,
    publisherDid,
    pluginId: "demo-plugin",
    version: "1.0.0",
  };
}

const ENVELOPE = { schema: PLUGIN_SIGNATURE_V2_SCHEMA, signatures: { ed25519: "aa", mlDsa65: "bb" } };

describe("v2.3.8: effectiveTier official vs verified en POST /admin/api/plugins/verify", () => {
  beforeEach(() => {
    mockVerifyPluginSignature.mockReset();
  });

  it("la raíz oficial de Applins está en OFFICIAL_PLUGIN_SIGNING_DIDS (SSOT)", () => {
    expect(OFFICIAL_PLUGIN_SIGNING_DIDS).toContain(OFFICIAL_APPLINS_ROOT.publisherDid);
  });

  it("firma v2 válida de la raíz oficial -> effectiveTier official", async () => {
    mockVerifyPluginSignature.mockResolvedValue(v2OkResult(OFFICIAL_APPLINS_ROOT.publisherDid));
    const res = await verifyEndpointRequest({ signatureEnvelope: ENVELOPE });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.result.valid).toBe(true);
    expect(body.result.effectiveTier).toBe("official");
    expect(body.badge).toEqual(getTrustBadgeMeta("official"));
  });

  it("firma v2 válida de un tercero -> effectiveTier verified (no official)", async () => {
    const thirdPartyDid = "did:key:z6MkTh1rdPartyPublisherNotInRoots111";
    expect(OFFICIAL_PLUGIN_SIGNING_DIDS).not.toContain(thirdPartyDid);
    mockVerifyPluginSignature.mockResolvedValue(v2OkResult(thirdPartyDid));
    const res = await verifyEndpointRequest({ signatureEnvelope: ENVELOPE });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.result.effectiveTier).toBe("verified");
    expect(body.badge).toEqual(getTrustBadgeMeta("verified"));
  });

  it("fallo de verificación -> effectiveTier invalid", async () => {
    mockVerifyPluginSignature.mockResolvedValue({
      ok: false,
      reason: "invalid_ed25519_signature",
      trustTier: "untrusted",
      publisherDid: OFFICIAL_APPLINS_ROOT.publisherDid,
    });
    const res = await verifyEndpointRequest({ signatureEnvelope: ENVELOPE });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.result.effectiveTier).toBe("invalid");
  });

  it("computeEffectiveTier: matriz completa del mapeo", () => {
    expect(computeEffectiveTier({ ok: true, publisherDid: OFFICIAL_APPLINS_ROOT.publisherDid })).toBe("official");
    expect(computeEffectiveTier({ ok: true, publisherDid: OFFICIAL_PLUGIN_SIGNING_DIDS[0] })).toBe("official");
    expect(computeEffectiveTier({ ok: true, publisherDid: "did:key:z6MkTerceros" })).toBe("verified");
    expect(computeEffectiveTier({ ok: true })).toBe("verified");
    expect(computeEffectiveTier({ ok: false, publisherDid: OFFICIAL_APPLINS_ROOT.publisherDid })).toBe("invalid");
    expect(computeEffectiveTier(null)).toBe("invalid");
    expect(computeEffectiveTier(undefined)).toBe("invalid");
  });
});
