// M-18 (v2.3.4) — tabla TCJ activa dinámica y bundles iers-tcj-bundle/v1 firmados.
//
// Simula el reloj en 2027-05-02T00:00:00Z (un día DESPUÉS del validUntil del
// bootstrap IERS-C-2026.1 = 2027-05-01T00:00:00Z inclusive):
//   - sin bundle registrado, la conversión TCJ falla cerrado (TABLE_EXTRAPOLATED);
//   - con un bundle iers-tcj-bundle/v1 válido (firma híbrida Ed25519 + ML-DSA-65
//     contra la raíz de test inyectada) registrado, la misma conversión pasa OK;
//   - casos negativos: firma inválida, downgrade Ed25519-only, fila histórica
//     alterada, digest alterado, sequence no monótona → fail-closed y la tabla
//     activa NO cambia.
import { afterEach, describe, expect, it } from "vitest";
import {
  IERS_C_2026_1_TABLE,
  GusTimeError,
  formatGusCanonicalV2Tcj,
  getActiveTcjSequence,
  getActiveTcjTable,
  registerSignedTcjTable,
  resetActiveTcjTableForTests,
  unixSecondsToTcjSeconds,
} from "../../src/lib/gus-time";
import {
  TCJ_BUNDLE_DOMAIN,
  TCJ_BUNDLE_SCHEMA,
  computeTcjTableDigest,
  verifyAndRegisterTcjBundle,
} from "../../functions/_shared/provenance-pqc.js";
import {
  generateHybridKeyPair,
  jcsCanonicalize,
  sha256Hex,
  signEd25519Only,
  signHybridV2,
} from "../../functions/_shared/pqc-hybrid.js";
import { VERARED_SPEC_ROOT } from "../../src/lib/trust-roots.mjs";

const SIMULATED_NOW_ISO = "2027-05-02T00:00:00Z";
const SIMULATED_NOW_UNIX = Math.floor(Date.parse(SIMULATED_NOW_ISO) / 1000);
// Horizonte extendido del bundle de test: 2028-05-01T00:00:00Z.
const BUNDLE_VALID_UNTIL_UNIX = Math.floor(Date.parse("2028-05-01T00:00:00Z") / 1000);

afterEach(() => {
  resetActiveTcjTableForTests();
});

/** Construye una tabla temporal: las 29 filas del bootstrap + horizonte extendido. */
function buildTemporalTable(overrides: { alterHistoricalRow?: boolean } = {}) {
  const entries = IERS_C_2026_1_TABLE.entries.map((e) => ({
    fromUnixSeconds: e.fromUnixSeconds,
    taiMinusUtcSeconds: e.taiMinusUtcSeconds,
  }));
  if (overrides.alterHistoricalRow) {
    // Altera una fila histórica (índice 5) manteniendo la forma válida.
    entries[5] = { ...entries[5], taiMinusUtcSeconds: entries[5].taiMinusUtcSeconds + 1 };
  }
  return {
    id: "IERS-C-2026.2-test",
    digest: "",
    validUntilUnixSeconds: BigInt(BUNDLE_VALID_UNTIL_UNIX),
    smearPolicy: "reject" as const,
    entries,
  };
}

/** Serializa la tabla a la forma JSON del bundle (coordenadas bigint como strings). */
function tableToBundleJson(table: ReturnType<typeof buildTemporalTable>) {
  return {
    id: table.id,
    digest: table.digest,
    validUntilUnixSeconds: String(table.validUntilUnixSeconds),
    smearPolicy: table.smearPolicy,
    entries: table.entries.map((e) => ({
      fromUnixSeconds: String(e.fromUnixSeconds),
      taiMinusUtcSeconds: e.taiMinusUtcSeconds,
    })),
  };
}

type RootKeys = Awaited<ReturnType<typeof generateHybridKeyPair>>;

/** Firma híbridamente un bundle con las claves raíz de test. */
async function signBundle(rootKeys: RootKeys, bundleWithoutSignature: Record<string, unknown>) {
  const payload = jcsCanonicalize(bundleWithoutSignature);
  const kid = `k-${(await sha256Hex(rootKeys.mlDsa65.publicKeyB64u)).slice(0, 16)}`;
  const signature = await signHybridV2({
    domain: TCJ_BUNDLE_DOMAIN,
    payload,
    kid,
    ed25519PrivateKeyJwk: rootKeys.ed25519.privateKeyJwk,
    mlDsa65SecretKeyB64u: rootKeys.mlDsa65.secretKeyB64u,
  });
  return { ...bundleWithoutSignature, signature };
}

