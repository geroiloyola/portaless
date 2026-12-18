/**
 * Pure, zero-dependency Gerarion GUS calendar formatter (TCJ+0 / UTC civil date).
 *
 * Implements the exact integer arithmetic of GUS 3.0.0 (`ORIGIN_JDN = 1719313`,
 * solar accumulator `1242190 / 7000000`, 12×30-day months + Tempalum, 7-day
 * cycle `S/L/M/A/T/V/B`, solar/lunar cycle `SC`/`LC`) without importing
 * `@verared/gerarion-time` so satellite sites without that optional package
 * build cleanly.
 *
 * Exact parity against `@verared/gerarion-time` (`dayIndexFromGregorian` +
 * `instantFromParts` + `partsFromInstant` + `canonicalOf`) is pinned by
 * `tests/unit/lineage-summary.test.ts`.
 */

const ORIGIN_JDN = 1719313;
const SOLAR_DELTA_UD = 1242190;
const SOLAR_THRESHOLD_UD = 7000000;
const MONTH_BLOCK_DAYS = 360;
const WEEKDAY_ABBR = ["S", "L", "M", "A", "T", "V", "B"] as const;

export function jdn(year: number, month: number, day: number): number {
  const a = Math.floor((14 - month) / 12);
  const y = year + 4800 - a;
  const m = month + 12 * a - 3;
  return (
    day +
    Math.floor((153 * m + 2) / 5) +
    365 * y +
    Math.floor(y / 4) -
    Math.floor(y / 100) +
    Math.floor(y / 400) -
    32045
  );
}

export function dayIndexFromGregorian(year: number, month: number, day: number): number {
  return jdn(year, month, day) - ORIGIN_JDN;
}

export function yearStartDayIndex(year: number): number {
  const q = Math.floor(year / SOLAR_THRESHOLD_UD);
  const r = year - q * SOLAR_THRESHOLD_UD;
  const gtCount = q * SOLAR_DELTA_UD + Math.floor((r * SOLAR_DELTA_UD) / SOLAR_THRESHOLD_UD);
  return year * 364 + 7 * gtCount;
}

export interface GerarionDateParts {
  year: number;
  month: number;
  day: number;
  dayIndex: number;
  weekdayIndex: number;
  abbr: (typeof WEEKDAY_ABBR)[number];
}

