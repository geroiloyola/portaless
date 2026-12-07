// v1.2.1 — Guarda anti-regresion del workflow de firma de releases.
//
// .github/workflows/sign-release-manifest.yml firma y adjunta
// release-manifest.json a cada release. El fallo silencioso anterior (falta el
// secreto -> ::notice:: + exit 0) permitia publicar un release OFICIAL sin
// firma y con CI en verde. Este test fija la guarda que lo impide:
//
//   - en geroiloyola/portaless la ausencia de PORTALESS_RELEASE_SIGNING_KEY es
//     un ::error:: con exit 1 (fail-closed);
//   - en un fork sigue siendo un ::notice:: con exit 0 (skip limpio).
//
// Es un test de texto a proposito: no ejecuta el workflow, garantiza que la
// guarda existe, nombra el repositorio oficial y no vuelve a permitir un exit 0
// silencioso en produccion.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "../..");
const WORKFLOW_PATH = join(root, ".github/workflows/sign-release-manifest.yml");
const OFFICIAL_REPO = "geroiloyola/portaless";

const source = readFileSync(WORKFLOW_PATH, "utf8");

/** Bloque `run: |` del paso que firma, sin el resto del workflow. */
function signingScript(text: string): string {
  const start = text.indexOf("Sign, verify and upload release-manifest.json");
  expect(start).toBeGreaterThan(-1);
  const block = text.slice(start);
  const end = block.indexOf("\n      - ", 1);
  return end === -1 ? block : block.slice(0, end);
}

const script = signingScript(source);
const lines = script.split("\n").map((line) => line.trim());

const missingKeyGuard = lines.findIndex((line) => line === 'if [ -z "${PORTALESS_RELEASE_SIGNING_KEY}" ]; then');
const OFFICIAL_GUARD = 'if [ "${REPO}" = "' + OFFICIAL_REPO + '" ]; then';
const officialGuard = lines.findIndex((line) => line === OFFICIAL_GUARD);

describe("v1.2.1 — firma de release fail-closed en el repositorio oficial", () => {
  it("el paso de firma existe y recibe el repositorio y el secreto", () => {
    expect(script).toContain("PORTALESS_RELEASE_SIGNING_KEY");
    expect(script).toContain("scripts/sign-release-manifest.mjs");
    expect(source).toContain("REPO: ${{ github.repository }}");
    expect(source).toContain("PORTALESS_RELEASE_SIGNING_KEY: ${{ secrets.PORTALESS_RELEASE_SIGNING_KEY }}");
  });

  it("detecta la ausencia del secreto antes de hacer cualquier otra cosa", () => {
    expect(missingKeyGuard).toBeGreaterThan(-1);
    // La primera sentencia del bloque es la guarda del secreto, sin pasos previos.
    const runBody = lines.slice(lines.findIndex((line) => line === "set -euo pipefail") + 1);
    const firstStatement = runBody.find((line) => line.length > 0 && !line.startsWith("#"));
    expect(firstStatement).toBe('if [ -z "${PORTALESS_RELEASE_SIGNING_KEY}" ]; then');
  });

  it("la guarda nombra el repositorio oficial y termina con exit 1", () => {
    expect(officialGuard).toBe(missingKeyGuard + 1);
    // ::error:: claro + exit 1 dentro de la rama del repositorio oficial.
    expect(lines[officialGuard + 1]).toContain("::error::");
    expect(lines[officialGuard + 1]).toContain("refusing to publish an unsigned release");
    expect(lines[officialGuard + 2]).toContain("exit 1");
  });

  it("el skip limpio (::notice:: + exit 0) queda detras de la guarda, solo para forks", () => {
    const noticeIndex = lines.findIndex((line) => line.includes("::notice::"));
    const exitZeroIndex = lines.findIndex((line, index) => index > noticeIndex && line === "exit 0");

    expect(noticeIndex).toBeGreaterThan(officialGuard);
    expect(exitZeroIndex).toBe(noticeIndex + 1);
    // Se anuncia como fork, no como "quizas oficial".
    expect(lines[noticeIndex]).toContain("fork:");
    expect(lines[noticeIndex]).toContain("${REPO}");
  });

  it("no queda ningun exit 0 alcanzable sin pasar por la guarda del repositorio oficial", () => {
    const zeroExits = lines
      .map((line, index) => ({ line, index }))
      .filter((entry) => entry.line === "exit 0");
    expect(zeroExits).toHaveLength(1);
    expect(zeroExits[0].index).toBeGreaterThan(officialGuard);
    expect(lines[officialGuard + 2]).toContain("exit 1");
  });

  it("mantiene el resto de la cadena fail-closed (tag, subida y asset verificado)", () => {
    expect(script).toContain('if [ -z "${TAG}" ]; then');
    expect(script).toContain("gh release upload");
    expect(script).toContain("is missing from release");
    expect(script).toContain("exit 1");
    // El comentario de cabecera deja de prometer un skip incondicional.
    expect(source).not.toContain("the job exits cleanly with a notice and CI stays green");
    expect(source).toContain("FAIL-CLOSED in the official repository");
  });
});
