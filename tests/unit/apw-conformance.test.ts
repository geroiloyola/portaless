import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  CONFORMANCE_AREAS,
  SUITE_ID,
  SUITE_VERSION,
  formatReport,
  runConformance,
} from "../../scripts/apw-conformance.mjs";

const ROOT = process.cwd();
const SUITE_TIMEOUT = 180_000;
// El CLI genera claves ML-DSA-65 y SLH-DSA en runtime (~9 s en frio); con 343
// ficheros en paralelo el limite por defecto de 15 s se quedaba corto y el test
// hacia timeout de forma intermitente.
const CLI_TIMEOUT = 30_000;
const SUITE_PATH = resolve(ROOT, "scripts/apw-conformance.mjs");

function runCli(args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(
      process.execPath,
      [resolve(ROOT, "node_modules/tsx/dist/cli.mjs"), "scripts/apw-conformance.mjs", ...args],
      { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    );
    return { status: 0, stdout, stderr: "" };
  } catch (err) {
    const failure = err as { status?: number; stdout?: string; stderr?: string };
    return { status: failure.status ?? 1, stdout: failure.stdout ?? "", stderr: failure.stderr ?? "" };
  }
}

// The suite generates ML-DSA-65 and SLH-DSA key material at runtime, so it runs
// once and every assertion reuses the same report.
type ConformanceReport = Awaited<ReturnType<typeof runConformance>>;

