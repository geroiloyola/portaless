// Fase 2 / Lote 2.1 — paridad bit-a-bit de la tabla IERS-C-2026.1 embebida y
// de formatGusCanonicalV2Tcj contra @verared/gerarion-time@0.2.0 y los
// vectores v2 de @verared/spec v0.2.0. Los imports de @verared/* viven SOLO
// en tests/ (la guardia satélite prohíbe importarlos desde src/).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  unixToTcjChecked,
  tcjToUnixChecked,
  TCJ_OFFSET_SECONDS as LIB_TCJ_OFFSET_SECONDS,
  GUS_UNIX_EPOCH_OFFSET as LIB_GUS_UNIX_EPOCH_OFFSET,
  canonicalOf,
  partsFromInstant,
  instantFromParts,
  dayIndexFromGregorian,
} from "@verared/gerarion-time";
import {
  IERS_C_2026_1_TABLE,
  TCJ_OFFSET_SECONDS,
  unixSecondsToTcjSeconds,
  formatGusCanonicalV2Tcj,
  formatGusCanonicalV1Utc,
  formatGusCanonical,
  formatGusCanonicalFromUtcDate,
  GusTimeError,
} from "../../src/lib/gus-time";
import { formatGusTimestamp, formatGusTimestampV2Tcj } from "../../src/lib/lineage-summary";
import { formatHistoricalGusV1UtcFixture as formatGusTimestampV1Utc } from "./_helpers/legacy-v1-fixtures";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");

const SPEC_DIR = join(root, "node_modules/@verared/spec/spec");
const IERS_ARTIFACT_PATH = join(SPEC_DIR, "vectors/temporal/v0.2/iers-c-2026.1.json");
const VECTORS_V2_PATH = join(SPEC_DIR, "vectors/v2/conformance-v2.0.json");

// validateTcjTable / unixToTcjValue no se re-exportan desde el root del
// paquete: se cargan del dist como en scripts/verify-v2-vectors.mjs del spec.
const tcjModuleUrl = pathToFileURL(
  join(root, "node_modules/@verared/gerarion-time/dist/tcj.js")
).href;

// Revive de claves BigInt, igual que el runner oficial del spec v0.2.0.
const BIGINT_KEYS = new Set(["fromUnixSeconds", "validUntilUnixSeconds", "seconds", "unixSeconds"]);
function revive(key: string, value: unknown): unknown {
  return BIGINT_KEYS.has(key) && typeof value === "string" ? BigInt(value) : value;
}
function loadJsonRevived(path: string): any {
  return JSON.parse(readFileSync(path, "utf8"), revive);
}

const IERS_DIGEST = "sha256:a6187258a85863e259a45f363d98ac5071f007ba4c0b61a1f331bb0b0f562f5b";

describe("Lote 2.1: IERS-C-2026.1 embebida y validada por @verared/gerarion-time@0.2.0", () => {
  it("TCJ_OFFSET_SECONDS es 8400 (nunca 8437 hardcodeado) en ambos lados", () => {
    expect(TCJ_OFFSET_SECONDS).toBe(8400);
    expect(LIB_TCJ_OFFSET_SECONDS).toBe(8400n);
  });

  it("validateTcjTable() acepta la tabla embebida y coincide el digest", async () => {
    const { validateTcjTable } = await import(tcjModuleUrl);
    const checked = await validateTcjTable(IERS_C_2026_1_TABLE, IERS_DIGEST);
    expect(checked.id).toBe("IERS-C-2026.1");
    expect(checked.validUntilUnixSeconds).toBe(1809129600n);
    expect(checked.entries.length).toBe(29);
    expect(checked.entries[28]).toEqual({ fromUnixSeconds: 1483228800n, taiMinusUtcSeconds: 37 });
  });

  it("la tabla embebida es idéntica (revived) al artefacto congelado del spec v0.2.0", async () => {
    const { validateTcjTable } = await import(tcjModuleUrl);
    const artifact = loadJsonRevived(IERS_ARTIFACT_PATH);
    expect(artifact.digest).toBe(IERS_DIGEST);
    await validateTcjTable(artifact, IERS_DIGEST); // el artefacto oficial también pasa
    expect(IERS_C_2026_1_TABLE).toEqual(artifact);
  });
});