export function toGerarionDate(dayIndex: number): GerarionDateParts {
  let year: number;
  let rest: number;
  if (dayIndex === 0) {
    year = 0;
    rest = 0;
  } else {
    year = Math.floor(
      (dayIndex * SOLAR_THRESHOLD_UD) / (364 * SOLAR_THRESHOLD_UD + 7 * SOLAR_DELTA_UD)
    );
    while (yearStartDayIndex(year) > dayIndex) year--;
    while (yearStartDayIndex(year + 1) <= dayIndex) year++;
    rest = dayIndex - yearStartDayIndex(year);
  }
  let month: number;
  let day: number;
  if (rest < MONTH_BLOCK_DAYS) {
    month = Math.floor(rest / 30) + 1;
    day = (rest % 30) + 1;
  } else {
    month = 0;
    day = rest - MONTH_BLOCK_DAYS + 1;
  }
  const weekdayIndex = ((dayIndex % 7) + 7) % 7;
  return {
    year,
    month,
    day,
    dayIndex,
    weekdayIndex,
    abbr: WEEKDAY_ABBR[weekdayIndex],
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad4(n: number): string {
  return String(n).padStart(4, "0");
}

export function formatGusCanonicalFromUtcDate(date: Date): string {
  const dayIndex = dayIndexFromGregorian(
    date.getUTCFullYear(),
    date.getUTCMonth() + 1,
    date.getUTCDate()
  );
  const g = toGerarionDate(dayIndex);
  const hour = date.getUTCHours();
  const minute = date.getUTCMinutes();
  const second = date.getUTCSeconds();
  const era = g.year >= 0 ? "DY" : "AY";
  const yy = Math.abs(g.year);
  const cycle = hour >= 6 && hour < 18 ? "SC" : "LC";
  return `${pad4(yy)}${era}-${pad2(g.month)}-${pad2(g.day)}-${g.abbr}-${pad2(hour)}:${pad2(minute)}:${pad2(second)}-${cycle}-TCJ+0`;
}

/**
 * Alias explícito v1 (solo lectura/regresión histórica): el comportamiento
 * UTC civil original, inmutable.
 */
export const formatGusCanonicalV1Utc = formatGusCanonicalFromUtcDate;

/**
 * Fase 3 / Lote 3.1: la EMISIÓN POR DEFECTO pasa a TCJ real
 * (IERS-C-2026.1, TCJ_OFFSET_SECONDS = 8400), delegando en
 * formatGusCanonicalV2Tcj. Devuelve null (nunca lanza) con entrada inválida
 * o fuera del horizonte de la tabla; el formato histórico v1 queda disponible
 * en formatGusCanonicalV1Utc / formatGusCanonicalFromUtcDate.
 */
export function formatGusCanonical(input: string | Date | number | null | undefined): string | null {
  return formatGusCanonicalV2Tcj(input, { strict: false });
}

// ---------------------------------------------------------------------------
// Fase 2 / Lote 2.1 — TCJ real con la tabla IERS-C-2026.1 (v0.2.0 de
// @verared/spec), embebida como literal puro: 0 imports, 0 requires.
//
// La tabla está en la forma "revived" que validateTcjTable() de
// @verared/gerarion-time@0.2.0 exige (fromUnixSeconds/validUntilUnixSeconds
// como BigInt; el preimage del digest usa .toString(), así que el digest
// sha256:a6187258... coincide bit-a-bit con el artefacto congelado
// spec/vectors/temporal/v0.2/iers-c-2026.1.json).
// ---------------------------------------------------------------------------

/** TCJ = TAI + 8400 s. 8437 es una lectura derivada (8400 + TAI-UTC=37), nunca una constante. */
export const TCJ_OFFSET_SECONDS = 8400;

/** Segundos TCJ en el epoch Unix (0): GUS_UNIX_EPOCH_OFFSET de gerarion-time. */
const GUS_UNIX_EPOCH_OFFSET = 62318160000n;
const TCJ_BRIDGE = BigInt(TCJ_OFFSET_SECONDS) + GUS_UNIX_EPOCH_OFFSET; // 62318168400n

export interface IersTcjEntry {
  readonly fromUnixSeconds: bigint;
  readonly taiMinusUtcSeconds: number;
}

export interface IersTcjTable {
  readonly id: string;
  readonly digest: string;
  readonly validUntilUnixSeconds: bigint;
  readonly smearPolicy: "reject";
  readonly entries: readonly IersTcjEntry[];
}

/**
 * Entradas de la tabla IERS-C-2026.1 (29), cada una congelada (review H-2):
 * el artefacto normativo es inmutable en runtime.
 */
const IERS_C_2026_1_ENTRIES: readonly IersTcjEntry[] = Object.freeze([
  Object.freeze({ fromUnixSeconds: -378691200n, taiMinusUtcSeconds: 10 }),
  Object.freeze({ fromUnixSeconds: 63072000n, taiMinusUtcSeconds: 10 }),
  Object.freeze({ fromUnixSeconds: 78796800n, taiMinusUtcSeconds: 11 }),
  Object.freeze({ fromUnixSeconds: 94694400n, taiMinusUtcSeconds: 12 }),
  Object.freeze({ fromUnixSeconds: 126230400n, taiMinusUtcSeconds: 13 }),
  Object.freeze({ fromUnixSeconds: 157766400n, taiMinusUtcSeconds: 14 }),
  Object.freeze({ fromUnixSeconds: 189302400n, taiMinusUtcSeconds: 15 }),
  Object.freeze({ fromUnixSeconds: 220924800n, taiMinusUtcSeconds: 16 }),
  Object.freeze({ fromUnixSeconds: 252460800n, taiMinusUtcSeconds: 17 }),
  Object.freeze({ fromUnixSeconds: 283996800n, taiMinusUtcSeconds: 18 }),
  Object.freeze({ fromUnixSeconds: 315532800n, taiMinusUtcSeconds: 19 }),
  Object.freeze({ fromUnixSeconds: 362793600n, taiMinusUtcSeconds: 20 }),
  Object.freeze({ fromUnixSeconds: 394329600n, taiMinusUtcSeconds: 21 }),
  Object.freeze({ fromUnixSeconds: 425865600n, taiMinusUtcSeconds: 22 }),
  Object.freeze({ fromUnixSeconds: 489024000n, taiMinusUtcSeconds: 23 }),
  Object.freeze({ fromUnixSeconds: 567993600n, taiMinusUtcSeconds: 24 }),
  Object.freeze({ fromUnixSeconds: 631152000n, taiMinusUtcSeconds: 25 }),
  Object.freeze({ fromUnixSeconds: 662688000n, taiMinusUtcSeconds: 26 }),
  Object.freeze({ fromUnixSeconds: 709948800n, taiMinusUtcSeconds: 27 }),
  Object.freeze({ fromUnixSeconds: 741484800n, taiMinusUtcSeconds: 28 }),
  Object.freeze({ fromUnixSeconds: 773020800n, taiMinusUtcSeconds: 29 }),
  Object.freeze({ fromUnixSeconds: 820454400n, taiMinusUtcSeconds: 30 }),
  Object.freeze({ fromUnixSeconds: 867715200n, taiMinusUtcSeconds: 31 }),
  Object.freeze({ fromUnixSeconds: 915148800n, taiMinusUtcSeconds: 32 }),
  Object.freeze({ fromUnixSeconds: 1136073600n, taiMinusUtcSeconds: 33 }),
  Object.freeze({ fromUnixSeconds: 1230768000n, taiMinusUtcSeconds: 34 }),
  Object.freeze({ fromUnixSeconds: 1341100800n, taiMinusUtcSeconds: 35 }),
  Object.freeze({ fromUnixSeconds: 1435708800n, taiMinusUtcSeconds: 36 }),
  Object.freeze({ fromUnixSeconds: 1483228800n, taiMinusUtcSeconds: 37 }),
]);

/**
 * Tabla oficial IERS-C-2026.1 (29 entradas), verbatim del artefacto congelado
 * v0.2.0 y congelada en profundidad (tabla, array y cada entrada).
 */
export const IERS_C_2026_1_TABLE: IersTcjTable = Object.freeze({
  id: "IERS-C-2026.1",
  digest: "sha256:a6187258a85863e259a45f363d98ac5071f007ba4c0b61a1f331bb0b0f562f5b",
  validUntilUnixSeconds: 1809129600n, // 2027-05-01T00:00:00Z inclusive
  smearPolicy: "reject",
  entries: IERS_C_2026_1_ENTRIES,
});

export class GusTimeError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "GusTimeError";
    this.code = code;
  }
}

