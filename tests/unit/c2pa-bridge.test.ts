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

describe("C2PA: perfil v2 (org.verared.pqc, Lote 2.2)", () => {
  const pqcV2 = {
    hybridAlg: "ed25519+ml-dsa-65",
    hybridSignature: '{"schema":"portaless-pqc-hybrid/v2","version":2,"alg":"ed25519+ml-dsa-65","kid":"k1"}',
    slhSeal: null,
    witnessReceipt: null,
    v2: {
      kid: "k1",
      kidClassical: "ed25519-default",
      kidPqc: "mldsa65-default",
      gstV2Seal: { gst_version: "2.0", ts: "2031DY-03-08-T-09:30:00-SC-TCJ+0", kid: "k1", issuer: "gerarion-parity-test" },
      tcjTimestamp: "2031DY-03-08-T-09:30:00-SC-TCJ+0",
    },
  };

  it("Fase 4 (v2.1.0): emite perfil v2 (org.verared.pqc) por defecto, rechaza profile v1 fail-closed y decodifica históricos v1 en solo lectura", async () => {
    const def = await buildC2paManifest({ version: "2.1.0", record: record(), pqc: pqcV2 });
    expect(def.assertions.some((a) => a.label === "org.verared.pqc")).toBe(true);
    expect(def.assertions.some((a) => a.label === "org.portaless.pqc")).toBe(true);
    await expect(
      buildC2paManifest({ version: "2.1.0", record: record(), pqc: pqcV2 }, { profile: "v1" as never })
    ).rejects.toThrow(/V1_EMISSION_RETIRED/);
    // Lectura histórica v1 intacta: un sidecar sin org.verared.pqc sigue decodificándose ok.
    const historicalV1 = {
      ...def,
      assertions: def.assertions.filter((a) => a.label !== "org.verared.pqc"),
    };
    expect(decodeJumbfManifest(encodeJumbfManifest(historicalV1))).toEqual(historicalV1);
  });

  it("profile v2 emite org.verared.pqc alineada con el vector c2pa.v2 del spec", async () => {
    const manifest = await buildC2paManifest({ version: "2.1.0", record: record(), pqc: pqcV2 }, { profile: "v2" });
    const labels = manifest.assertions.map((a) => a.label);
    expect(labels).toContain("org.portaless.pqc");
    expect(labels).toContain("org.portaless.apwc");
    const verared = manifest.assertions.find((a) => a.label === "org.verared.pqc")!;
    expect(verared.data).toMatchObject({
      alg: "HYBRID-ED25519-ML-DSA-65",
      algClassical: "ED25519",
      algPqc: "ML-DSA-65",
      kid: "k1",
      kidClassical: "ed25519-default",
      kidPqc: "mldsa65-default",
      binding: "gst-v2-jcs-sha256/1",
      tcjTimestamp: "2031DY-03-08-T-09:30:00-SC-TCJ+0",
    });
    expect((verared.data as any).gstV2Seal.gst_version).toBe("2.0");

    // Round-trip JUMBF del manifiesto v2 y validación al decodificar.
    const sidecar = encodeJumbfManifest(manifest);
    expect(decodeJumbfManifest(sidecar)).toEqual(manifest);
  });

  it("rechaza profile desconocido", async () => {
    await expect(
      buildC2paManifest({ version: "2.1.0", record: record() }, { profile: "v3" as never })
    ).rejects.toThrow(/unknown profile/);
  });

  it("rechaza al decodificar una caja con org.verared.pqc adulterada (alg/kid/binding)", async () => {
    const manifest = await buildC2paManifest({ version: "1.9.0", record: record(), pqc: pqcV2 }, { profile: "v2" });
    const mutate = (fn: (data: any) => void) => {
      const m = structuredClone(manifest);
      const a = m.assertions.find((x: any) => x.label === "org.verared.pqc");
      fn(a.data);
      return encodeJumbfManifest(m);
    };
    expect(() => decodeJumbfManifest(mutate((d) => { d.alg = "HYBRID-ED25519-ML-DSA-44"; }))).toThrow(/algPqc\/algClassical incoherentes|alg inválido/);
    expect(() => decodeJumbfManifest(mutate((d) => { d.alg = "ed25519"; }))).toThrow(/alg inválido/);
    expect(() => decodeJumbfManifest(mutate((d) => { d.kid = ""; }))).toThrow(/kid no vacío/);
    expect(() => decodeJumbfManifest(mutate((d) => { d.binding = "otro/1"; }))).toThrow(/binding debe ser/);
    // Mutación de 1 byte en la cabecera de la superbox -> rechazo estructural de caja
    const sidecar = encodeJumbfManifest(manifest);
    const flipped = new Uint8Array(sidecar);
    flipped[5] ^= 0x01; // tipo de caja "jumb" adulterado
    expect(() => decodeJumbfManifest(flipped)).toThrow(/expected a jumb superbox/);
  });
});
