// v0.14.0 (Fase R3) — Puente C2PA: manifiesto de aserciones 2.x + sidecar JUMBF
// determinista y verificable por round-trip, con rechazo de cajas corruptas.

import { describe, expect, it } from "vitest";
import {
  C2PA_MANIFEST_VERSION,
  buildC2paActions,
  buildC2paManifest,
  decodeJumbfManifest,
  encodeJumbfManifest,
  mapProvenanceToDigitalSourceType,
} from "@portaless/pqc-crypto";

const IPTC = "http://cv.iptc.org/newscodes/digitalsourcetype/";

function record(overrides: Record<string, unknown> = {}) {
  return {
    apwc: "AW3Qw9ZKvB7mN2pT4dXb",
    did: "did:apw:nodo.example",
    title: "Registro C2PA",
    author: "Autora",
    utcTimestamp: "2026-12-05T00:00:00.000Z",
    gusTimestamp: "gt-2031DY-09-14-L-12:00:00-SC-TCJ+0",
    content: "cuerpo exacto del registro",
    provenanceType: "manual" as const,
    lineage: [
      { version: 1, apwc: "AW1111111111111111111", contentHash: "sha256:aa" },
      { version: 2, apwc: "AW2222222222222222222", previousHash: "sha256:aa", contentHash: "sha256:bb" },
    ],
    ...overrides,
  };
}

async function sha256Base64(content: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content) as unknown as BufferSource)
  );
  return Buffer.from(digest).toString("base64");
}

describe("C2PA: mapeo honesto de provenance.type", () => {
  it("traduce manual/reviewed/auto al digitalSourceType de IPTC", () => {
    expect(mapProvenanceToDigitalSourceType("manual")).toBe(`${IPTC}digitalCreation`);
    expect(mapProvenanceToDigitalSourceType("reviewed")).toBe(`${IPTC}compositeWithTrainedAlgorithmicMedia`);
    expect(mapProvenanceToDigitalSourceType("auto")).toBe(`${IPTC}trainedAlgorithmicMedia`);
    expect(() => mapProvenanceToDigitalSourceType("inventado" as never)).toThrow(/unknown provenance type/);
  });

  it("declara las acciones C2PA coherentes con el estado declarado", () => {
    expect(buildC2paActions("manual")).toEqual([
      { action: "c2pa.created", digitalSourceType: `${IPTC}digitalCreation` },
    ]);
    expect(buildC2paActions("auto")).toEqual([
      { action: "c2pa.created", digitalSourceType: `${IPTC}trainedAlgorithmicMedia` },
    ]);
    // reviewed = material generado compuesto sobre creacion humana: dos pasos.
    expect(buildC2paActions("reviewed")).toEqual([
      { action: "c2pa.created", digitalSourceType: `${IPTC}digitalCreation` },
      { action: "c2pa.edited", digitalSourceType: `${IPTC}compositeWithTrainedAlgorithmicMedia` },
    ]);
  });
});

