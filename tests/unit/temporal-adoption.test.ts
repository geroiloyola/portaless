// Adaptacion opt-in del perfil temporal v0.2 (verared 0.2.0) en portaless:
// helpers compartidos (_shared/temporal.js), endpoint publico
// /trust/images/verify (rama temporal opt-in) y endpoint admin
// temporal-snapshots. Fixtures estaticos generados offline (JWS firmado,
// recibo GST v2 Ed25519+ML-DSA-65, ancla gusroughtime-001).
//
// Controles negativos obligatorios: sealed NO satisface require:"anchored"
// (ANCHOR_REQUIRED), ancla invalida NUNCA se ignora (ni bajo require:"sealed"),
// contentHash "not_checked" jamas afirma bytesVerified, y el artefacto
// alterado falla con EVENT_HASH_MISMATCH.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import {
  attachImageTemporalSidecarFromWire,
  sealUsageLogSnapshotFromWire,
  verifyImageTemporalBundle,
  verifyUsageLogSnapshotTemporal,
} from "../../functions/_shared/temporal.js";

const here = dirname(fileURLToPath(import.meta.url));
const imageFixture = JSON.parse(readFileSync(join(here, "..", "fixtures", "temporal", "image-bundle.json"), "utf8"));
const ledgerFixture = JSON.parse(readFileSync(join(here, "..", "fixtures", "temporal", "ledger-bundle.json"), "utf8"));

const clone = (v: unknown) => JSON.parse(JSON.stringify(v));
const b64ToBytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

describe("temporal v0.2 — helpers compartidos (imagen)", () => {
  it("JWS valido + ancla valida + contentHash match → anchored y bytesVerified", async () => {
    const t = await verifyImageTemporalBundle(imageFixture.temporal, imageFixture.imageSidecar.jws, "match");
    expect(t.ok).toBe(true);
    expect(t.result.verdict).toBe("anchored");
    expect(t.result.accepted).toBe(true);
    expect(t.result.overall_trusted).toBe(true);
    expect(t.result.clock_state).toBe("VERIFIED");
    expect(t.bytesVerified).toBe(true);
  });

  it("contentHash 'not_checked' NUNCA afirma verificacion de bytes", async () => {
    const t = await verifyImageTemporalBundle(imageFixture.temporal, imageFixture.imageSidecar.jws, "not_checked");
    expect(t.ok).toBe(true);
    expect(t.result.verdict).toBe("anchored");
    expect(t.bytesVerified).toBe(false);
  });

  it("JWS alterado → EVENT_HASH_MISMATCH fail-closed", async () => {
    const t = await verifyImageTemporalBundle(imageFixture.temporal, imageFixture.imageSidecar.jws + "x", "match");
    expect(t.ok).toBe(true);
    expect(t.result.code).toBe("EVENT_HASH_MISMATCH");
    expect(t.result.accepted).toBe(false);
    expect(t.result.overall_trusted).toBe(false);
  });

  it("require:'anchored' sin ancla → ANCHOR_REQUIRED, sin degradacion silenciosa", async () => {
    const bundle = clone(imageFixture.temporal);
    delete bundle.anchorProofBase64;
    const t = await verifyImageTemporalBundle(bundle, imageFixture.imageSidecar.jws, "match");
    expect(t.result.code).toBe("ANCHOR_REQUIRED");
    expect(t.result.accepted).toBe(false);
    expect(t.result.verdict).toBe("sealed");
  });

  it("sealed bajo require:'sealed' sin ancla: accepted pero overall_trusted false", async () => {
    const bundle = clone(imageFixture.temporal);
    delete bundle.anchorProofBase64;
    bundle.policy.require = "sealed";
    bundle.policyRequire = "sealed";
    const t = await verifyImageTemporalBundle(bundle, imageFixture.imageSidecar.jws, "match");
    expect(t.result.verdict).toBe("sealed");
    expect(t.result.accepted).toBe(true);
    expect(t.result.overall_trusted).toBe(false);
    expect(t.result.clock_state).toBe("UNKNOWN");
  });

  it("ancla invalida NUNCA se ignora, ni siquiera bajo require:'sealed'", async () => {
    const bundle = clone(imageFixture.temporal);
    bundle.policy.require = "sealed";
    const bytes = b64ToBytes(bundle.anchorProofBase64);
    bytes[bytes.length - 1] ^= 0xff;
    bundle.anchorProofBase64 = btoa(String.fromCharCode(...bytes));
    const t = await verifyImageTemporalBundle(bundle, imageFixture.imageSidecar.jws, "match");
    expect(t.result.accepted).toBe(false);
    expect(t.result.overall_trusted).toBe(false);
    expect(["INVALID_ANCHOR", "NONCE_MISMATCH", "WITNESS_NOT_TRUSTED"]).toContain(t.result.code);
  });

  it("bundle temporal malformado → error estructurado (nunca lanza)", async () => {
    const t = await verifyImageTemporalBundle({ nope: true }, imageFixture.imageSidecar.jws, "match");
    expect(t).toEqual({ ok: false, error: "invalid_temporal_bundle" });
  });

  it("attachImageTemporalSidecarFromWire: sidecar externo, subject = siteDid, sin gst receipt → 400-lanzable", async () => {
    const sidecar = await attachImageTemporalSidecarFromWire(imageFixture.imageSidecar, {
      gstReceiptBase64: imageFixture.temporal.gstReceiptBase64,
      policyRequire: "anchored",
      issuedAt: "2026-05-23T07:09:53.000Z",
    });
    expect(sidecar.subject).toBe(imageFixture.siteDid);
    expect(sidecar.bindingProfile).toBe("gst-v2-jcs-sha256/1");
    expect(sidecar.witnessProfile).toBe("gusroughtime-001");
    expect(imageFixture.imageSidecar.payload).not.toHaveProperty("anchor");
    await expect(attachImageTemporalSidecarFromWire(imageFixture.imageSidecar, {})).rejects.toThrow(/gstReceiptBase64/);
  });
});

