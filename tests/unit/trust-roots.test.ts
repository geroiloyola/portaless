// M-11 (Ola 4 PR-1) —Tests de la Fuente Única de Verdad de raíces
// (src/lib/trust-roots.mjs).
//
// 1. Consistencia interna fail-closed: la huella TOFU pineada debe ser la que
//    se recomputa desde las claves públicas del root, y el did:key debe
//    derivarse de la ed25519PublicKey declarada.
// 2. Coincidencia con el publisher.json OFICIAL del catálogo de Applins
//    (https://geroiloyola.github.io/portaless-applins/publisher.json), con
//    fallback al clon local hermano si la red no está disponible.
// 3. Guardarraíles: DID-B (release root) intocable y legacy de solo lectura
//    preservado en OFFICIAL_PLUGIN_SIGNING_DIDS.

import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LEGACY_PLUGIN_SIGNING_DIDS,
  OFFICIAL_APPLINS_ROOT,
  OFFICIAL_PLUGIN_SIGNING_DIDS,
  PORTALESS_RELEASE_ROOTS,
  VERARED_SPEC_ROOT,
} from "../../src/lib/trust-roots.mjs";
import {
  computePublisherFingerprint,
  decodeBase64Url,
  rawEd25519ToDidKey,
} from "../../src/lib/plugin-trust";

const DID_B = "did:key:z6MkoLCsLN3TxQNZwP9jqJbws4fmnt93RNDqiCy22Vn93jtW"; // gitleaks:allow (DID público)
const LEGACY_FORMS_DID = "did:key:z6MkrYPryAQgcdExSwCquabDzHjfKunpeLpZT9rgjD8Uo8WC"; // gitleaks:allow (DID público)
const OFFICIAL_PUBLISHER_URL = "https://geroiloyola.github.io/portaless-applins/publisher.json";

describe("trust-roots.mjs — consistencia interna (fail-closed)", () => {
  it("la huella TOFU pineada coincide con la recomputada desde las claves públicas", async () => {
    const recomputed = await computePublisherFingerprint({
      publisherDid: OFFICIAL_APPLINS_ROOT.publisherDid,
      ed25519PublicKey: OFFICIAL_APPLINS_ROOT.ed25519PublicKey,
      mlDsa65PublicKey: OFFICIAL_APPLINS_ROOT.mlDsa65PublicKey,
    });
    expect(recomputed).toBe(OFFICIAL_APPLINS_ROOT.fingerprint);
  });

  it("el publisherDid did:key se deriva exactamente de la ed25519PublicKey declarada", () => {
    const raw = decodeBase64Url(OFFICIAL_APPLINS_ROOT.ed25519PublicKey);
    expect(raw).not.toBeNull();
    expect(rawEd25519ToDidKey(raw as Uint8Array)).toBe(OFFICIAL_APPLINS_ROOT.publisherDid);
    expect(OFFICIAL_APPLINS_ROOT.kid).toBe(`${OFFICIAL_APPLINS_ROOT.publisherDid}#hybrid-1`);
  });

  it("DID-B permanece activo e intocable como raíz de release (puente v2.3.2)", () => {
    const dids = PORTALESS_RELEASE_ROOTS.map((r) => r.did);
    expect(dids).toContain(DID_B);
    expect(PORTALESS_RELEASE_ROOTS.find((r) => r.did === DID_B)?.status).toBe("active");
  });

  it("OFFICIAL_PLUGIN_SIGNING_DIDS preserva legacy de solo lectura + DID-B + raíz Applins", () => {
    expect(OFFICIAL_PLUGIN_SIGNING_DIDS).toContain(LEGACY_FORMS_DID);
    expect(LEGACY_PLUGIN_SIGNING_DIDS).toContain(LEGACY_FORMS_DID);
    expect(OFFICIAL_PLUGIN_SIGNING_DIDS).toContain(DID_B);
    expect(OFFICIAL_PLUGIN_SIGNING_DIDS).toContain(OFFICIAL_APPLINS_ROOT.publisherDid);
  });

  it("VERARED_SPEC_ROOT referencia el registro declarativo del spec v0.2.1", () => {
    expect(VERARED_SPEC_ROOT.specCommit).toBe("d6089f58924f53b1244734cdfbf234409f789726");
    expect(VERARED_SPEC_ROOT.rootsFile).toBe("spec/roots/trust-roots-v1.json");
    expect(VERARED_SPEC_ROOT.policy).toBe("fail-closed");
  });
});

describe("trust-roots.mjs — coincide con el publisher.json oficial de portaless-applins", () => {
  it("los campos públicos del root coinciden con el publisher.json oficial", async () => {
    let official: Record<string, unknown> | null = null;
    let source = "";
    try {
      const res = await fetch(OFFICIAL_PUBLISHER_URL, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      official = (await res.json()) as Record<string, unknown>;
      source = OFFICIAL_PUBLISHER_URL;
    } catch {
      // Fallback offline: clon local hermano del repo portaless-applins.
      const localPath = join(
        process.cwd(),
        "..",
        "portaless-applins",
        "public",
        "publisher.json"
      );
      if (!existsSync(localPath)) {
        throw new Error(
          `No se pudo obtener el publisher.json oficial (${OFFICIAL_PUBLISHER_URL}) ni el clon local (${localPath})`
        );
      }
      official = JSON.parse(readFileSync(localPath, "utf8")) as Record<string, unknown>;
      source = localPath;
    }

    expect(official, `publisher.json oficial no disponible desde ${source}`).not.toBeNull();
    expect(OFFICIAL_APPLINS_ROOT.publisherDid, `did (vía ${source})`).toBe(official!.did);
    expect(OFFICIAL_APPLINS_ROOT.kid, `kid (vía ${source})`).toBe(official!.kid);
    expect(OFFICIAL_APPLINS_ROOT.fingerprint, `fingerprint (vía ${source})`).toBe(official!.fingerprint);
    expect(OFFICIAL_APPLINS_ROOT.ed25519PublicKey, `ed25519PublicKey (vía ${source})`).toBe(
      official!.ed25519PublicKey
    );
    expect(OFFICIAL_APPLINS_ROOT.mlDsa65PublicKey, `mlDsa65PublicKey (vía ${source})`).toBe(
      official!.mlDsa65PublicKey
    );
    expect(OFFICIAL_APPLINS_ROOT.indexUrl).toBe(
      "https://geroiloyola.github.io/portaless-applins/index.json"
    );
    expect(OFFICIAL_APPLINS_ROOT.repoId).toBe("portaless-applins");
  });
});
