#!/usr/bin/env node
// v0.10.0 (Fase 1A — E4): validacion CLI del Redirect manager declarativo.
//
//   node node_modules/tsx/dist/cli.mjs scripts/validate-redirects.mjs [--file src/config/redirects.json]
//
// Valida el archivo de redirects declarativos con las mismas reglas que el
// build y el middleware (rutas relativas seguras, codigos 301/302/307/308,
// sin bucles ni cadenas largas) y sale non-zero listando cada problema.
// Sin archivo -> OK (la carga es opcional en satelites).

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { normalizeDeclaredRedirects } from "../src/lib/redirects-config.ts";

const fileArg = process.argv.find((a) => a.startsWith("--file="));
const file = fileArg ? fileArg.slice("--file=".length) : "src/config/redirects.json";
const abs = resolve(process.cwd(), file);

if (!existsSync(abs)) {
  console.log(`[validate-redirects] OK: ${file} no existe (carga opcional; nada que validar).`);
  process.exit(0);
}

let raw;
try {
  raw = JSON.parse(readFileSync(abs, "utf8"));
} catch (err) {
  console.error(`[validate-redirects] ERROR: ${file} no es JSON valido: ${err.message}`);
  process.exit(1);
}

const { redirects, problems } = normalizeDeclaredRedirects(raw);
for (const problem of problems) console.error(`[validate-redirects] ${problem}`);
if (problems.length) {
  console.error(`[validate-redirects] ${file}: ${redirects.length} reglas validas, ${problems.length} problemas.`);
  process.exit(1);
}
console.log(`[validate-redirects] OK: ${file} con ${redirects.length} reglas validas.`);
redirects.forEach((rule) => console.log(`  ${rule.from} -> ${rule.to} (${rule.code})`));