describe("C2PA: manifiesto de aserciones", () => {
  it("incluye claim_generator, hash del contenido, CreativeWork y linaje APWC", async () => {
    const manifest = await buildC2paManifest({ version: "0.14.0", record: record() });
    expect(manifest.claim_generator).toBe("Portaless/0.14.0");
    expect(manifest.claim_generator_info).toEqual([{ name: "Portaless", version: "0.14.0" }]);
    expect(C2PA_MANIFEST_VERSION).toBe("portaless-c2pa-manifest/v1");

    const labels = manifest.assertions.map((assertion) => assertion.label);
    expect(labels).toEqual([
      "c2pa.actions",
      "c2pa.hash.data",
      "stds.schema-org.CreativeWork",
      "org.portaless.apwc",
    ]);

    const hash = manifest.assertions.find((a) => a.label === "c2pa.hash.data")!.data as Record<string, unknown>;
    expect(hash.alg).toBe("sha256");
    expect(hash.hash).toBe(await sha256Base64("cuerpo exacto del registro"));

    const work = manifest.assertions.find((a) => a.label === "stds.schema-org.CreativeWork")!.data as Record<
      string,
      any
    >;
    expect(work["@type"]).toBe("CreativeWork");
    expect(work.author[0].identifier).toBe("did:apw:nodo.example");
    expect(work.datePublished).toBe("2026-12-05T00:00:00.000Z");
    expect(work.additionalProperty).toEqual([
      { "@type": "PropertyValue", propertyID: "gt-*", value: "gt-2031DY-09-14-L-12:00:00-SC-TCJ+0" },
      { "@type": "PropertyValue", propertyID: "apwc", value: "AW3Qw9ZKvB7mN2pT4dXb" },
    ]);

    const apwc = manifest.assertions.find((a) => a.label === "org.portaless.apwc")!.data as Record<string, any>;
    expect(apwc.code).toBe("AW3Qw9ZKvB7mN2pT4dXb");
    expect(apwc.did).toBe("did:apw:nodo.example");
    expect(apwc.lineageVersion).toBe(2);
    expect(apwc.lineage).toHaveLength(2);
  });

  it("añade org.portaless.pqc solo cuando hay evidencia PQC", async () => {
    const withoutPqc = await buildC2paManifest({ version: "0.14.0", record: record() });
    expect(withoutPqc.assertions.some((a) => a.label === "org.portaless.pqc")).toBe(false);

    const manifest = await buildC2paManifest({
      version: "0.14.0",
      record: record({ provenanceType: "auto" }),
      pqc: {
        hybridAlg: "ed25519+ml-dsa-65",
        hybridSignature: '{"alg":"ed25519+ml-dsa-65"}',
        slhSeal: { schema: "portaless-gus-seal/v1" },
        witnessReceipt: { receiptVersion: "apw-witness/v1" },
      },
    });
    const pqc = manifest.assertions.find((a) => a.label === "org.portaless.pqc")!.data as Record<string, any>;
    expect(pqc.hybridAlg).toBe("ed25519+ml-dsa-65");
    expect(pqc.slhSeal).toEqual({ schema: "portaless-gus-seal/v1" });
    expect(pqc.witnessReceipt).toEqual({ receiptVersion: "apw-witness/v1" });
    // El provenance auto se declara como material generado por IA.
    const actions = manifest.assertions.find((a) => a.label === "c2pa.actions")!.data as Record<string, any>;
    expect(actions.actions).toEqual([
      { action: "c2pa.created", digitalSourceType: `${IPTC}trainedAlgorithmicMedia` },
    ]);
  });

  it("rechaza registros incompletos o con instantes invalidos", async () => {
    await expect(buildC2paManifest({ version: "", record: record() })).rejects.toThrow(/version is required/);
    await expect(
      buildC2paManifest({ version: "0.14.0", record: record({ did: "" }) })
    ).rejects.toThrow(/apwc and record.did are required/);
    await expect(
      buildC2paManifest({ version: "0.14.0", record: record({ utcTimestamp: "no-es-fecha" }) })
    ).rejects.toThrow(/ISO-8601/);
  });
});

describe("C2PA: sidecar JUMBF", () => {
  it("hace round-trip binario determinista", async () => {
    const manifest = await buildC2paManifest({ version: "0.14.0", record: record() });
    const first = encodeJumbfManifest(manifest);
    const second = encodeJumbfManifest(manifest);
    expect(Buffer.from(first).toString("hex")).toBe(Buffer.from(second).toString("hex"));
    // Superbox JUMBF: LBox + "jumb" + jumd + json.
    expect(Buffer.from(first.subarray(4, 8)).toString()).toBe("jumb");
    expect(Buffer.from(first.subarray(12, 16)).toString()).toBe("jumd");
    expect(decodeJumbfManifest(first)).toEqual(manifest);
  });

  it("rechaza cajas corruptas (truncadas, tipo erroneo, longitud invalida y bytes extra)", async () => {
    const manifest = await buildC2paManifest({ version: "0.14.0", record: record() });
    const sidecar = encodeJumbfManifest(manifest);

    expect(() => decodeJumbfManifest(new Uint8Array())).toThrow(/bytes are required/);
    expect(() => decodeJumbfManifest(sidecar.subarray(0, sidecar.length - 5))).toThrow(/overflows/);

    const wrongType = new Uint8Array(sidecar);
    wrongType.set(new TextEncoder().encode("junk"), 4);
    expect(() => decodeJumbfManifest(wrongType)).toThrow(/expected a jumb superbox/);

    const badLength = new Uint8Array(sidecar);
    new DataView(badLength.buffer).setUint32(0, 4, false);
    expect(() => decodeJumbfManifest(badLength)).toThrow(/invalid box length/);

    const trailing = new Uint8Array(sidecar.length + 4);
    trailing.set(sidecar);
    expect(() => decodeJumbfManifest(trailing)).toThrow(/trailing bytes/);

    // 8 bytes de superbox + 8 de cabecera jumd = primer byte del UUID C2PA.
    const wrongUuid = new Uint8Array(sidecar);
    wrongUuid[16] = 0x00;
    expect(() => decodeJumbfManifest(wrongUuid)).toThrow(/not a C2PA manifest/);
  });

  it("rechaza un manifiesto con claim_generator ajeno al recuperar la caja json", async () => {
    const manifest = await buildC2paManifest({ version: "0.14.0", record: record() });
    const sidecar = encodeJumbfManifest({ ...manifest, claim_generator: "OtraHerramienta/1.0" });
    expect(() => decodeJumbfManifest(sidecar)).toThrow(/unexpected claim_generator/);
  });
});
