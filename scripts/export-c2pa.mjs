#!/usr/bin/env node
/**
 * Exportador C2PA de Portaless (v0.14.0, Fase R3).
 *
 * Convierte un registro APWC + linaje + evidencia PQC (hibrida, sello SLH-DSA
 * y recibo de witnessing) en:
 *   - un manifiesto de aserciones C2PA 2.x (JSON legible), y
 *   - un sidecar JUMBF (superbox ISO/IEC 19566-5) determinista y verificable
 *     por round-trip.
 *
 * Uso:
 *   node --import tsx scripts/export-c2pa.mjs --record registro.json --out salida.c2pa
 *   node --import tsx scripts/export-c2pa.mjs --record registro.json --out s.c2pa --manifest-json manifiesto.json
 *   node --import tsx scripts/export-c2pa.mjs --record registro.json --check
 *
 * `registro.json`:
 *   {
 *     "version": "0.14.0",
 *     "record": {
 *       "apwc": "...", "did": "did:apw:...", "title": "...", "author": "...",
 *       "utcTimestamp": "2026-12-05T00:00:00.000Z",
 *       "gusTimestamp": "gt-2031DY-09-14-L-12:00:00-SC-TCJ+0",
 *       "content": "cuerpo exacto publicable",
 *       "provenanceType": "manual|reviewed|auto",
 *       "lineage": [{ "version": 1, "apwc": "...", "contentHash": "..." }]
 *     },
 *     "pqc": { "hybridAlg": "ed25519+ml-dsa-65", "slhSeal": {...}, "witnessReceipt": {...} }
 *   }
 *
 * Este script vive en scripts/ a proposito: no publica ni un byte en dist/.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  buildC2paManifest,
  decodeJumbfManifest,
  encodeJumbfManifest,
} from "@portaless/pqc-crypto";

const USAGE = `Portaless C2PA exporter

Usage:
  node --import tsx scripts/export-c2pa.mjs --record <file.json> [options]

Options:
  --record <file>        registration JSON (see scripts/export-c2pa.mjs header)
  --out <file>           JUMBF sidecar output (default: <record>.c2pa)
  --manifest-json <file> also write the C2PA assertion manifest as JSON
  --profile <v2>         C2PA profile (default and only active profile: v2; emits org.verared.pqc when pqc.v2 exists)
  --check                only validate the round-trip, write nothing
  --help                 show this help
`;

function parseArgs(argv) {
  const args = { record: null, out: null, manifestJson: null, profile: "v2", check: false, help: false };
  const readValue = (index, flag) => {
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`);
    return value;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--check") args.check = true;
    else if (arg === "--record") {
      args.record = readValue(index, "--record");
      index += 1;
    } else if (arg === "--out") {
      args.out = readValue(index, "--out");
      index += 1;
    } else if (arg === "--manifest-json") {
      args.manifestJson = readValue(index, "--manifest-json");
      index += 1;
    } else if (arg === "--profile") {
      args.profile = readValue(index, "--profile");
      index += 1;
      if (args.profile === "v1") {
        throw new Error("--profile v1 is retired in v2.1.0 (V1_EMISSION_RETIRED); use --profile v2");
      }
      if (args.profile !== "v2") throw new Error("--profile must be v2");
    } else {
      throw new Error(`unknown option: ${arg}`);
    }
  }
  return args;
}

async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${error.message}\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (!args.record) {
    process.stderr.write(`--record is required\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }

  const source = JSON.parse(readFileSync(resolve(args.record), "utf8"));
  if (!source?.record) throw new Error("the record file must contain a `record` object");

  const manifest = await buildC2paManifest(
    {
      version: source.version ?? "0.0.0",
      record: source.record,
      pqc: source.pqc ?? null,
    },
    { profile: args.profile }
  );
  const sidecar = encodeJumbfManifest(manifest, { id: source.record.apwc });

  // Round-trip obligatorio: lo que se escribe tiene que volver a leerse igual.
  const decoded = decodeJumbfManifest(sidecar);
  if (JSON.stringify(decoded) !== JSON.stringify(manifest)) {
    throw new Error("JUMBF round-trip mismatch: refusing to write an unverifiable sidecar");
  }

  if (args.check) {
    process.stdout.write(
      `OK  ${source.record.apwc}  assertions=${manifest.assertions.length}  bytes=${sidecar.length}\n`
    );
    return;
  }

  const outPath = resolve(args.out ?? `${args.record.replace(/\.json$/, "")}.c2pa`);
  writeFileSync(outPath, sidecar);
  if (args.manifestJson) {
    writeFileSync(resolve(args.manifestJson), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  }
  process.stdout.write(
    `sidecar JUMBF: ${outPath} (${sidecar.length} bytes, ${manifest.assertions.length} aserciones)\n`
  );
}

try {
  await main();
} catch (error) {
  process.stderr.write(`export-c2pa failed: ${error?.message ?? error}\n`);
  process.exitCode = 1;
}