describe("Lote 2.1: paridad bit-a-bit con los 30 vectores v2 de @verared/spec v0.2.0", () => {
  const doc = loadJsonRevived(VECTORS_V2_PATH);
  const vectors: any[] = doc.vectors;
  expect(vectors.length).toBe(30);
  expect(doc.iersTable.digest).toBe(IERS_DIGEST);
  expect(doc.tcjOffsetSeconds).toBe(8400);

  it("doc.iersTable.jcsSha256 coincide con el digest de la tabla", () => {
    expect(doc.iersTable.jcsSha256).toBe(IERS_DIGEST.slice("sha256:".length));
  });

  it("todos los vectores tcj.unixToTcj pasan igual en la librería y en unixSecondsToTcjSeconds", async () => {
    const { unixToTcjValue } = await import(tcjModuleUrl);
    const unixToTcjVectors = vectors.filter((v) => v.op === "tcj.unixToTcj");
    expect(unixToTcjVectors.length).toBeGreaterThanOrEqual(8);
    for (const v of unixToTcjVectors) {
      const input = { unixSeconds: BigInt(v.input.unixSeconds), nanos: v.input.nanos ?? 0 };
      // Referencia: librería oficial con la tabla embebida ya validada.
      const libChecked = await unixToTcjChecked(input, IERS_C_2026_1_TABLE, IERS_DIGEST);
      expect(libChecked, v.id).toEqual(v.expected);

      // Implementación propia en src/lib/gus-time.ts.
      const unix = Number(input.unixSeconds);
      if (v.expected.ok) {
        const libValue = unixToTcjValue(input, IERS_C_2026_1_TABLE);
        const mine = unixSecondsToTcjSeconds(unix, { nanos: input.nanos });
        expect(mine, v.id).toBe(libValue.seconds);
        expect(mine, v.id).toBe(BigInt(v.expected.value.seconds));
      } else {
        expect(v.expected.code).toBe("TABLE_EXTRAPOLATED");
        expect(() => unixSecondsToTcjSeconds(unix, { nanos: input.nanos }), v.id).toThrowError(
          expect.objectContaining({ code: "TABLE_EXTRAPOLATED" })
        );
        expect(unixSecondsToTcjSeconds(unix, { nanos: input.nanos, strict: false }), v.id).toBeNull();
      }
    }
  });

  it("todos los vectores tcj.tcjToUnix pasan igual con tcjToUnixChecked", async () => {
    const tcjToUnixVectors = vectors.filter((v) => v.op === "tcj.tcjToUnix");
    expect(tcjToUnixVectors.length).toBeGreaterThanOrEqual(3);
    for (const v of tcjToUnixVectors) {
      const input = { seconds: BigInt(v.input.seconds), nanos: v.input.nanos ?? 0 };
      const libChecked = await tcjToUnixChecked(input, IERS_C_2026_1_TABLE, IERS_DIGEST);
      expect(libChecked, v.id).toEqual(v.expected);
    }
  });

  it("transición de leap second 2016-12-31 → 2017-01-01 sin off-by-one (salto de 2 s TCJ)", () => {
    const before = unixSecondsToTcjSeconds(1483228799); // 2016-12-31T23:59:59Z, TAI-UTC=36
    const after = unixSecondsToTcjSeconds(1483228800); // 2017-01-01T00:00:00Z, TAI-UTC=37
    expect(before).toBe(63801397235n);
    expect(after).toBe(63801397237n);
    expect(after! - before!).toBe(2n); // el segundo intercalar 63801397236 no tiene etiqueta Unix
  });

  it("frontera de horizonte exacta: 1809129600 válida, 1809129601 rechazada", () => {
    expect(unixSecondsToTcjSeconds(1809129600)).toBe(64127298037n);
    expect(() => unixSecondsToTcjSeconds(1809129601)).toThrowError(
      expect.objectContaining({ code: "TABLE_EXTRAPOLATED" })
    );
    expect(unixSecondsToTcjSeconds(1809129601, { strict: false })).toBeNull();
    // igual en el límite con nanos > 0 (paridad con checkHorizon de la librería)
    expect(() => unixSecondsToTcjSeconds(1809129600, { nanos: 1 })).toThrowError(
      expect.objectContaining({ code: "TABLE_EXTRAPOLATED" })
    );
  });
});

