#!/usr/bin/env node
/**
 * Genera spec/conformance-vectors/apw-apwc-1.0.json (v0.14.0, Fase R3).
 *
 * El JSON es un conjunto NORMATIVO e independiente del runtime JS: entradas
 * exactas, bytes canonicos, claves PUBLICAS, firmas verificables y el
 * resultado esperado, de modo que un implementador en Rust, Go o Python pueda
 * validarlo sin ejecutar JavaScript.
 *
 * Reglas:
 *   - Toda la clave privada se genera EN RUNTIME (node:crypto para Ed25519,
 *     @noble/post-quantum para ML-DSA-65 y SLH-DSA) y se descarta: al JSON
 *     solo viaja material publico (claves publicas, mensajes, hashes, firmas).
 *   - Los valores esperados NO se escriben a mano: se calculan con la
 *     implementacion de referencia (evaluateStaticVector de la suite), asi que
 *     cualquier deriva futura del codigo rompe `npm run conformance:apw`.
 *
 * Uso:
 *   node --import tsx scripts/generate-conformance-vectors.mjs
 *   npm run generate:conformance-vectors
 */

import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";
import {
  PQC_HYBRID_ALG,
  SLH_DSA_ALG,
  SLH_SEAL_DOMAIN,
  SLH_SEAL_SCHEMA,
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalGusSealPayload,
  computeKeyCommitment,
  computeSealHash,
  createEd25519DidKeySigner,
  domainSeparatedMessage,
  generateHybridKeyPair,
  generateSlhKeyPair,
  hashLeaf,
  buildInclusionProof,
  merkleRoot,
  signDidKeyEvent,
} from "@portaless/pqc-crypto";
import { APWC_BASE58_ALPHABET, computeContentHash, generateApwc } from "../src/lib/apwc.ts";
import { formatGusCanonicalFromUtcDate } from "../src/lib/gus-time.ts";
import { STATIC_VECTOR_SET_ID, evaluateStaticVector } from "./apw-conformance.mjs";

const _te = new TextEncoder();

function formatGusTimestampV1Utc(input) {
  if (input === null || input === undefined || input === "") return null;
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return null;
  return `gt-${formatGusCanonicalFromUtcDate(date)}`;
}

/**
 * NOTE (P3-03 / audit transparency):
 * Local helpers `signHybridV1` and `sealGusTimestamp` exist EXCLUSIVELY to
 * regenerate the read-only historical v1 regression vector corpus
 * (`spec/conformance-vectors/apw-apwc-1.0.json`). They are intentionally NOT
 * exported and are NEVER executed in production paths — v1 emission APIs were
 * retired from `@portaless/pqc-crypto` in v2.1.0.
 */
async function signHybridV1(input) {
  const message = domainSeparatedMessage(input.domain, input.payload);
  const edKey = await crypto.subtle.importKey("jwk", input.ed25519PrivateKeyJwk, { name: "Ed25519" }, false, ["sign"]);
  const edSig = new Uint8Array(await crypto.subtle.sign("Ed25519", edKey, message));
  const mlSig = ml_dsa65.sign(message, base64UrlToBytes(input.mlDsa65SecretKeyB64u));
  return { alg: PQC_HYBRID_ALG, ed25519: bytesToBase64Url(edSig), mlDsa65: bytesToBase64Url(mlSig) };
}
async function sealGusTimestamp(input) {
  const message = _te.encode(`${SLH_SEAL_DOMAIN}\u0000${canonicalGusSealPayload(input)}`);
  const signature = slh_dsa_sha2_128s.sign(message, base64UrlToBytes(input.secretKeyB64u));
  return {
    schema: SLH_SEAL_SCHEMA,
    alg: SLH_DSA_ALG,
    subjectDid: input.subjectDid,
    contentHash: input.contentHash,
    gusTimestamp: input.gusTimestamp,
    utcTimestamp: input.utcTimestamp,
    version: input.version,
    keyId: input.keyId,
    signature: bytesToBase64Url(signature),
  };
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = join(ROOT, "spec/conformance-vectors/apw-apwc-1.0.json");

const DID = "did:apw:nodo.example";
const OCCURRED = "2026-12-05T00:00:00.000Z";
const PROVENANCE_DOMAIN = "apw-provenance";

/** Cambia el ultimo caracter (checksum) por otro del mismo alfabeto. */
function tamperApwcChecksum(code) {
  const last = code.slice(-1);
  const replacement = [...APWC_BASE58_ALPHABET].find((ch) => ch !== last);
  return `${code.slice(0, -1)}${replacement}`;
}

async function ed25519Key() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" });
  return {
    publicKey: String(jwk.x),
    publicKeyJwk: { kty: "OKP", crv: "Ed25519", x: String(jwk.x) },
    privateKeyJwk: privateKey.export({ format: "jwk" }),
  };
}