async function buildValidBundle(
  rootKeys: RootKeys,
  opts: { alterHistoricalRow?: boolean; sequence?: number } = {}
) {
  const table = buildTemporalTable(opts);
  table.digest = await computeTcjTableDigest(table);
  const bundleWithoutSignature = {
    schema: TCJ_BUNDLE_SCHEMA,
    rootId: VERARED_SPEC_ROOT.rootId,
    sequence: opts.sequence ?? getActiveTcjSequence() + 1,
    table: tableToBundleJson(table),
  };
  return signBundle(rootKeys, bundleWithoutSignature);
}

function rootOpts(rootKeys: RootKeys) {
  return {
    rootEd25519PublicKeyJwk: rootKeys.ed25519.publicKeyJwk,
    rootMlDsa65PublicKeyB64u: rootKeys.mlDsa65.publicKeyB64u,
  };
}

describe("M-18 — tabla TCJ activa dinámica (bootstrap + bundles firmados)", () => {
  it("el bootstrap embebido es la tabla activa por defecto (sequence 1)", () => {
    expect(getActiveTcjTable()).toBe(IERS_C_2026_1_TABLE);
    expect(getActiveTcjSequence()).toBe(1);
  });

  it("el digest recomputado del bootstrap coincide bit-a-bit con el artefacto congelado", async () => {
    expect(await computeTcjTableDigest(IERS_C_2026_1_TABLE)).toBe(IERS_C_2026_1_TABLE.digest);
  });

  it("2027-05-02 sin bundle: la conversión TCJ falla cerrado (TABLE_EXTRAPOLATED)", () => {
    // validUntil del bootstrap = 2027-05-01T00:00:00Z inclusive.
    expect(IERS_C_2026_1_TABLE.validUntilUnixSeconds).toBe(BigInt(Date.parse("2027-05-01T00:00:00Z") / 1000));
    expect(SIMULATED_NOW_UNIX).toBeGreaterThan(Number(IERS_C_2026_1_TABLE.validUntilUnixSeconds));
    expect(() => unixSecondsToTcjSeconds(SIMULATED_NOW_UNIX)).toThrowError(
      expect.objectContaining({ code: "TABLE_EXTRAPOLATED" }) as unknown as Error
    );
    expect(formatGusCanonicalV2Tcj(SIMULATED_NOW_ISO, { strict: false })).toBeNull();
  });

  it("2027-05-02 con bundle válido registrado: la conversión pasa OK", async () => {
    const rootKeys = await generateHybridKeyPair();
    const bundle = await buildValidBundle(rootKeys);
    const registered = await verifyAndRegisterTcjBundle(bundle, rootOpts(rootKeys));
    expect(registered.id).toBe("IERS-C-2026.2-test");
    expect(getActiveTcjTable().id).toBe("IERS-C-2026.2-test");
    expect(getActiveTcjSequence()).toBe(2);
    // La misma conversión que fallaba ahora pasa:
    const tcj = unixSecondsToTcjSeconds(SIMULATED_NOW_UNIX);
    expect(tcj).not.toBeNull();
    const canonical = formatGusCanonicalV2Tcj(SIMULATED_NOW_ISO);
    expect(typeof canonical).toBe("string");
    expect(canonical).toContain("TCJ+0");
    // Las 29 filas históricas siguen intactas en la tabla activa.
    expect(getActiveTcjTable().entries.slice(0, 29)).toEqual(IERS_C_2026_1_TABLE.entries);
  });

  it("firma inválida (otra raíz) → fail-closed y la tabla activa no cambia", async () => {
    const rootKeys = await generateHybridKeyPair();
    const otherKeys = await generateHybridKeyPair();
    const bundle = await buildValidBundle(rootKeys);
    await expect(verifyAndRegisterTcjBundle(bundle, rootOpts(otherKeys))).rejects.toThrow(/firma híbrida inválida/);
    expect(getActiveTcjTable()).toBe(IERS_C_2026_1_TABLE);
    expect(getActiveTcjSequence()).toBe(1);
  });

  it("downgrade Ed25519-only → fail-closed (pqc_downgrade_rejected)", async () => {
    const rootKeys = await generateHybridKeyPair();
    const table = buildTemporalTable();
    table.digest = await computeTcjTableDigest(table);
    const bundleWithoutSignature = {
      schema: TCJ_BUNDLE_SCHEMA,
      rootId: VERARED_SPEC_ROOT.rootId,
      sequence: 2,
      table: tableToBundleJson(table),
    };
    const payload = jcsCanonicalize(bundleWithoutSignature);
    const legacySignature = await signEd25519Only({
      domain: TCJ_BUNDLE_DOMAIN,
      payload,
      ed25519PrivateKeyJwk: rootKeys.ed25519.privateKeyJwk,
    });
    const bundle = { ...bundleWithoutSignature, signature: legacySignature };
    await expect(verifyAndRegisterTcjBundle(bundle, rootOpts(rootKeys))).rejects.toThrow(/pqc_downgrade_rejected/);
    expect(getActiveTcjTable()).toBe(IERS_C_2026_1_TABLE);
  });

  it("fila histórica alterada → fail-closed (append-only)", async () => {
    const rootKeys = await generateHybridKeyPair();
    const bundle = await buildValidBundle(rootKeys, { alterHistoricalRow: true });
    await expect(verifyAndRegisterTcjBundle(bundle, rootOpts(rootKeys))).rejects.toThrow(/fila histórica/);
    expect(getActiveTcjTable()).toBe(IERS_C_2026_1_TABLE);
  });

  it("digest declarado alterado → fail-closed", async () => {
    const rootKeys = await generateHybridKeyPair();
    const bundle = await buildValidBundle(rootKeys);
    const tampered = {
      ...bundle,
      table: { ...bundle.table, digest: "sha256:" + "0".repeat(64) },
    };
    // Re-firma el bundle manipulado para que la firma no sea el motivo del rechazo.
    const resigned = await signBundle(rootKeys, (({ signature, ...rest }) => rest)(tampered as Record<string, unknown>));
    await expect(verifyAndRegisterTcjBundle(resigned, rootOpts(rootKeys))).rejects.toThrow(/digest canónico no coincide/);
    expect(getActiveTcjTable()).toBe(IERS_C_2026_1_TABLE);
  });

  it("sequence no monótona → fail-closed", async () => {
    const rootKeys = await generateHybridKeyPair();
    const first = await buildValidBundle(rootKeys);
    await verifyAndRegisterTcjBundle(first, rootOpts(rootKeys));
    expect(getActiveTcjSequence()).toBe(2);
    // Segundo bundle con la misma sequence (2) ya registrada.
    const second = await buildValidBundle(rootKeys, { sequence: 2 });
    await expect(verifyAndRegisterTcjBundle(second, rootOpts(rootKeys))).rejects.toThrow(/sequence/);
    expect(getActiveTcjSequence()).toBe(2);
  });

  it("sin raíz configurada → fail-closed con mensaje claro", async () => {
    const rootKeys = await generateHybridKeyPair();
    const bundle = await buildValidBundle(rootKeys);
    await expect(verifyAndRegisterTcjBundle(bundle, { env: {} })).rejects.toThrow(/raíz firmante no configurada/);
    expect(getActiveTcjTable()).toBe(IERS_C_2026_1_TABLE);
  });

  it("registerSignedTcjTable estructural: horizonte que no extiende y prefijo alterado rechazan", () => {
    const shortHorizon = {
      ...IERS_C_2026_1_TABLE,
      id: "IERS-C-2026.0-test",
      validUntilUnixSeconds: IERS_C_2026_1_TABLE.validUntilUnixSeconds - 86400n,
      entries: IERS_C_2026_1_TABLE.entries.map((e) => ({ ...e })),
    };
    expect(() => registerSignedTcjTable(shortHorizon, { sequence: 2 })).toThrowError(GusTimeError);
    const alteredPrefix = {
      ...IERS_C_2026_1_TABLE,
      id: "IERS-C-2026.2-test",
      validUntilUnixSeconds: BigInt(BUNDLE_VALID_UNTIL_UNIX),
      entries: IERS_C_2026_1_TABLE.entries.map((e, i) =>
        i === 3 ? { ...e, taiMinusUtcSeconds: e.taiMinusUtcSeconds + 1 } : { ...e }
      ),
    };
    expect(() => registerSignedTcjTable(alteredPrefix, { sequence: 2 })).toThrowError(/fila histórica/);
    expect(getActiveTcjTable()).toBe(IERS_C_2026_1_TABLE);
  });
});
