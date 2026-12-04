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