function flipMiddle(value) {
  const index = Math.floor(value.length / 2);
  const current = value[index];
  const replacement = current === "A" ? "B" : "A";
  return `${value.slice(0, index)}${replacement}${value.slice(index + 1)}`;
}

// ---------------------------------------------------------------- did:apw log

async function didKeyLogVectors() {
  const key1 = await ed25519Key();
  const key2 = await ed25519Key();
  const attacker = await ed25519Key();
  const commitment2 = await computeKeyCommitment({ ed25519PublicKey: key2.publicKey });
  const attackerCommitment = await computeKeyCommitment({ ed25519PublicKey: attacker.publicKey });

  const inception = await signDidKeyEvent(
    {
      seq: 0,
      did: DID,
      eventType: "inception",
      prevEventHash: null,
      ed25519PublicKey: key1.publicKey,
      nextKeyCommitment: commitment2,
      occurredAt: OCCURRED,
    },
    [createEd25519DidKeySigner(`${DID}#key-1`, key1.privateKeyJwk)]
  );
  const rotation = await signDidKeyEvent(
    {
      seq: 1,
      did: DID,
      eventType: "rotation",
      prevEventHash: inception.eventHash,
      ed25519PublicKey: key2.publicKey,
      nextKeyCommitment: null,
      occurredAt: OCCURRED,
    },
    [
      createEd25519DidKeySigner(`${DID}#key-1`, key1.privateKeyJwk),
      createEd25519DidKeySigner(`${DID}#key-2`, key2.privateKeyJwk),
    ]
  );
  const revocation = await signDidKeyEvent(
    {
      seq: 2,
      did: DID,
      eventType: "revocation",
      prevEventHash: rotation.eventHash,
      ed25519PublicKey: key2.publicKey,
      nextKeyCommitment: null,
      reason: "key_compromise",
      occurredAt: OCCURRED,
    },
    [createEd25519DidKeySigner(`${DID}#key-2`, key2.privateKeyJwk)]
  );

  // Rotacion que intenta sustituir la clave prometida por otra del atacante.
  const swapped = await signDidKeyEvent(
    {
      seq: 1,
      did: DID,
      eventType: "rotation",
      prevEventHash: inception.eventHash,
      ed25519PublicKey: attacker.publicKey,
      nextKeyCommitment: null,
      occurredAt: OCCURRED,
    },
    [
      createEd25519DidKeySigner(`${DID}#key-1`, key1.privateKeyJwk),
      createEd25519DidKeySigner(`${DID}#key-2`, attacker.privateKeyJwk),
    ]
  );

  return [
    {
      id: "did-apw.keylog.inception-rotation-revocation",
      area: "did-apw",
      kind: "positive",
      title: "cadena inception -> rotation -> revocation verificada",
      check: "did.keylog.verify",
      input: { events: [inception, rotation, revocation], expectedCommitment: commitment2 },
    },
    {
      id: "did-apw.keylog.next-key-commitment-swap",
      area: "did-apw",
      kind: "negative",
      title: "rotacion que no cumple nextKeyCommitment (clave del atacante)",
      check: "did.keylog.verify",
      input: { events: [inception, swapped], expectedCommitment: attackerCommitment },
    },
    {
      id: "did-apw.keylog.one-byte-tamper",
      area: "did-apw",
      kind: "negative",
      title: "un byte alterado en occurred_at rompe el event_hash",
      check: "did.keylog.verify",
      input: {
        events: [{ ...inception, occurredAt: "2026-12-05T00:00:01.000Z" }, rotation],
      },
    },
    {
      id: "did-apw.keylog.seq-gap",
      area: "did-apw",
      kind: "negative",
      title: "salto de seq en el log (evento ausente)",
      check: "did.keylog.verify",
      input: { events: [inception, revocation] },
    },
  ];
}

