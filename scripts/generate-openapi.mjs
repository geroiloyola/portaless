#!/usr/bin/env node
// Escribe la copia estatica public/openapi.json a partir de la fuente unica
// functions/_shared/openapi.js.
//
//   node scripts/generate-openapi.mjs
//
// Para que sirve: un sitio servido sin Functions (GitHub Pages / build estatico)
// publica igualmente el documento OpenAPI 3.1, sin inventar una segunda copia a
// mano. tests/unit/api-keys-and-content-api.test.ts compara ambas para que no
// deriven en silencio.

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OPENAPI_DOCUMENT } from "../functions/_shared/openapi.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, "..");
const outputPath = join(rootDir, "public", "openapi.json");

writeFileSync(outputPath, `${JSON.stringify(OPENAPI_DOCUMENT, null, 2)}\n`, "utf-8");
console.log(`public/openapi.json generado (OpenAPI ${OPENAPI_DOCUMENT.openapi}, v${OPENAPI_DOCUMENT.info.version}).`);