describe("temporal v0.2 — snapshots finalizados del ledger", () => {
  it("sella y verifica un snapshot finalizado → anchored", async () => {
    const sidecar = await sealUsageLogSnapshotFromWire(ledgerFixture.log, ledgerFixture.siteDid, {
      gstReceiptBase64: ledgerFixture.temporal.gstReceiptBase64,
      policyRequire: "anchored",
      issuedAt: "2026-05-23T07:09:53.000Z",
    });
    const t = await verifyUsageLogSnapshotTemporal(ledgerFixture.log, { ...ledgerFixture.temporal, sidecar });
    expect(t.ok).toBe(true);
    expect(t.result.verdict).toBe("anchored");
    expect(t.result.accepted).toBe(true);
    expect(t.result.overall_trusted).toBe(true);
  });

  it("snapshot alterado tras el sellado → EVENT_HASH_MISMATCH", async () => {
    const sidecar = await sealUsageLogSnapshotFromWire(ledgerFixture.log, ledgerFixture.siteDid, {
      gstReceiptBase64: ledgerFixture.temporal.gstReceiptBase64,
      policyRequire: "anchored",
      issuedAt: "2026-05-23T07:09:53.000Z",
    });
    const alterado = clone(ledgerFixture.log);
    alterado.agents[0].requestsTotal = 999;
    const t = await verifyUsageLogSnapshotTemporal(alterado, { ...ledgerFixture.temporal, sidecar });
    expect(t.result.code).toBe("EVENT_HASH_MISMATCH");
    expect(t.result.accepted).toBe(false);
  });

  it("snapshot sellado (sealed) no satisface require:'anchored'", async () => {
    const bundle = clone(ledgerFixture.temporal);
    delete bundle.anchorProofBase64;
    const sidecar = await sealUsageLogSnapshotFromWire(ledgerFixture.log, ledgerFixture.siteDid, {
      gstReceiptBase64: bundle.gstReceiptBase64,
      policyRequire: "sealed",
      issuedAt: "2026-05-23T07:09:53.000Z",
    });
    const t = await verifyUsageLogSnapshotTemporal(ledgerFixture.log, { ...bundle, sidecar, policy: { ...bundle.policy, require: "anchored" } });
    expect(t.result.code).toBe("ANCHOR_REQUIRED");
    expect(t.result.accepted).toBe(false);
  });
});