// -------------------------------------------------------------- hybrid proofs

async function hybridVectors() {
  const identity = await generateHybridKeyPair();
  const payload = await computeContentHash("portaless conformance vector");
  const envelope = await signHybridV1({
    domain: PROVENANCE_DOMAIN,
    payload,
    ed25519PrivateKeyJwk: identity.ed25519.privateKeyJwk,
    mlDsa65SecretKeyB64u: identity.mlDsa65.secretKeyB64u,
  });
  const downgraded = { alg: "ed25519", ed25519: envelope.ed25519 };
  const tampered = { ...envelope, mlDsa65: flipMiddle(envelope.mlDsa65) };
  const otherIdentity = await generateHybridKeyPair();
  const base = {
    domain: PROVENANCE_DOMAIN,
    payload,
    ed25519PublicKeyJwk: {
      kty: "OKP",
      crv: "Ed25519",
      x: String(identity.ed25519.publicKeyJwk.x),
    },
    mlDsa65PublicKeyB64u: identity.mlDsa65.publicKeyB64u,
  };
  return [
    {
      id: "hybrid.verify.valid",
      area: "hybrid-signatures",
      kind: "positive",
      title: "sobre hibrido valido (dominio apw-provenance)",
      check: "hybrid.verify",
      input: { ...base, envelope, requirePqc: true },
    },
    {
      id: "hybrid.verify.one-byte-tamper",
      area: "hybrid-signatures",
      kind: "negative",
      title: "un byte alterado en la mitad ML-DSA-65",
      check: "hybrid.verify",
      input: { ...base, envelope: tampered, requirePqc: true },
    },
    {
      id: "hybrid.verify.downgrade-rejected",
      area: "hybrid-signatures",
      kind: "negative",
      title: "sobre degradado a ed25519-only con requirePqc",
      check: "hybrid.verify",
      input: { ...base, envelope: downgraded, requirePqc: true },
    },
    {
      id: "hybrid.verify.wrong-key",
      area: "hybrid-signatures",
      kind: "negative",
      title: "clave ML-DSA-65 de otro firmante",
      check: "hybrid.verify",
      input: {
        ...base,
        envelope,
        mlDsa65PublicKeyB64u: otherIdentity.mlDsa65.publicKeyB64u,
        requirePqc: true,
      },
    },
  ];
}

// ------------------------------------------------------------- SLH-DSA + tlog