describe("Lote 2.1: formatGusCanonicalV2Tcj paridad con canonicalOf(partsFromInstant(unixToTcjValue))", () => {
  it("coincide bit-a-bit en todos los instantes v2 válidos de los vectores", async () => {
    const { unixToTcjValue } = await import(tcjModuleUrl);
    const doc = loadJsonRevived(VECTORS_V2_PATH);
    const okUnix = doc.vectors
      .filter((v: any) => v.op === "tcj.unixToTcj" && v.expected.ok)
      .map((v: any) => Number(v.input.unixSeconds));
    // + casos extra: pre-1958 proléptico, base 1972, fecha reciente
    const samples = [...okUnix, -378691201, 63072000, 1798761599, 0, 1483228799, 1483228800];
    for (const unix of samples) {
      const libCanonical = canonicalOf(
        partsFromInstant(unixToTcjValue({ unixSeconds: BigInt(unix), nanos: 0 }, IERS_C_2026_1_TABLE).seconds, 0)
      );
      const mine = formatGusCanonicalV2Tcj(new Date(unix * 1000));
      expect(mine, `unix=${unix}`).toBe(libCanonical);
      expect(mine).not.toMatch(/^gt-/);
      expect(mine).toMatch(/-TCJ\+0$/);
    }
  });

  it("acepta ISO string y number (ms), y devuelve null con entrada inválida", () => {
    const iso = "2026-12-31T23:59:59.000Z";
    const fromIso = formatGusCanonicalV2Tcj(iso);
    const fromMs = formatGusCanonicalV2Tcj(new Date(iso).getTime());
    expect(fromIso).toBe(fromMs);
    expect(formatGusCanonicalV2Tcj("no-es-fecha")).toBeNull();
  });

  it("fuera de horizonte: strict lanza TABLE_EXTRAPOLATED, strict:false devuelve null", () => {
    const beyond = new Date(1809129601 * 1000);
    expect(() => formatGusCanonicalV2Tcj(beyond)).toThrowError(
      expect.objectContaining({ code: "TABLE_EXTRAPOLATED" })
    );
    expect(formatGusCanonicalV2Tcj(beyond, { strict: false })).toBeNull();
    expect(formatGusTimestampV2Tcj(beyond)).toBeNull();
    expect(formatGusTimestampV2Tcj("2026-12-31T23:59:59.000Z")).toMatch(/^gt-/);
  });
});

describe("Lote 2.1 review H-1..H-4: guardas de entrada y tabla inmutable", () => {
  it("H-1: formatGusCanonicalV2Tcj(null/undefined/'') devuelve null, nunca el epoch 0", () => {
    expect(formatGusCanonicalV2Tcj(null as unknown as string)).toBeNull();
    expect(formatGusCanonicalV2Tcj(undefined as unknown as string)).toBeNull();
    expect(formatGusCanonicalV2Tcj("")).toBeNull();
    // Contraste: un instante real sí produce sello (epoch 0 legítimo sigue funcionando).
    expect(formatGusCanonicalV2Tcj(new Date(0))).toMatch(/-TCJ\+0$/);
  });

  it("H-2: IERS_C_2026_1_TABLE está congelada en profundidad (tabla, entries y cada entrada)", () => {
    expect(Object.isFrozen(IERS_C_2026_1_TABLE)).toBe(true);
    expect(Object.isFrozen(IERS_C_2026_1_TABLE.entries)).toBe(true);
    expect(IERS_C_2026_1_TABLE.entries.every((entry) => Object.isFrozen(entry))).toBe(true);
    // Mutación en runtime imposible (modo no estricto: silenciosamente ignorada).
    try {
      (IERS_C_2026_1_TABLE as unknown as { digest: string }).digest = "sha256:tampered";
      (IERS_C_2026_1_TABLE.entries as unknown as unknown[]).push({});
      (IERS_C_2026_1_TABLE.entries[0] as unknown as { taiMinusUtcSeconds: number }).taiMinusUtcSeconds = 99;
    } catch {
      // En modo estricto (ESM) lanza TypeError: igual de fail-closed.
    }
    expect(IERS_C_2026_1_TABLE.digest).toBe(IERS_DIGEST);
    expect(IERS_C_2026_1_TABLE.entries.length).toBe(29);
    expect(IERS_C_2026_1_TABLE.entries[0].taiMinusUtcSeconds).toBe(10);
  });

  it("H-4: opts.nanos fuera de [0, 999999999] lanza INVALID_TIME", () => {
    const bad = [-1, 1_000_000_000, 1.5, NaN, Infinity];
    for (const nanos of bad) {
      expect(() => unixSecondsToTcjSeconds(1700000000, { nanos }), `nanos=${String(nanos)}`).toThrowError(
        expect.objectContaining({ code: "INVALID_TIME" })
      );
    }
    // Límites válidos siguen funcionando (nanos no altera los segundos TCJ).
    const base = unixSecondsToTcjSeconds(1700000000);
    expect(unixSecondsToTcjSeconds(1700000000, { nanos: 0 })).toBe(base);
    expect(unixSecondsToTcjSeconds(1700000000, { nanos: 999_999_999 })).toBe(base);
  });
});