describe("temporal v0.2 — /trust/images/verify (opt-in)", () => {
  beforeEach(() => {
    vi.doMock("../../functions/_shared/public-egress.js", () => ({
      allowPublicEgress: async () => true,
      createBoundedPublicFetch: () => (url: string, init?: RequestInit) => fetch(url, init),
    }));
    vi.doMock("@verared/apw/did-apw", async (importOriginal) => ({
      ...(await importOriginal<Record<string, unknown>>()),
      resolveApwHistory: async () => ({
        verified: true,
        keys: [{ kid: "fingerprint", keyId: imageFixture.siteKey.keyId, publicKeyJwk: imageFixture.siteKey.publicKeyJwk }],
      }),
    }));
    vi.doMock("@verared/apw/resolver", async (importOriginal) => ({
      ...(await importOriginal<Record<string, unknown>>()),
      resolveApwIdentity: async () => ({ verified: false }),
    }));
  });

  async function post(body: unknown) {
    const { onRequestPost } = await import("../../functions/trust/images/verify.js");
    const request = new Request("https://example.com/trust/images/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const res = await onRequestPost({ request, env: {} });
    return { status: res.status, json: await res.json() };
  }

  it("sin body.temporal la respuesta v0.1 queda intacta", async () => {
    const { status, json } = await post({ sidecar: imageFixture.imageSidecar, imageBase64: imageFixture.imageBase64 });
    expect(status).toBe(200);
    expect(json.valid).toBe(true);
    expect(json.contentHash.status).toBe("match");
    expect(json.temporal).toBeUndefined();
  });

  it("con body.temporal añade el resultado temporal sin alterar el nucleo v0.1", async () => {
    const { status, json } = await post({
      sidecar: imageFixture.imageSidecar,
      imageBase64: imageFixture.imageBase64,
      temporal: imageFixture.temporal,
    });
    expect(status).toBe(200);
    expect(json.valid).toBe(true);
    expect(json.contentHash.status).toBe("match");
    expect(json.temporal.verdict).toBe("anchored");
    expect(json.temporal.accepted).toBe(true);
    expect(json.temporal.overall_trusted).toBe(true);
    expect(json.temporal.bytesVerified).toBe(true);
  });

  it("sin imagen (not_checked) el temporal nunca afirma bytesVerified", async () => {
    const { json } = await post({ sidecar: imageFixture.imageSidecar, temporal: imageFixture.temporal });
    expect(json.contentHash.status).toBe("not_checked");
    expect(json.temporal.bytesVerified).toBe(false);
  });

  it("temporal invalido → error estructurado, sin 500", async () => {
    const { json } = await post({ sidecar: imageFixture.imageSidecar, temporal: { nope: true } });
    expect(json.temporal).toEqual({ error: "invalid_temporal_bundle" });
    expect(json.valid).toBe(true);
  });
});

describe("temporal v0.2 — /admin/api/temporal-snapshots (opt-in, fuera del hot-path)", () => {
  const makeContext = (body: unknown, role = "admin", user = true) => ({
    request: new Request("https://example.com/admin/api/temporal-snapshots", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    data: user ? { user: { role, username: "tester" } } : {},
    env: {},
  });

  beforeEach(() => {
    vi.doMock("@portaless/trust-storage-adapters", () => ({
      createUsageLedgerStore: async () => ({
        get: async (period: string) => (period === ledgerFixture.log.period ? clone(ledgerFixture.log) : null),
      }),
    }));
  });

  async function post(body: unknown, role?: string, user?: boolean) {
    const { onRequestPost } = await import("../../functions/admin/api/temporal-snapshots.js");
    const res = await onRequestPost(makeContext(body, role, user) as never);
    return { status: res.status, json: await res.json() };
  }

  it("sella un snapshot finalizado y (con ancla) verifica anchored", async () => {
    const { status, json } = await post({
      period: ledgerFixture.log.period,
      siteDid: ledgerFixture.siteDid,
      temporal: ledgerFixture.temporal,
    });
    expect(status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.temporalSidecar.subject).toBe(ledgerFixture.siteDid);
    expect(json.temporal.verdict).toBe("anchored");
    expect(json.temporal.accepted).toBe(true);
    expect(json.temporal.overall_trusted).toBe(true);
  });

  it("sellado sin ancla bajo require:'anchored' → temporal ANCHOR_REQUIRED accepted:false (sin degradacion)", async () => {
    const temporal = clone(ledgerFixture.temporal);
    delete temporal.anchorProofBase64;
    const { status, json } = await post({ period: ledgerFixture.log.period, siteDid: ledgerFixture.siteDid, temporal });
    expect(status).toBe(200);
    expect(json.temporalSidecar).toBeTruthy();
    expect(json.temporal.verdict).toBe("sealed");
    expect(json.temporal.code).toBe("ANCHOR_REQUIRED");
    expect(json.temporal.accepted).toBe(false);
  });

  it("401 sin sesion, 403 con rol lector y 400 con periodo invalido", async () => {
    expect((await post({ temporal: ledgerFixture.temporal }, "admin", false)).status).toBe(401);
    expect((await post({ temporal: ledgerFixture.temporal }, "reader")).status).toBe(403);
    expect((await post({ period: "2026-13", siteDid: ledgerFixture.siteDid, temporal: ledgerFixture.temporal })).status).toBe(400);
  });

  it("periodo inexistente → 404; sin siteDid → 400; sin temporal → 400", async () => {
    expect((await post({ period: "1999-01", siteDid: ledgerFixture.siteDid, temporal: ledgerFixture.temporal })).status).toBe(404);
    expect((await post({ period: ledgerFixture.log.period, temporal: ledgerFixture.temporal })).status).toBe(400);
    expect((await post({ period: ledgerFixture.log.period, siteDid: ledgerFixture.siteDid })).status).toBe(400);
  });
});