async function witnessVectors() {
  const slh = await generateSlhKeyPair("slh-conformance-1");
  const gusTimestamp = formatGusTimestampV1Utc("2026-12-05T00:00:00.000Z");
  const contentHash = await computeContentHash("sello SLH-DSA de conformidad");
  const seal = await sealGusTimestamp({
    subjectDid: DID,
    contentHash,
    gusTimestamp,
    utcTimestamp: "2026-12-05T00:00:00.000Z",
    version: 1,
    keyId: slh.keyId,
    secretKeyB64u: slh.secretKeyB64u,
  });
  const expected = { subjectDid: DID, contentHash, gusTimestamp };
  const sealHash = await computeSealHash(seal);

  const leaves = [await hashLeaf("hoja-0"), sealHash, await hashLeaf("hoja-2")];
  const rootHash = await merkleRoot(leaves);
  const auditPath = await buildInclusionProof(leaves, 1);
  const tamperedPath = [await hashLeaf("hoja-falsa"), ...auditPath.slice(1)];

  return [
    {
      id: "slh.seal.valid",
      area: "slh-dsa-seals",
      kind: "positive",
      title: "sello SLH-DSA ligado a (subjectDid + contentHash + gt-*)",
      check: "slh.verifySeal",
      input: { seal, publicKeyB64u: slh.publicKeyB64u, expected },
    },
    {
      id: "slh.seal.gt-shift",
      area: "slh-dsa-seals",
      kind: "negative",
      title: "sello verificado contra un gt-* distinto",
      check: "slh.verifySeal",
      input: {
        seal,
        publicKeyB64u: slh.publicKeyB64u,
        expected: { ...expected, gusTimestamp: formatGusTimestampV1Utc("2026-12-05T00:00:01.000Z") },
      },
    },
    {
      id: "slh.seal.content-hash-tamper",
      area: "slh-dsa-seals",
      kind: "negative",
      title: "contenido alterado tras sellar",
      check: "slh.verifySeal",
      input: {
        seal,
        publicKeyB64u: slh.publicKeyB64u,
        expected: { ...expected, contentHash: await computeContentHash("contenido alterado") },
      },
    },
    {
      id: "witness.seal-hash",
      area: "witness-merkle",
      kind: "positive",
      title: "sealHash canonico del sello (lo unico que se envia al testigo)",
      check: "witness.sealHash",
      input: { seal },
    },
    {
      id: "witness.inclusion-proof.valid",
      area: "witness-merkle",
      kind: "positive",
      title: "prueba de inclusion RFC 6962 de la hoja 1",
      check: "witness.inclusionProof",
      input: { leafHash: sealHash, leafIndex: 1, treeSize: leaves.length, auditPath, rootHash },
    },
    {
      id: "witness.inclusion-proof.tampered",
      area: "witness-merkle",
      kind: "negative",
      title: "prueba de inclusion con un nodo hermano alterado",
      check: "witness.inclusionProof",
      input: { leafHash: sealHash, leafIndex: 1, treeSize: leaves.length, auditPath: tamperedPath, rootHash },
    },
  ];
}

// ------------------------------------------------------------- RFC 9421 dict

function rfc9421Vectors() {
  const created = 1_800_000_000;
  const single =
    `sig1=("@method" "@authority" "@path" "content-digest");created=${created};keyid="did:web:agent.example";alg="ed25519";nonce="n1"`;
  const labels = `a.sig1=:AAAA:, a*sig2=:BBBB:, sig3=:CCCC:`;
  return [
    {
      id: "rfc9421.signature-base.single-label",
      area: "rfc9421-multilabel",
      kind: "positive",
      title: "signature base exacto de un label Ed25519",
      check: "rfc9421.signatureBase",
      input: {
        url: "https://node.example/trust/site",
        method: "POST",
        headers: { "content-digest": "sha-256=:AAAA:" },
        signatureInput: single,
      },
    },
    {
      id: "rfc9421.signature-base.multi-label-ed25519",
      area: "rfc9421-multilabel",
      kind: "positive",
      title: "signature base del label Ed25519 dentro de un diccionario de dos",
      check: "rfc9421.signatureBase",
      input: {
        url: "https://node.example/trust/site",
        method: "POST",
        headers: { "content-digest": "sha-256=:AAAA:" },
        signatureInput: `${single}, sig2=("@method" "@authority");created=${created};keyid="did:web:agent.example";alg="ml-dsa-65"`,
        label: "sig1",
      },
    },
    {
      id: "rfc9421.signature-value.special-labels",
      area: "rfc9421-multilabel",
      kind: "positive",
      title: "labels con `.` y `*` son literales en el diccionario de firmas",
      check: "rfc9421.signatureValue",
      input: { header: labels, label: "a*sig2" },
    },
    {
      id: "rfc9421.signature-value.no-partial-match",
      area: "rfc9421-multilabel",
      kind: "negative",
      title: "`sig3` no casa de forma parcial dentro de otro label",
      check: "rfc9421.signatureValue",
      input: { header: labels, label: "sig" },
    },
  ];
}

