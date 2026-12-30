// v0.14.0 (Fase R3) — Witnessing / Transparency Log para sellos SLH-DSA.
//
// Un sello SLH-DSA prueba integridad respecto al nodo. Un recibo de un testigo
// externo anade EXISTENCIA TEMPORAL verificable por terceros: el nodo no puede
// antedatar `gt-*` / utcTimestamp sin romper la prueba de inclusion.
//
// Construccion (RFC 6962, Certificate Transparency):
//   hashLeaf(leaf)  = SHA-256(0x00 || leaf)
//   hashNode(l, r)  = SHA-256(0x01 || l || r)
//   MTH vacio = SHA-256(""); MTH de n hojas parte en la mayor potencia de 2
//   menor que n (el mismo arbol que usan Sigstore/C2SP y los testigos APW).
//
// Modulo puro: solo Web Crypto y @noble (carga perezosa) via ./hybrid.js. La
// salida a la red vive en functions/_shared/slh-witness.js, que pasa
// obligatoriamente por la guarda anti-SSRF.

import {
  base64UrlToBytes,
  bytesToBase64Url,
  domainSeparatedMessage,
  verifyMlDsa65,
} from "./hybrid.js";
import { canonicalJsonStable } from "./did-key-log.js";

export const WITNESS_RECEIPT_VERSION = "apw-witness/v1";
/** Dominio de firma del testigo (debe existir en PQC_DOMAINS). */
export const WITNESS_DOMAIN = "apw-witness" as const;
export const WITNESS_SIGNATURE_ALGS = Object.freeze(["ed25519", "ed25519+ml-dsa-65"] as const);
export type WitnessSignatureAlg = (typeof WITNESS_SIGNATURE_ALGS)[number];
/** RFC 6962 domain separation bytes: 0x00 for leaves, 0x01 for interior nodes. */
export const RFC6962_LEAF_DOMAIN_BYTE = 0x00;
export const RFC6962_NODE_DOMAIN_BYTE = 0x01;

export type WitnessReason =
  | "ok"
  | "invalid_receipt"
  | "invalid_leaf_hash"
  | "invalid_merkle_leaf_domain"
  | "invalid_audit_path"
  | "inclusion_proof_failed"
  | "seal_hash_mismatch"
  | "gus_timestamp_mismatch"
  | "witness_signature_invalid"
  | "witness_key_missing"
  | "temporal_incoherence"
  | "pqc_downgrade_rejected"
  | "pqc_unavailable";

export interface SlhWitnessReceipt {
  receiptVersion: typeof WITNESS_RECEIPT_VERSION;
  /** SHA-256 hex del sello SLH-DSA canonico (nunca el contenido privado). */
  sealHash: string;
  gusTimestamp: string;
  witnessId: string;
  logOrigin: string;
  treeSize: number;
  leafIndex: number;
  rootHash: string;
  /** Ruta de auditoria RFC 6962: hashes hermanos en hex, de hoja a raiz. */
  auditPath: string[];
  witnessedAt: string;
  witnessAlg: WitnessSignatureAlg;
  /** Firma Ed25519 (base64url) sobre el payload canonico del recibo. */
  witnessSignature: string;
  /** Mitad ML-DSA-65 (base64url) cuando witnessAlg es hibrido. */
  mlDsa65Signature?: string;
}

const textEncoder = new TextEncoder();
const HEX_RE = /^[0-9a-f]{64}$/;

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function fromHex(hex: string): Uint8Array | null {
  if (typeof hex !== "string" || hex.length % 2 !== 0 || !/^[0-9a-f]*$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource));
}

/**
 * SHA-256 de un mensaje (hex). NO se exporta: hybrid.ts exporta un sha256Hex
 * semánticamente idéntico y los star exports de index.ts colisionaban con este
 * nombre, lo que rompía el linking ESM real de Node (p. ej. al importar
 * functions/_shared/provenance-pqc.js en Modo Nodo). Uso interno solamente;
 * los consumidores usan el sha256Hex de hybrid.ts (misma semántica).
 */
async function sha256Hex(message: string | Uint8Array): Promise<string> {
  const bytes = typeof message === "string" ? textEncoder.encode(message) : message;
  return toHex(await sha256(bytes));
}

/** hashLeaf RFC 6962: SHA-256(0x00 || leaf). */
export async function hashLeaf(leaf: string | Uint8Array): Promise<string> {
  const bytes = typeof leaf === "string" ? textEncoder.encode(leaf) : leaf;
  const buffer = new Uint8Array(1 + bytes.length);
  buffer[0] = RFC6962_LEAF_DOMAIN_BYTE;
  buffer.set(bytes, 1);
  return toHex(await sha256(buffer));
}

