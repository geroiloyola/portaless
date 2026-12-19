// v1.2.1 — Niveles de conformidad L0..L3 sobre los 71 vectores de la suite.
//
// Los niveles son METADATO: no cambian una sola asercion ni el total de
// vectores. Este test fija las tres garantias que un implementador externo
// necesita para reclamar un nivel concreto:
//
//   1. los 71 vectores declaran un nivel L0..L3 valido;
//   2. la suma de los cuatro niveles es exactamente 71;
//   3. --level selecciona solo ese nivel y --level/--area se combinan.

import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  AREA_LEVELS,
  CONFORMANCE_AREAS,
  CONFORMANCE_LEVELS,
  CONFORMANCE_LEVEL_IDS,
  formatReport,
  levelForArea,
  runConformance,
} from "../../scripts/apw-conformance.mjs";

const ROOT = process.cwd();
const SUITE_TIMEOUT = 180_000;
const CLI_TIMEOUT = 60_000;

type ConformanceReport = Awaited<ReturnType<typeof runConformance>>;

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

describe("v1.2.1 — niveles de conformidad L0..L3", () => {
  let report: ConformanceReport;

  beforeAll(async () => {
    report = await runConformance();
  }, SUITE_TIMEOUT);

  it("publica los cuatro niveles en orden, con título y descripción", () => {
    expect(CONFORMANCE_LEVEL_IDS).toEqual(["L0", "L1", "L2", "L3"]);
    expect(CONFORMANCE_LEVELS.map((level: { title: string }) => level.title)).toEqual([
      "Core Time & Quick Verify",
      "Hybrid Envelope & Anti-Downgrade",
      "Identity & Key Event Log",
      "Local Policy & Trust Evidence",
    ]);
    for (const level of CONFORMANCE_LEVELS as Array<{ summary: string }>) {
      expect(level.summary.length).toBeGreaterThan(20);
    }
  });

  it("asigna un nivel L0..L3 a cada una de las 8 áreas", () => {
    const mapped = Object.keys(AREA_LEVELS).sort();
    expect(mapped).toEqual(CONFORMANCE_AREAS.map((area: { id: string }) => area.id).sort());
    for (const area of CONFORMANCE_AREAS as Array<{ id: string }>) {
      expect(CONFORMANCE_LEVEL_IDS).toContain(levelForArea(area.id));
    }
  });

  it("los 68 vectores históricos v1 declaran un nivel válido y la suma L0+L1+L2+L3 es 68", () => {
    expect(report.total).toBe(68);
    expect(report.vectors).toHaveLength(68);

    const invalid = report.vectors.filter(
      (vector: { level?: string }) => !CONFORMANCE_LEVEL_IDS.includes(vector.level ?? "")
    );
    expect(invalid.map((vector: { id: string }) => vector.id)).toEqual([]);

    const perLevel = report.levels as Record<string, number>;
    expect(Object.keys(perLevel).sort()).toEqual(["L0", "L1", "L2", "L3"]);
    const sum = CONFORMANCE_LEVEL_IDS.reduce((total, id) => total + perLevel[id], 0);
    expect(sum).toBe(68);
    expect(sum).toBe(report.total);

    // Reparto estable y auditable tras retirar los 3 vectores de emisión v1 en Fase 4 (v2.1.0).
    expect(perLevel).toEqual({ L0: 25, L1: 20, L2: 12, L3: 11 });
  });

  it("el nivel de cada vector es determinista a partir de su área", () => {
    for (const vector of report.vectors as Array<{ area: string; level: string }>) {
      expect(vector.level).toBe(levelForArea(vector.area));
    }
  });

  it("el reporte humano lista los cuatro niveles y su recuento", () => {
    const text = formatReport(report);
    for (const level of CONFORMANCE_LEVELS as Array<{ id: string; title: string }>) {
      expect(text).toContain(`Level ${level.id} — ${level.title}:`);
    }
    expect(text).toContain("Summary: 68 passed, 0 failed, 68 total");
    expect(text).toContain("Result: PASS");
  });

  it("--level L0 ejecuta solo los 25 vectores de tiempo y verificación rápida", { timeout: CLI_TIMEOUT }, () => {
    const result = runCli(["--level", "L0", "--json"]);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.total).toBe(25);
    expect(parsed.levels).toEqual({ L0: 25, L1: 0, L2: 0, L3: 0 });
    expect(parsed.vectors.every((vector: { level: string }) => vector.level === "L0")).toBe(true);
  });

  it("--level L1 ejecuta solo el sobre híbrido y los sellos SLH-DSA (solo lectura histórica)", { timeout: CLI_TIMEOUT }, () => {
    const parsed = JSON.parse(runCli(["--level=L1", "--json"]).stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.total).toBe(20);
    expect(parsed.levels).toEqual({ L0: 0, L1: 20, L2: 0, L3: 0 });
    const areas = new Set(parsed.vectors.map((vector: { area: string }) => vector.area));
    expect([...areas].sort()).toEqual(["hybrid-signatures", "slh-dsa-seals"]);
  });

  it("--level L2 ejecuta solo identidad y log de claves", { timeout: CLI_TIMEOUT }, () => {
    const parsed = JSON.parse(runCli(["--level", "l2", "--json"]).stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.total).toBe(12);
    expect(parsed.levels).toEqual({ L0: 0, L1: 0, L2: 12, L3: 0 });
  });

  it("--level L3 ejecuta solo evidencia y política local", { timeout: CLI_TIMEOUT }, () => {
    const parsed = JSON.parse(runCli(["--level", "L3", "--json"]).stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.total).toBe(11);
    expect(parsed.levels).toEqual({ L0: 0, L1: 0, L2: 0, L3: 11 });
  });

  it("--level se combina con --area y la intersección vacía no reporta PASS", { timeout: CLI_TIMEOUT }, () => {
    const same = JSON.parse(runCli(["--area", "gus-gt", "--level", "L0", "--json"]).stdout);
    expect(same.ok).toBe(true);
    expect(same.total).toBe(11);

    const empty = runCli(["--area", "gus-gt", "--level", "L1", "--json"]);
    const parsed = JSON.parse(empty.stdout);
    expect(parsed.total).toBe(0);
    expect(parsed.ok).toBe(false);
    expect(empty.status).toBe(1);
  });

  it("un nivel desconocido se rechaza con código 2 y un mensaje claro", { timeout: CLI_TIMEOUT }, () => {
    const result = runCli(["--level", "L9"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Unknown conformance level "L9"');
    expect(result.stderr).toContain("L0, L1, L2, L3");
  });

  it("--list sigue publicando exactamente una línea por área, ahora con su nivel", { timeout: CLI_TIMEOUT }, () => {
    const listed = runCli(["--list"]);
    expect(listed.status).toBe(0);
    const rows = listed.stdout.trim().split("\n");
    expect(rows).toHaveLength(CONFORMANCE_AREAS.length);
    for (const [index, area] of (CONFORMANCE_AREAS as Array<{ id: string }>).entries()) {
      const [id, , level] = rows[index].split("\t");
      expect(id).toBe(area.id);
      expect(level).toBe(levelForArea(area.id));
    }
  });

  it("docs/apw-conformance.md documenta el total exacto de 68 vectores v1 + 24 v2, --level L0..L3 y conformance:l0..l3", async () => {
    const { readFileSync } = await import("node:fs");
    const doc = readFileSync(resolve(ROOT, "docs/apw-conformance.md"), "utf8");
    expect(doc).toContain("68");
    expect(doc).toContain("--level");
    expect(doc).toContain("conformance:l0");
    expect(doc).toContain("conformance:l1");
    expect(doc).toContain("conformance:l2");
    expect(doc).toContain("conformance:l3");
    expect(doc).toContain("25 L0 + 20 L1 + 12 L2 + 11 L3");
    expect(doc).not.toContain('"version": "1.1.0"');
  });
});
