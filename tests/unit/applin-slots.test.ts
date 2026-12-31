import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PORTALESS_UI_SCHEMA } from "@portaless/plugin-sdk/ui";
import { getPublicSlotSurfaces, normalizeUiLocale } from "../../src/lib/applin-slots";
import { readSiteIdentitySnapshot } from "../../src/lib/site-identity-snapshot";
import { createCapabilityHostBridge } from "../../packages/plugin-sandbox/src/capabilities/capability-backends";

describe("Core generic public Applin slots (portaless-ui/v1)", () => {
  it("devuelve [] (0 nodos DOM) cuando no hay Applins asignadas", () => {
    expect(getPublicSlotSurfaces("post.meta", { env: {}, configModules: {} })).toEqual([]);
    expect(getPublicSlotSurfaces("post.footer", { env: {}, configModules: {} })).toEqual([]);
    expect(getPublicSlotSurfaces("site.trust-bar", { env: {}, configModules: {} })).toEqual([]);
  });

  it("acepta superficies válidas por slot, filtra por slug y rechaza fail-closed payloads inválidos o de otro slot", () => {
    const validMeta = {
      schema: PORTALESS_UI_SCHEMA,
      surface: "slot",
      slot: "post.meta",
      pluginId: "portaless-reading-badge",
      blocks: [
        { type: "badge", tone: "neutral", label: { en: "3 min read", es: "3 min de lectura" } },
      ],
    };
    const validFooter = {
      targetSlugs: ["welcome"],
      ui: {
        schema: PORTALESS_UI_SCHEMA,
        surface: "slot",
        slot: "post.footer",
        pluginId: "portaless-provenance-badge",
        blocks: [
          { type: "badge", tone: "trust", label: { es: "Identidad verificada", en: "Verified identity" } },
        ],
      },
    };
    const wrongSlot = {
      schema: PORTALESS_UI_SCHEMA,
      surface: "slot",
      slot: "site.trust-bar",
      pluginId: "wrong-slot",
      blocks: [{ type: "badge", label: "wrong" }],
    };
    const adminHijack = {
      schema: PORTALESS_UI_SCHEMA,
      surface: "admin",
      pluginId: "evil-admin",
      blocks: [{ type: "badge", label: "admin" }],
    };
    const unsafeHref = {
      schema: PORTALESS_UI_SCHEMA,
      surface: "slot",
      slot: "post.meta",
      pluginId: "xss-plugin",
      blocks: [
        { type: "actions", items: [{ label: "Click", href: "javascript:alert(1)" }] },
      ],
    };

    const config = {
      slots: {
        "post.meta": [validMeta, wrongSlot, adminHijack, unsafeHref],
        "post.footer": [validFooter],
      },
    };

    const metaRes = getPublicSlotSurfaces("post.meta", { source: config });
    expect(metaRes).toHaveLength(1);
    expect(metaRes[0].pluginId).toBe("portaless-reading-badge");

    expect(getPublicSlotSurfaces("post.footer", { slug: "welcome", source: config })).toHaveLength(1);
    expect(getPublicSlotSurfaces("post.footer", { slug: "other-post", source: config })).toEqual([]);
  });

  it("normalizeUiLocale resuelve en/es/zh/pt con fallback en", () => {
    expect(normalizeUiLocale("es-CL")).toBe("es");
    expect(normalizeUiLocale("zh-CN")).toBe("zh");
    expect(normalizeUiLocale("pt-BR")).toBe("pt");
    expect(normalizeUiLocale("fr")).toBe("en");
  });
});

describe("Core neutral readSiteIdentitySnapshot & capability bridge (fail-closed)", () => {
  it("sin DID configurado hace 0 llamadas de red y devuelve did: null", async () => {
    let calls = 0;
    const snap = await readSiteIdentitySnapshot({
      env: {},
      cwd: tmpdir(),
      resolveApw: async () => {
        calls += 1;
        throw new Error("should not run");
      },
    });
    expect(calls).toBe(0);
    expect(snap).toMatchObject({
      domain: null,
      did: null,
      txtVerified: false,
      revoked: false,
      checkedAt: null,
    });
  });

  it("fallo DNS/red nunca produce txtVerified: true (fail-closed)", async () => {
    const snap = await readSiteIdentitySnapshot({
      env: { PORTALESS_SITE_DID: "did:apw:example.com" },
      cwd: tmpdir(),
      resolveLive: true,
      now: () => new Date("2026-12-01T00:00:00.000Z"),
      resolveApw: async () => {
        throw new Error("ENOTFOUND");
      },
    });
    expect(snap.did).toBe("did:apw:example.com");
    expect(snap.txtVerified).toBe(false);
    expect(snap.revoked).toBe(false);
    expect(snap.checkedAt).toBe("2026-12-01T00:00:00.000Z");
  });

  it("did.json local o remoto con revoked: true fuerza revoked: true y txtVerified: false", async () => {
    const dir = mkdtempSync(join(tmpdir(), "portaless-snap-"));
    try {
      const didPath = join(dir, "did.json");
      writeFileSync(didPath, JSON.stringify({ id: "did:apw:example.com", revoked: true }));
      const localRevoked = await readSiteIdentitySnapshot({
        env: { PORTALESS_SITE_DID: "did:apw:example.com", PORTALESS_DID_DOCUMENT_PATH: didPath },
        cwd: dir,
        resolveLive: true,
        now: () => new Date("2026-12-01T00:00:00.000Z"),
      });
      expect(localRevoked.revoked).toBe(true);
      expect(localRevoked.txtVerified).toBe(false);

      const remoteRevoked = await readSiteIdentitySnapshot({
        env: { PORTALESS_SITE_DID: "did:apw:example.com" },
        cwd: dir,
        resolveLive: true,
        now: () => new Date("2026-12-01T00:00:00.000Z"),
        resolveApw: async () =>
          ({
            verified: true,
            didDocument: { id: "did:apw:example.com", revoked: true },
          }) as any,
      });
      expect(remoteRevoked.revoked).toBe(true);
      expect(remoteRevoked.txtVerified).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("createCapabilityHostBridge expone readSiteIdentity en siteIdentityRead y contentRead({ resource: 'site-identity' })", async () => {
    const fakeSnapshot = {
      domain: "example.com",
      did: "did:apw:example.com",
      didDocumentUrl: "https://example.com/.well-known/did.json",
      didDocumentPresent: true,
      txtVerified: true,
      revoked: false,
      checkedAt: "2026-12-01T00:00:00.000Z",
    };
    const bridge = createCapabilityHostBridge({}, { readSiteIdentity: async () => fakeSnapshot });
    expect(await bridge.siteIdentityRead!({})).toEqual(fakeSnapshot);
    expect(await bridge.contentRead!({ resource: "site-identity" })).toEqual(fakeSnapshot);
  });
});