/** hashNode RFC 6962: SHA-256(0x01 || left || right). */
export async function hashNode(leftHex: string, rightHex: string): Promise<string> {
  const left = fromHex(leftHex);
  const right = fromHex(rightHex);
  if (!left || !right) throw new Error("hashNode: hex expected");
  const buffer = new Uint8Array(1 + left.length + right.length);
  buffer[0] = RFC6962_NODE_DOMAIN_BYTE;
  buffer.set(left, 1);
  buffer.set(right, 1 + left.length);
  return toHex(await sha256(buffer));
}

/** Mayor potencia de 2 estrictamente menor que n (split de RFC 6962). */
function splitPoint(n: number): number {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

/** Merkle Tree Hash (MTH) de RFC 6962 sobre hashes de hoja ya calculados. */
export async function merkleRoot(leafHashes: string[]): Promise<string> {
  if (!Array.isArray(leafHashes)) throw new Error("merkleRoot: leafHashes must be an array");
  if (leafHashes.length === 0) return toHex(await sha256(new Uint8Array(0)));
  if (leafHashes.length === 1) return leafHashes[0];
  const k = splitPoint(leafHashes.length);
  const left = await merkleRoot(leafHashes.slice(0, k));
  const right = await merkleRoot(leafHashes.slice(k));
  return hashNode(left, right);
}

/** Ruta de auditoria (audit path) de la hoja `index` en un arbol de n hojas. */
export async function buildInclusionProof(leafHashes: string[], index: number): Promise<string[]> {
  if (!Array.isArray(leafHashes) || leafHashes.length === 0) throw new Error("buildInclusionProof: empty tree");
  if (!Number.isInteger(index) || index < 0 || index >= leafHashes.length) {
    throw new Error(`buildInclusionProof: index ${index} out of range`);
  }
  if (leafHashes.length === 1) return [];
  const k = splitPoint(leafHashes.length);
  if (index < k) {
    const path = await buildInclusionProof(leafHashes.slice(0, k), index);
    path.push(await merkleRoot(leafHashes.slice(k)));
    return path;
  }
  const path = await buildInclusionProof(leafHashes.slice(k), index - k);
  path.push(await merkleRoot(leafHashes.slice(0, k)));
  return path;
}

/**
 * Verifica una prueba de inclusion RFC 6962 (algoritmo oficial con fn/sn).
 * Cualquier byte alterado en el audit path o en la raiz => false.
 */
export async function verifyInclusionProof(input: {
  leafHash: string;
  leafIndex: number;
  treeSize: number;
  auditPath: string[];
  rootHash: string;
}): Promise<boolean> {
  const { leafIndex, treeSize, auditPath, rootHash } = input ?? ({} as never);
  if (!HEX_RE.test(String(input?.leafHash)) || !HEX_RE.test(String(rootHash))) return false;
  if (!Number.isInteger(leafIndex) || !Number.isInteger(treeSize)) return false;
  if (treeSize < 1 || leafIndex < 0 || leafIndex >= treeSize) return false;
  if (!Array.isArray(auditPath) || auditPath.some((node) => !HEX_RE.test(String(node)))) return false;

  let fn = leafIndex;
  let sn = treeSize - 1;
  let r = input.leafHash;
  for (const sibling of auditPath) {
    if (sn === 0) return false;
    if ((fn & 1) === 1 || fn === sn) {
      r = await hashNode(sibling, r);
      if ((fn & 1) === 0) {
        while ((fn & 1) === 0 && fn !== 0) {
          fn >>= 1;
          sn >>= 1;
        }
      }
    } else {
      r = await hashNode(r, sibling);
    }
    fn >>= 1;
    sn >>= 1;
  }
  return sn === 0 && r === rootHash;
}

/**
 * Verificacion RFC 6962 desde datos crudos de hoja con comprobacion explicita
 * del byte de dominio 0x00 (rechaza 0x01 / segundo preimagen fail-closed).
 */
export async function verifyRfc6962LeafInclusion(input: {
  leafData: string | Uint8Array;
  leafDomainByte?: number | string;
  leafIndex: number;
  treeSize: number;
  auditPath: string[];
  rootHash: string;
}): Promise<{ valid: boolean; reason: WitnessReason }> {
  if (input?.leafDomainByte !== undefined) {
    const normalized =
      typeof input.leafDomainByte === "string"
        ? Number.parseInt(input.leafDomainByte.trim(), 16)
        : input.leafDomainByte;
    if (normalized !== RFC6962_LEAF_DOMAIN_BYTE) {
      return { valid: false, reason: "invalid_merkle_leaf_domain" };
    }
  }
  const leafHash = await hashLeaf(input.leafData);
  const ok = await verifyInclusionProof({
    leafHash,
    leafIndex: input.leafIndex,
    treeSize: input.treeSize,
    auditPath: input.auditPath,
    rootHash: input.rootHash,
  });
  return ok ? { valid: true, reason: "ok" } : { valid: false, reason: "inclusion_proof_failed" };
}

/** SHA-256 hex del sello SLH-DSA canonico: lo unico que se envia al testigo. */
export async function computeSealHash(seal: unknown): Promise<string> {
  return sha256Hex(canonicalJsonStable(seal));
}

/** Payload canonico del recibo (lo que firma el testigo, sin su firma). */
export function canonicalWitnessReceiptPayload(receipt: SlhWitnessReceipt): string {
  return canonicalJsonStable({
    receiptVersion: receipt.receiptVersion,
    sealHash: receipt.sealHash,
    gusTimestamp: receipt.gusTimestamp,
    witnessId: receipt.witnessId,
    logOrigin: receipt.logOrigin,
    treeSize: receipt.treeSize,
    leafIndex: receipt.leafIndex,
    rootHash: receipt.rootHash,
    auditPath: receipt.auditPath,
    witnessedAt: receipt.witnessedAt,
    witnessAlg: receipt.witnessAlg,
  });
}

/**
 * Construye el recibo firmado por el testigo (lado del testigo o de un test).
 * `signers` permite Ed25519 y, opcionalmente, ML-DSA-65 (testigo hibrido).
 */
export async function buildWitnessReceipt(input: {
  sealHash: string;
  gusTimestamp: string;
  witnessId: string;
  logOrigin: string;
  treeSize: number;
  leafIndex: number;
  rootHash: string;
  auditPath: string[];
  witnessedAt: string;
  signers: {
    ed25519?: (bytes: Uint8Array) => Promise<Uint8Array> | Uint8Array;
    mlDsa65?: (bytes: Uint8Array) => Promise<Uint8Array> | Uint8Array;
  };
}): Promise<SlhWitnessReceipt> {
  const base: SlhWitnessReceipt = {
    receiptVersion: WITNESS_RECEIPT_VERSION,
    sealHash: input.sealHash,
    gusTimestamp: input.gusTimestamp,
    witnessId: input.witnessId,
    logOrigin: input.logOrigin,
    treeSize: input.treeSize,
    leafIndex: input.leafIndex,
    rootHash: input.rootHash,
    auditPath: [...input.auditPath],
    witnessedAt: input.witnessedAt,
    witnessAlg: input.signers.mlDsa65 ? "ed25519+ml-dsa-65" : "ed25519",
    witnessSignature: "",
  };
  const message = domainSeparatedMessage(WITNESS_DOMAIN, canonicalWitnessReceiptPayload(base));
  if (!input.signers.ed25519) throw new Error("buildWitnessReceipt: an ed25519 signer is required");
  base.witnessSignature = bytesToBase64Url(new Uint8Array(await input.signers.ed25519(message)));
  if (input.signers.mlDsa65) {
    base.mlDsa65Signature = bytesToBase64Url(new Uint8Array(await input.signers.mlDsa65(message)));
  }
  return base;
}

async function verifyEd25519(publicKeyB64u: string, message: Uint8Array, signatureB64u: string): Promise<boolean> {
  const raw = base64UrlToBytes(publicKeyB64u);
  const sig = base64UrlToBytes(signatureB64u);
  if (!raw || raw.length !== 32 || !sig) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      raw as unknown as BufferSource,
      { name: "Ed25519" } as Algorithm,
      false,
      ["verify"]
    );
    return await crypto.subtle.verify("Ed25519", key, sig as unknown as BufferSource, message as unknown as BufferSource);
  } catch {
    return false;
  }
}