export interface TcjConvertOptions {
  /** Nanosegundos adicionales del instante (0 por defecto). */
  nanos?: number;
  /** strict (default true): lanza TABLE_EXTRAPOLATED fuera del horizonte; con false devuelve null. */
  strict?: boolean;
}

/**
 * Conversión entera Unix → TCJ con la tabla IERS-C-2026.1, replicando
 * bit-a-bit unixToTcjValue de @verared/gerarion-time@0.2.0:
 *   tcjSeconds = unixSeconds + (8400 + 62318160000) + taiMinusUtc(unixSeconds)
 * Horizonte: unixSeconds <= validUntilUnixSeconds (inclusive) es válido;
 * mayor (o igual con nanos > 0) es TABLE_EXTRAPOLATED.
 */
export function unixSecondsToTcjSeconds(unixSeconds: number, opts: TcjConvertOptions = {}): bigint | null {
  if (!Number.isSafeInteger(unixSeconds)) {
    throw new GusTimeError("INVALID_TIME", `unixSeconds no es un entero seguro: ${unixSeconds}`);
  }
  // H-4: nanos debe ser un entero en [0, 999999999], como nanos() de gerarion-time.
  const nanos = opts.nanos ?? 0;
  if (!Number.isSafeInteger(nanos) || nanos < 0 || nanos > 999_999_999) {
    throw new GusTimeError("INVALID_TIME", `nanos fuera de rango [0, 999999999]: ${String(opts.nanos)}`);
  }
  const unix = BigInt(unixSeconds);
  const validUntil = IERS_C_2026_1_TABLE.validUntilUnixSeconds;
  if (unix > validUntil || (unix === validUntil && nanos > 0)) {
    if (opts.strict === false) return null;
    throw new GusTimeError(
      "TABLE_EXTRAPOLATED",
      `unixSeconds ${unixSeconds} está fuera del horizonte de IERS-C-2026.1 (válido hasta ${validUntil})`
    );
  }
  let offset = 0;
  for (const entry of IERS_C_2026_1_TABLE.entries) {
    if (entry.fromUnixSeconds > unix) break;
    offset = entry.taiMinusUtcSeconds;
  }
  return unix + TCJ_BRIDGE + BigInt(offset);
}

/** Descompone segundos TCJ en partes Gerarion (espejo de instantParts/partsFromInstant). */
function canonicalFromTcjSeconds(tcjSeconds: bigint): string {
  let day = tcjSeconds / 86400n;
  let rem = tcjSeconds % 86400n;
  if (rem < 0n) {
    day -= 1n;
    rem += 86400n;
  }
  const hour = Number(rem / 3600n);
  const minute = Number((rem % 3600n) / 60n);
  const second = Number(rem % 60n);
  const g = toGerarionDate(Number(day));
  const era = g.year >= 0 ? "DY" : "AY";
  const yy = Math.abs(g.year);
  const cycle = hour >= 6 && hour < 18 ? "SC" : "LC";
  return `${pad4(yy)}${era}-${pad2(g.month)}-${pad2(g.day)}-${g.abbr}-${pad2(hour)}:${pad2(minute)}:${pad2(second)}-${cycle}-TCJ+0`;
}

/**
 * Formato canónico GUS v2 (TCJ real): convierte el instante Unix a segundos
 * TCJ con IERS-C-2026.1 y lo formatea como canonicalOf(partsFromInstant(...))
 * de @verared/gerarion-time@0.2.0, SIN el prefijo gt-.
 * Devuelve null si la entrada es inválida o (con { strict: false }) si cae
 * fuera del horizonte de la tabla.
 */
export function formatGusCanonicalV2Tcj(
  input: string | Date | number | null | undefined,
  opts: TcjConvertOptions = {}
): string | null {
  // H-1: null/undefined/"" nunca deben convertirse en el epoch 0 (sello válido falso).
  if (input === null || input === undefined || input === "") return null;
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return null;
  const ms = date.getTime();
  const unixSeconds = Math.floor(ms / 1000);
  const nanos = (ms - unixSeconds * 1000) * 1e6;
  const tcj = unixSecondsToTcjSeconds(unixSeconds, { nanos, strict: opts.strict ?? true });
  if (tcj === null) return null;
  return canonicalFromTcjSeconds(tcj);
}
