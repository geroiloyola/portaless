import { describe, expect, it } from "vitest";
import {
  EDITORIAL_CAPABILITIES,
  SERVER_ONLY_CAPABILITIES,
  getCapabilities,
  hasCapability,
} from "../../src/lib/admin-capabilities";

describe("admin-capabilities", () => {
  it("returns empty capabilities when locked", () => {
    const caps = getCapabilities("locked");
    expect(caps.size).toBe(0);
    expect(hasCapability("locked", "dashboard")).toBe(false);
    expect(hasCapability("locked", "security")).toBe(false);
  });

  it("grants only editorial & site capabilities in github mode", () => {
    const caps = getCapabilities("github");
    for (const cap of EDITORIAL_CAPABILITIES) {
      expect(caps.has(cap), `github should have ${cap}`).toBe(true);
    }
    for (const cap of SERVER_ONLY_CAPABILITIES) {
      expect(caps.has(cap), `github must NOT have ${cap}`).toBe(false);
    }
    expect(caps.size).toBe(EDITORIAL_CAPABILITIES.length);
  });

  it("grants all editorial and server capabilities in cloudflare and node modes", () => {
    const expectedSize = EDITORIAL_CAPABILITIES.length + SERVER_ONLY_CAPABILITIES.length;
    for (const mode of ["cloudflare", "node"] as const) {
      const caps = getCapabilities(mode);
      expect(caps.size).toBe(expectedSize);
      for (const cap of EDITORIAL_CAPABILITIES) {
        expect(caps.has(cap)).toBe(true);
      }
      for (const cap of SERVER_ONLY_CAPABILITIES) {
        expect(caps.has(cap)).toBe(true);
      }
    }
  });
});
