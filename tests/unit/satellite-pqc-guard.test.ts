// v0.9.0 — Guardia anti-regresión satélite: NINGÚN archivo bajo src/
// (cubierto por corePaths del core-manifest) puede importar
// @noble/post-quantum, @portaless/pqc-crypto ni ninguna otra dependencia
// criptográfica externa que no exista ya en los sitios satélites estáticos.
// La cripto poscuántica vive exclusivamente en packages/pqc-crypto,
// functions/ y scripts/.

import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "../..");

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) results.push(...walkFiles(full));
    else results.push(full);
  }
  return results;
}

/** Elimina comentarios de bloque y de línea: solo debe matchear código real. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^\s*\/\/.*$/gm, " ");
}

const FORBIDDEN_IMPORT_RE =
  /(?:from\s+|import\s*\(?\s*["']|require\s*\(\s*["'])(@noble\/post-quantum[^"']*|@portaless\/pqc-crypto[^"']*|@noble\/curves[^"']*|@noble\/hashes[^"']*|@noble\/ciphers[^"']*)["']/;

describe("Guardia satélite PQC: src/ queda libre de dependencias poscuánticas", () => {
  it("ningún archivo de src/ importa @noble/* ni @portaless/pqc-crypto", () => {
    const srcFiles = walkFiles(join(root, "src")).filter((f) => /\.(ts|tsx|astro|mjs|js|mts|cts)$/.test(f));
    expect(srcFiles.length).toBeGreaterThan(100);
    const offenders: string[] = [];
    for (const file of srcFiles) {
      const code = stripComments(readFileSync(file, "utf8"));
      const match = code.match(FORBIDDEN_IMPORT_RE);
      if (match) offenders.push(`${file}: ${match[1]}`);
    }
    expect(offenders, `Imports PQC prohibidos en src/:\n${offenders.join("\n")}`).toEqual([]);
  });

  it("las funciones del middleware PQC viven solo en functions/, packages/ o scripts/", () => {
    const pqcModules = [
      "functions/_shared/pqc-hybrid.js",
      "functions/_shared/pqc-node-keys.js",
      "functions/_shared/federation-pqc.js",
      "functions/_shared/provenance-pqc.js",
      "functions/_shared/bot-auth-pqc.js",
      "packages/pqc-crypto/src/index.ts",
    ];
    const missing = pqcModules.filter((rel) => !existsSync(join(root, rel)));
    expect(missing, `Módulos PQC del core que deberían existir: ${missing.join(", ")}`).toEqual([]);
  });

  it("@portaless/pqc-crypto NO está en los corePaths del core-manifest (nunca se envía a satélites)", () => {
    const manifest = JSON.parse(readFileSync(join(root, "core-manifest.json"), "utf8"));
    const corePaths: string[] = manifest.corePaths ?? [];
    expect(corePaths.some((p) => p.includes("pqc-crypto"))).toBe(false);
    expect(corePaths.some((p) => p.includes("pqc-hybrid"))).toBe(false);
  });
});