// ------------------------------------------------------------------- apwc/gus

async function apwcAndGusVectors() {
  const code = await generateApwc({
    host: "github_pages",
    entity: "publication",
    channel: "web_studio",
    customTimestamp: 1_800_000_000,
  });
  return [
    {
      id: "apwc.validate.valid",
      area: "apwc-1.0",
      kind: "positive",
      title: "codigo APWC 1.0 valido (longitud, checksum, prefijo)",
      check: "apwc.validate",
      input: { code },
    },
    {
      id: "apwc.validate.bad-checksum",
      area: "apwc-1.0",
      kind: "negative",
      title: "checksum alterado en un codigo APWC",
      check: "apwc.validate",
      input: { code: tamperApwcChecksum(code) },
    },
    {
      id: "apwc.content-hash",
      area: "apwc-1.0",
      kind: "positive",
      title: "contentHash sha256: normalizado",
      check: "apwc.contentHash",
      input: { body: "conformance vector body" },
    },
    {
      id: "apwc.canonical-json",
      area: "apwc-1.0",
      kind: "positive",
      title: "JSON canonico estable (claves ordenadas, sin espacios)",
      check: "apwc.canonicalJson",
      input: { value: { b: [1, 2], a: "x", c: { z: true, y: null } } },
    },
    {
      id: "gus.format.reference",
      area: "gus-gt",
      kind: "positive",
      title: "UTC -> gt-* canonico (Gerarion)",
      check: "gus.format",
      input: { utc: "2026-11-25T12:00:00.000Z" },
    },
    {
      id: "gus.format.leap-day",
      area: "gus-gt",
      kind: "positive",
      title: "UTC -> gt-* en 29 de febrero",
      check: "gus.format",
      input: { utc: "2028-02-29T23:59:59.000Z" },
    },
    {
      id: "gus.valid.canonical",
      area: "gus-gt",
      kind: "positive",
      title: "gt-* canonico aceptado",
      check: "gus.valid",
      input: { gt: formatGusTimestampV1Utc("2026-11-25T12:00:00.000Z") },
    },
    {
      id: "gus.valid.iso-rejected",
      area: "gus-gt",
      kind: "negative",
      title: "un ISO-8601 no es un gt-* canonico",
      check: "gus.valid",
      input: { gt: "2026-11-25T12:00:00Z" },
    },
  ];
}

// --------------------------------------------------------------------- main

async function main() {
  const templates = [
    ...(await apwcAndGusVectors()),
    ...(await didKeyLogVectors()),
    ...rfc9421Vectors(),
    ...(await hybridVectors()),
    ...(await witnessVectors()),
  ];

  const vectors = [];
  for (const template of templates) {
    const expected = await evaluateStaticVector(template);
    vectors.push({ ...template, expected });
  }

  const document = {
    vectorSet: STATIC_VECTOR_SET_ID,
    version: "1.0.0",
    suite: "apw-apwc-1.0",
    description:
      "Vectores normativos APW/APWC 1.0 para implementadores en cualquier lenguaje. Solo material publico: claves publicas, mensajes canonicos, hashes y firmas verificables. Generado con scripts/generate-conformance-vectors.mjs; los valores esperados se calculan con la implementacion de referencia.",
    generatedBy: "scripts/generate-conformance-vectors.mjs",
    areas: [...new Set(vectors.map((vector) => vector.area))],
    vectorCount: vectors.length,
    vectors,
  };

  mkdirSync(dirname(OUTPUT), { recursive: true });
  writeFileSync(OUTPUT, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  process.stdout.write(
    `vectores normativos escritos en ${OUTPUT} (${vectors.length} vectores, ${document.areas.length} areas)\n`
  );
}

await main();