describe("apw-conformance (v0.12.0 public Conformance Suite)", () => {
  let report: ConformanceReport;

  beforeAll(async () => {
    report = await runConformance();
  }, SUITE_TIMEOUT);

  it("passes every positive and negative vector with zero failures", () => {
    expect(report.suite).toBe("apw-apwc-1.0");
    expect(report.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(report.failed).toBe(0);
    expect(report.passed).toBe(report.total);
    expect(report.ok).toBe(true);
    expect(report.total).toBeGreaterThanOrEqual(40);

    const failed = report.vectors.filter((vector: { status: string }) => vector.status !== "pass");
    expect(failed).toEqual([]);

    // Every vector declares one of the two kinds, and both kinds are exercised.
    const kinds = new Set(report.vectors.map((vector: { kind: string }) => vector.kind));
    expect(kinds).toEqual(new Set(["positive", "negative"]));
    expect(report.vectors.filter((v: { kind: string }) => v.kind === "positive").length).toBeGreaterThan(0);
    expect(report.vectors.filter((v: { kind: string }) => v.kind === "negative").length).toBeGreaterThan(0);

    // Every declared area is covered by at least one vector, and ids are unique.
    const coveredAreas = new Set(report.vectors.map((vector: { area: string }) => vector.area));
    expect([...coveredAreas].sort()).toEqual(CONFORMANCE_AREAS.map((area) => area.id).sort());
    const ids = report.vectors.map((vector: { id: string }) => vector.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("publishes the eight required areas and the versioned suite id", () => {
    expect(SUITE_ID).toBe("apw-apwc-1.0");
    expect(SUITE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(CONFORMANCE_AREAS.map((area) => area.id)).toEqual([
      "apwc-1.0",
      "gus-gt",
      "did-apw",
      "lineage-provenance",
      "hybrid-signatures",
      "slh-dsa-seals",
      "rfc9421-multilabel",
      "witness-merkle",
    ]);
  });

  // v0.14.0 — conjunto normativo independiente del runtime JS: un
  // implementador en Rust/Go/Python valida el JSON sin ejecutar JavaScript.
  it("valida el conjunto cross-language y lo mantiene libre de material privado", () => {
    const file = resolve(ROOT, "spec/conformance-vectors/apw-apwc-1.0.json");
    const raw = readFileSync(file, "utf8");
    const set = JSON.parse(raw);

    expect(set.vectorSet).toBe("apw-apwc-1.0.cross-language");
    expect(set.suite).toBe(SUITE_ID);
    expect(set.vectorCount).toBe(set.vectors.length);
    expect(set.vectors.length).toBeGreaterThanOrEqual(20);

    // Cada vector normativo aparece en el reporte y pasa.
    for (const vector of set.vectors as Array<{ id: string; area: string; kind: string; expected: unknown }>) {
      expect(CONFORMANCE_AREAS.some((area) => area.id === vector.area)).toBe(true);
      expect(["positive", "negative"]).toContain(vector.kind);
      expect(vector.expected).not.toBeUndefined();
      expect(
        report.vectors.some(
          (entry: { id: string; status: string; area: string }) =>
            entry.id === `json:${vector.id}` && entry.status === "pass" && entry.area === vector.area
        )
      ).toBe(true);
    }

    // Cobertura de las areas nuevas (RFC 9421 multi-firma y witnessing).
    const areas = new Set((set.vectors as Array<{ area: string }>).map((vector) => vector.area));
    expect(areas.has("rfc9421-multilabel")).toBe(true);
    expect(areas.has("witness-merkle")).toBe(true);

    // Guard: SOLO material publico en el JSON (claves publicas, hashes, firmas).
    expect(raw).not.toMatch(/private\s*key/i);
    expect(raw).not.toMatch(/secret\s*key/i);
    expect(raw).not.toMatch(/PRIVATE KEY/);
    expect(raw).not.toMatch(/"seed"/i);
    expect(raw).not.toMatch(/seedPhrase/i);
  });

  it("keeps the report JSON-serialisable and the human report auditable", () => {
    const roundTripped = JSON.parse(JSON.stringify(report));
    expect(roundTripped).toEqual(report);
    expect(Object.keys(roundTripped)).toEqual(
      expect.arrayContaining([
        "suite",
        "version",
        "generatedAt",
        "passed",
        "failed",
        "total",
        "ok",
        "vectors",
      ])
    );
    expect(Number.isNaN(Date.parse(roundTripped.generatedAt))).toBe(false);
    expect(roundTripped.vectors[0]).toEqual(
      expect.objectContaining({
        id: expect.any(String),
        area: expect.any(String),
        kind: expect.any(String),
        title: expect.any(String),
        status: "pass",
      })
    );

    const text = formatReport(report);
    expect(text).toContain("apw-apwc-1.0");
    expect(text).toContain("Summary:");
    expect(text).toContain(`${report.passed} passed, 0 failed`);
    expect(text).toContain("Result: PASS");
    expect(text).not.toContain("FAIL  ");
  });

  it("emits valid JSON on --json and exits 0", { timeout: CLI_TIMEOUT }, () => {
    const result = runCli(["--json", "--area", "gus-gt"]);

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);

    const parsed = JSON.parse(result.stdout);
    expect(parsed.suite).toBe("apw-apwc-1.0");
    expect(parsed.version).toBe(SUITE_VERSION);
    expect(parsed.ok).toBe(true);
    expect(parsed.failed).toBe(0);
    expect(parsed.passed).toBe(parsed.total);
    expect(parsed.vectors.length).toBeGreaterThan(0);
    expect(parsed.vectors.every((vector: { area: string }) => vector.area === "gus-gt")).toBe(true);
    expect(parsed.vectors.every((vector: { status: string }) => vector.status === "pass")).toBe(true);
  });

  it("lists the areas on --list and rejects unknown options", { timeout: CLI_TIMEOUT }, () => {
    const listed = runCli(["--list"]);
    expect(listed.status).toBe(0);
    expect(listed.stdout.trim().split("\n")).toHaveLength(CONFORMANCE_AREAS.length);
    for (const area of CONFORMANCE_AREAS) expect(listed.stdout).toContain(area.id);

    const unknown = runCli(["--nope"]);
    expect(unknown.status).not.toBe(0);
    expect(unknown.stderr).toContain("Unknown option");
  });

  it("keeps the suite free of static secrets and of Node-only runtime imports", () => {
    const source = readFileSync(SUITE_PATH, "utf8");

    // No PEM blocks, no long base64 blobs: every key is generated at runtime.
    expect(source).not.toMatch(/-----BEGIN [A-Z ]+-----/);
    expect(source).not.toMatch(/[A-Za-z0-9+/]{120,}={0,2}/);
    expect(source).toContain("generateKeyPairSync");
    expect(source).toContain("generateHybridKeyPair");
    expect(source).toContain("generateSlhKeyPair");

    // The suite must not pull node-only host modules (D1 drivers, functions/).
    expect(source).not.toMatch(/from\s+["'][^"']*functions\//);
    expect(source).not.toMatch(/from\s+["']@portaless\/sqlite-driver["']/);
    expect(source).not.toMatch(/from\s+["']better-sqlite3["']/);

    // It must stay out of the shipped bundle: no dist/ import, no astro import.
    expect(source).not.toMatch(/from\s+["'][^"']*dist\//);
    expect(source).not.toMatch(/from\s+["']astro/);
  });
});
