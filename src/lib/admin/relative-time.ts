const RTF_UNITS: ReadonlyArray<{ unit: Intl.RelativeTimeFormatUnit; seconds: number }> = [
  { unit: "year", seconds: 31_536_000 },
  { unit: "month", seconds: 2_592_000 },
  { unit: "day", seconds: 86_400 },
  { unit: "hour", seconds: 3_600 },
  { unit: "minute", seconds: 60 },
  { unit: "second", seconds: 1 },
];

let cachedRtf: Intl.RelativeTimeFormat | null = null;

function getRelativeTimeFormat(): Intl.RelativeTimeFormat | null {
  if (cachedRtf) return cachedRtf;
  if (typeof Intl !== "undefined" && typeof Intl.RelativeTimeFormat === "function") {
    cachedRtf = new Intl.RelativeTimeFormat("es", { numeric: "auto" });
    return cachedRtf;
  }
  return null;
}

/**
 * Formats an ISO timestamp / Date / epoch ms into human Spanish relative time
 * (e.g. "hace 2 horas", "ayer"). Returns "" for null/undefined/invalid dates.
 */
export function formatRelativeTime(
  input: string | number | Date | null | undefined,
  nowMs: number = Date.now()
): string {
  if (input === null || input === undefined || input === "") return "";
  const ts = input instanceof Date ? input.getTime() : typeof input === "number" ? input : Date.parse(input);
  if (!Number.isFinite(ts) || !Number.isFinite(nowMs)) return "";

  const diffSeconds = Math.round((ts - nowMs) / 1000);
  const absSeconds = Math.abs(diffSeconds);

  const rtf = getRelativeTimeFormat();
  for (const { unit, seconds } of RTF_UNITS) {
    if (absSeconds >= seconds || unit === "second") {
      const value = Math.round(diffSeconds / seconds);
      if (rtf) return rtf.format(value, unit);
      return value === 0 ? "ahora" : `${value} ${unit}`;
    }
  }
  return "";
}