describe("Lote 2.1: v1 intacto (paridad y aliases)", () => {
  it("formatGusCanonicalV1Utc sigue siendo alias intacto de formatGusCanonicalFromUtcDate", () => {
    expect(formatGusCanonicalV1Utc).toBe(formatGusCanonicalFromUtcDate);
  });

  it("Lote 3.1: formatGusCanonical emite TCJ real por defecto (delega en formatGusCanonicalV2Tcj)", () => {
    const iso = "2026-11-25T12:00:00.000Z";
    expect(formatGusCanonical(iso)).toBe(formatGusCanonicalV2Tcj(iso, { strict: false }));
    // Post-2017 el TCJ real difiere del civil UTC en >= 8437 s (8400 + TAI-UTC 37).
    expect(formatGusCanonical(iso)).not.toBe(formatGusCanonicalFromUtcDate(new Date(iso)));
    expect(formatGusCanonical(null)).toBeNull();
  });

  it("formatGusTimestampV1Utc (v1) sigue produciendo gt-<canonical UTC> idéntico a la librería", () => {
    const samples = [
      "2000-01-01T00:00:00.000Z",
      "2024-02-29T12:00:00.000Z",
      "2026-12-31T23:59:59.000Z",
      "2026-12-03T17:59:59.000Z",
    ];
    for (const iso of samples) {
      const d = new Date(iso);
      const inst = instantFromParts(
        dayIndexFromGregorian(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()),
        d.getUTCHours(),
        d.getUTCMinutes(),
        d.getUTCSeconds(),
        0
      );
      expect(formatGusTimestampV1Utc(iso)).toBe(`gt-${canonicalOf(partsFromInstant(inst, 0))}`);
    }
    expect(formatGusTimestampV1Utc("basura")).toBeNull();
    expect(formatGusTimestampV1Utc(null)).toBeNull();
  });

  it("Lote 3.1: formatGusTimestamp emite TCJ real por defecto; una cadena UTC rotulada TCJ+0 difiere >= 8437 s post-2017", () => {
    const iso = "2026-11-25T12:00:00.000Z";
    const utcLabelled = formatGusTimestampV1Utc(iso)!; // p.ej. gt-2031DY-...-TCJ+0 (civil UTC)
    const tcjReal = formatGusTimestamp(iso)!; // TCJ real (IERS-C-2026.1)
    expect(tcjReal).toBe(formatGusTimestampV2Tcj(iso));
    expect(tcjReal).not.toBe(utcLabelled);
    // Diferencia exacta en segundos TCJ: 8400 (offset) + 37 (TAI-UTC post-2017) = 8437.
    const ms = new Date(iso).getTime();
    const unixSec = Math.floor(ms / 1000);
    const tcj = unixSecondsToTcjSeconds(unixSec, { nanos: 0, strict: true })!;
    const d = new Date(iso);
    const utcInstant = instantFromParts(
      dayIndexFromGregorian(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()),
      d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), 0
    );
    expect(tcj - utcInstant).toBe(8437n);
    expect(formatGusTimestamp("basura")).toBeNull();
    expect(formatGusTimestamp(null)).toBeNull();
  });

  it("GusTimeError expone code para TABLE_EXTRAPOLATED e INVALID_TIME", () => {
    expect(() => unixSecondsToTcjSeconds(1809129601)).toThrowError(GusTimeError);
    expect(() => unixSecondsToTcjSeconds(1.5)).toThrowError(
      expect.objectContaining({ code: "INVALID_TIME" })
    );
  });

  it("gus-time.ts y lineage-summary.ts siguen sin imports externos (guardia satélite)", () => {
    const gusSrc = readFileSync(join(root, "src/lib/gus-time.ts"), "utf8");
    const lineageSrc = readFileSync(join(root, "src/lib/lineage-summary.ts"), "utf8");
    // La guarda real (lineage-summary.test.ts): nada de import/require en gus-time.ts
    // y nada de imports no-relativos en lineage-summary.ts. Las menciones en
    // comentarios al paquete están permitidas (ya existían en el header original).
    expect(gusSrc).not.toMatch(/^\s*import\s+/m);
    expect(gusSrc).not.toMatch(/\brequire\s*\(/);
    expect(lineageSrc).not.toMatch(/from\s+["'][^.]/);
    expect(lineageSrc).not.toMatch(/^\s*import\s+["'][^.]/m);
  });
});