/**
 * Verificacion estricta de un recibo de witnessing (fail-closed):
 *   1. forma del recibo y hashes bien formados,
 *   2. anti-downgrade PQC obligatorio cuando hay ML-DSA-65 pineada o requirePqc,
 *   3. `sealHash` / `gusTimestamp` esperados,
 *   4. prueba de inclusion Merkle RFC 6962 con prefijo de hoja 0x00 contra `rootHash`,
 *   5. firma del testigo contra su clave publica pineada (Ed25519 o hibrida),
 *   6. coherencia temporal con el sello (`notBefore`, si se conoce).
 */
export async function verifyWitnessReceipt(input: {
  receipt: SlhWitnessReceipt | Record<string, unknown> | null | undefined;
  witnessPublicKey: { ed25519?: string | null; mlDsa65?: string | null };
  expectedSealHash?: string | null;
  expectedGusTimestamp?: string | null;
  notBefore?: string | null;
  requirePqc?: boolean;
}): Promise<{ valid: boolean; reason: WitnessReason }> {
  const receipt = input?.receipt as SlhWitnessReceipt | null | undefined;
  if (!receipt || typeof receipt !== "object") return { valid: false, reason: "invalid_receipt" };
  if (receipt.receiptVersion !== WITNESS_RECEIPT_VERSION) return { valid: false, reason: "invalid_receipt" };
  if (!HEX_RE.test(String(receipt.sealHash)) || !HEX_RE.test(String(receipt.rootHash))) {
    return { valid: false, reason: "invalid_receipt" };
  }
  if (typeof receipt.witnessSignature !== "string" || !receipt.witnessSignature) {
    return { valid: false, reason: "invalid_receipt" };
  }
  if (!WITNESS_SIGNATURE_ALGS.includes(receipt.witnessAlg)) return { valid: false, reason: "invalid_receipt" };
  if (typeof receipt.witnessId !== "string" || !receipt.witnessId) return { valid: false, reason: "invalid_receipt" };
  if (typeof receipt.logOrigin !== "string" || !receipt.logOrigin) return { valid: false, reason: "invalid_receipt" };
  if (typeof receipt.witnessedAt !== "string" || Number.isNaN(Date.parse(receipt.witnessedAt))) {
    return { valid: false, reason: "invalid_receipt" };
  }

  // Anti-downgrade PQC (VERAPQC): si el testigo tiene clave ML-DSA-65 pineada
  // o la politica exige PQC, un sobre Ed25519-only se rechaza fail-closed.
  const expectsHybrid =
    Boolean(typeof input.witnessPublicKey?.mlDsa65 === "string" && input.witnessPublicKey.mlDsa65.trim()) ||
    input.requirePqc === true;
  if (expectsHybrid && receipt.witnessAlg !== "ed25519+ml-dsa-65") {
    return { valid: false, reason: "pqc_downgrade_rejected" };
  }

  if (input.expectedSealHash && receipt.sealHash !== input.expectedSealHash) {
    return { valid: false, reason: "seal_hash_mismatch" };
  }
  if (input.expectedGusTimestamp && receipt.gusTimestamp !== input.expectedGusTimestamp) {
    return { valid: false, reason: "gus_timestamp_mismatch" };
  }
  // Coherencia temporal: un recibo no puede ser anterior al sello que testifica.
  if (input.notBefore && Date.parse(receipt.witnessedAt) < Date.parse(input.notBefore)) {
    return { valid: false, reason: "temporal_incoherence" };
  }

  // RFC 6962: la hoja se hashea explicitamente con el byte de dominio 0x00
  // (`SHA-256(0x00 || sealHash)`) para impedir sustitucion de nodos internos (0x01).
  const leafHash = await hashLeaf(receipt.sealHash);
  const inclusion = await verifyInclusionProof({
    leafHash,
    leafIndex: receipt.leafIndex,
    treeSize: receipt.treeSize,
    auditPath: receipt.auditPath,
    rootHash: receipt.rootHash,
  });
  if (!inclusion) return { valid: false, reason: "inclusion_proof_failed" };

  const edKey = input.witnessPublicKey?.ed25519;
  if (!edKey) return { valid: false, reason: "witness_key_missing" };
  const message = domainSeparatedMessage(WITNESS_DOMAIN, canonicalWitnessReceiptPayload(receipt));
  if (!(await verifyEd25519(edKey, message, receipt.witnessSignature))) {
    return { valid: false, reason: "witness_signature_invalid" };
  }
  if (receipt.witnessAlg === "ed25519+ml-dsa-65") {
    const mlKey = input.witnessPublicKey?.mlDsa65;
    if (!mlKey) return { valid: false, reason: "witness_key_missing" };
    if (typeof receipt.mlDsa65Signature !== "string" || !receipt.mlDsa65Signature) {
      return { valid: false, reason: "invalid_receipt" };
    }
    const mlOk = await verifyMlDsa65(message, receipt.mlDsa65Signature, mlKey);
    if (mlOk === null) return { valid: false, reason: "pqc_unavailable" };
    if (mlOk !== true) return { valid: false, reason: "witness_signature_invalid" };
  }
  return { valid: true, reason: "ok" };
}
