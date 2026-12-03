import { describe, expect, it } from "vitest";
import { formatRelativeTime } from "../../src/lib/admin/relative-time";

describe("formatRelativeTime", () => {
  const now = Date.parse("2026-12-02T18:00:00Z");

  it("formats minutes, hours, and days in Spanish", () => {
    const fiveMinAgo = new Date(now - 5 * 60 * 1000).toISOString();
    const twoHoursAgo = new Date(now - 2 * 3600 * 1000).toISOString();
    const yesterday = new Date(now - 24 * 3600 * 1000).toISOString();

    expect(formatRelativeTime(fiveMinAgo, now)).toMatch(/5\s*min/i);
    expect(formatRelativeTime(twoHoursAgo, now)).toMatch(/2\s*hora/i);
    expect(formatRelativeTime(yesterday, now)).toMatch(/ayer/i);
  });

  it("handles null, undefined, empty, and invalid dates safely", () => {
    expect(formatRelativeTime(null, now)).toBe("");
    expect(formatRelativeTime(undefined, now)).toBe("");
    expect(formatRelativeTime("", now)).toBe("");
    expect(formatRelativeTime("not-a-date", now)).toBe("");
    expect(formatRelativeTime(Number.NaN, now)).toBe("");
  });
});
