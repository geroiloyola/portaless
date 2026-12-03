import { describe, expect, it } from "vitest";
import {
  APWC_BASE58_ALPHABET,
  APWC_EPOCH_SECONDS,
  APWC_LENGTH,
  buildVersionedSubjectDid,
  computeContentHash,
  decodeBase58Fixed,
  encodeBase58Fixed,
  evolveApwcLineage,
  generateApwc,
  isBase58String,
  parseApwc,
  validateApwc,
} from "../../src/lib/apwc";
import {
  formatAbbreviatedHash,
  normalizeApwcLineage,
  resolveSiteDomainForApwc,
} from "../../src/lib/admin/apwc-drawer-ui";

const FIXED_TS = APWC_EPOCH_SECONDS + 31_536_000; // 2026-01-01T00:00:00Z

describe("APWC 1.0 (Air Portaless Websites Code) & Versioned Lineage", () => {
  it("generates deterministic 21-char Base-58 codes with AW prefix and zero ambiguous chars", async () => {
    const code1 = await generateApwc({
      host: "github_pages",
      entity: "publication",
      scope: "ES",
      channel: "github_direct",
      version: 1,
      customTimestamp: FIXED_TS,
    });
    const code2 = await generateApwc({
      host: "github_pages",
      entity: "publication",
      scope: "ES",
      channel: "github_direct",
      version: 1,
      customTimestamp: FIXED_TS,
    });

    expect(code1).toBe(code2);
    expect(code1).toHaveLength(APWC_LENGTH);
    expect(code1.startsWith("AW")).toBe(true);
    expect(code1.slice(10, 12)).toBe("12"); // v1 in 2-char Base-58
    expect(isBase58String(code1)).toBe(true);
    expect(code1).not.toMatch(/[0OIl]/);
  });

  it("round-trips generateApwc -> parseApwc accurately across all fields", async () => {
    const code = await generateApwc({
      host: "cloudflare",
      entity: "page",
      scope: "GL",
      channel: "web_studio",
      version: 2,
      customTimestamp: FIXED_TS + 1234,
    });
    expect(code.slice(10, 12)).toBe("13"); // v2 in 2-char Base-58

    const parsed = await parseApwc(code);
    expect(parsed.valid).toBe(true);
    expect(parsed.apwc).toBe(code);
    expect(parsed.prefix).toBe("AW");
    expect(parsed.timestamp).toBe(FIXED_TS + 1234);
    expect(parsed.datetime).toBe(new Date((FIXED_TS + 1234) * 1000).toISOString());
    expect(parsed.version).toBe(2);
    expect(parsed.host).toBe("cloudflare");
    expect(parsed.hostCode).toBe("CF");
    expect(parsed.entity).toBe("page");
    expect(parsed.entityCode).toBe("PG");
    expect(parsed.scope).toBe("GL");
    expect(parsed.channel).toBe("web_studio");
    expect(parsed.channelCode).toBe("WB");
    expect(parsed.checksum).toBe(code[20]);
  });

  it("strictly rejects invalid length, prefix, non-Base-58 chars, and 1-char tampered checksum", async () => {
    const valid = await generateApwc({
      host: "node",
      entity: "site",
      scope: "CL",
      channel: "cli",
      version: 1,
      customTimestamp: FIXED_TS,
    });
    expect(await validateApwc(valid)).toEqual({ valid: true });

    expect(await validateApwc(valid.slice(0, 20))).toEqual({
      valid: false,
      reason: "invalid_length",
    });
    expect(await validateApwc(`XX${valid.slice(2)}`)).toEqual({
      valid: false,
      reason: "invalid_prefix",
    });
    expect(await validateApwc(`${valid.slice(0, 5)}0${valid.slice(6)}`)).toEqual({
      valid: false,
      reason: "invalid_base58",
    });

    const lastChar = valid[20];
    const nextChar =
      APWC_BASE58_ALPHABET[
        (APWC_BASE58_ALPHABET.indexOf(lastChar) + 1) % APWC_BASE58_ALPHABET.length
      ];
    const tampered = `${valid.slice(0, 20)}${nextChar}`;
    expect(await validateApwc(tampered)).toEqual({
      valid: false,
      reason: "invalid_checksum",
    });
    await expect(parseApwc(tampered)).rejects.toThrow(/invalid_checksum/);
  });

  it("evolves lineage v1 -> idempotent -> v2 preserving parentApwc and previousHash", async () => {
    const hashV1 = await computeContentHash("Primera versión del ensayo");
    expect(hashV1).toMatch(/^sha256:[0-9a-f]{64}$/);

    const v1 = await evolveApwcLineage(undefined, hashV1, {
      domain: "geroiloyola.github.io",
      kind: "publications",
      slug: "mi-nota",
      host: "github_pages",
      entity: "publication",
      scope: "ES",
      channel: "github_direct",
      customTimestamp: FIXED_TS,
    });
    expect(v1.version).toBe(1);
    expect(v1.parentApwc).toBeUndefined();
    expect(v1.previousHash).toBeUndefined();
    expect(v1.contentHash).toBe(hashV1);
    expect(v1.subjectDid).toBe("did:apw:geroiloyola.github.io:publications:mi-nota:v1");
    expect((await validateApwc(v1.code)).valid).toBe(true);

    // Idempotent when contentHash does not change
    const v1Same = await evolveApwcLineage(v1, hashV1, {
      domain: "geroiloyola.github.io",
      kind: "publications",
      slug: "mi-nota",
      host: "github_pages",
      entity: "publication",
      scope: "ES",
      channel: "github_direct",
      customTimestamp: FIXED_TS + 60,
    });
    expect(v1Same).toEqual(v1);

    // Evolve to v2 when contentHash changes
    const hashV2 = await computeContentHash("Segunda versión revisada del ensayo");
    const v2 = await evolveApwcLineage(v1, hashV2, {
      domain: "geroiloyola.github.io",
      kind: "publications",
      slug: "mi-nota",
      host: "github_pages",
      entity: "publication",
      scope: "ES",
      channel: "github_direct",
      customTimestamp: FIXED_TS + 120,
    });
    expect(v2.version).toBe(2);
    expect(v2.code).not.toBe(v1.code);
    expect(v2.parentApwc).toBe(v1.code);
    expect(v2.previousHash).toBe(hashV1);
    expect(v2.contentHash).toBe(hashV2);
    expect(v2.subjectDid).toBe("did:apw:geroiloyola.github.io:publications:mi-nota:v2");
    expect((await parseApwc(v2.code)).version).toBe(2);
  });

  it("builds versioned subjectDid with domain or did:apwc fallback", async () => {
    expect(
      buildVersionedSubjectDid("https://GeroiLoyola.github.io/", "pages", "/sobre-mi/", 2)
    ).toBe("did:apw:geroiloyola.github.io:pages:sobre-mi:v2");

    const siteCode = await generateApwc({
      host: "local",
      entity: "site",
      scope: "GL",
      channel: "cli",
      version: 1,
      customTimestamp: FIXED_TS,
    });
    expect(buildVersionedSubjectDid("", "pages", "home", 1, siteCode)).toBe(
      `did:apwc:${siteCode}:pages:home:v1`
    );
    expect(buildVersionedSubjectDid("", "pages", "", 0)).toBe("did:apwc:local:pages:untitled:v1");
  });

  it("validates Base-58 encoding/decoding and rejects unknown codes or invalid inputs", async () => {
    expect(isBase58String("")).toBe(false);
    expect(() => encodeBase58Fixed(-1, 2)).toThrow();
    expect(() => encodeBase58Fixed(3364, 2)).toThrow();
    expect(() => decodeBase58Fixed("0")).toThrow();

    await expect(
      generateApwc({ host: "bad" as never, entity: "page", channel: "cli" })
    ).rejects.toThrow();
    await expect(
      generateApwc({ host: "node", entity: "bad" as never, channel: "cli" })
    ).rejects.toThrow();
    await expect(
      generateApwc({ host: "node", entity: "page", channel: "bad" as never })
    ).rejects.toThrow();
    await expect(
      generateApwc({ host: "node", entity: "page", channel: "cli", scope: "O0" })
    ).rejects.toThrow();
    await expect(
      generateApwc({ host: "node", entity: "page", channel: "cli", version: 0 })
    ).rejects.toThrow();

    expect(await validateApwc("AW1111111111GHPBESGD1")).toEqual({
      valid: false,
      reason: "invalid_version",
    });
    expect(await validateApwc("AW1111111112ZZPBESGD1")).toEqual({
      valid: false,
      reason: "unknown_host",
    });
    expect(await validateApwc("AW1111111112GHZZESGD1")).toEqual({
      valid: false,
      reason: "unknown_entity",
    });
    expect(await validateApwc("AW1111111112GHPBESZZ1")).toEqual({
      valid: false,
      reason: "unknown_channel",
    });
  });

  it("normalizes APWC lineage, abbreviates hashes, and resolves site domain in drawer helpers", () => {
    expect(normalizeApwcLineage(null)).toBeUndefined();
    expect(normalizeApwcLineage({ code: "AW1" })).toBeUndefined();
    expect(
      normalizeApwcLineage({
        code: "AW1111111113GHPBESGD1",
        subjectDid: "did:apw:example.org:pages:home:v2",
        version: "2",
        parentApwc: "AW1111111112GHPBESGD1",
        previousHash: "sha256:0000",
        contentHash: "sha256:1111",
      })
    ).toEqual({
      code: "AW1111111113GHPBESGD1",
      subjectDid: "did:apw:example.org:pages:home:v2",
      version: 2,
      parentApwc: "AW1111111112GHPBESGD1",
      previousHash: "sha256:0000",
      contentHash: "sha256:1111",
    });

    expect(formatAbbreviatedHash("")).toBe("—");
    expect(formatAbbreviatedHash("sha256:short")).toBe("sha256:short");
    expect(
      formatAbbreviatedHash("sha256:000000000000000000000000000000000000000000000000000000000000abcd")
    ).toBe("sha256:000000000000…abcd");
    expect(formatAbbreviatedHash("abcdefghijklmnopqrstuvwxyz")).toBe("abcdefghijklmnopqrst…");

    expect(resolveSiteDomainForApwc("geroiloyola/geroiloyola.github.io")).toBe(
      "geroiloyola.github.io"
    );
    expect(resolveSiteDomainForApwc("org/other-repo")).toBe("");
    expect(resolveSiteDomainForApwc(undefined)).toBe("");
  });
});
