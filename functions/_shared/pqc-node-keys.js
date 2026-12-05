// v0.9.0 — lectura de la clave PQC (ML-DSA-65) del nodo desde
// site_identity_keys (columnas v24: ml_dsa65_public_key, pqc_alg).
// SQL directo (D1 o SQLite): el store de identidad vive en @verared/apw y no
// conoce las columnas nuevas; esta lectura es solo-del-nodo y retrocompatible
// (si las columnas no existen o estan vacias, devuelve null y el documento
// DID sale identico al de siempre).

import { openSqlite } from "@portaless/sqlite-driver";

export const PQC_SITE_ID = "default";

function rowToPqc(row) {
  if (!row || typeof row.ml_dsa65_public_key !== "string" || !row.ml_dsa65_public_key.trim()) {
    return null;
  }
  return {
    kid: row.kid ?? null,
    keyId: row.key_id ?? null,
    mlDsa65PublicKey: row.ml_dsa65_public_key.trim(),
    pqcAlg: (row.pqc_alg ?? "ed25519+ml-dsa-65").trim(),
  };
}

const SELECT_SQL =
  "SELECT kid, key_id, ml_dsa65_public_key, pqc_alg FROM site_identity_keys " +
  "WHERE site_id = ? ORDER BY key_sequence DESC LIMIT 1";

/** Clave PQC activa del nodo, o null cuando el nodo no tiene clave hibrida. */
export async function loadActiveKeyPqc(env = {}, siteId = PQC_SITE_ID) {
  try {
    if (env?.DB) {
      const row = await env.DB.prepare(SELECT_SQL).bind(siteId).first();
      return rowToPqc(row);
    }
    const dbPath = env?.PORTALESS_SQLITE_PATH || env?.PORTALESS_DB_PATH;
    if (!dbPath) return null;
    const db = await openSqlite(dbPath);
    try {
      return rowToPqc(db.prepare(SELECT_SQL).get(siteId));
    } finally {
      db?.close?.();
    }
  } catch {
    // Columnas v24 ausentes (base sin migrar) u otro error de lectura: sin
    // clave PQC, nunca se rompe el documento DID por esto.
    return null;
  }
}

/**
 * Apendiza el verificationMethod hibrido (Ed25519 + ML-DSA-65) al documento
 * DID cuando el nodo tiene clave PQC. Sin clave PQC el documento queda
 * identico (retrocompatibilidad con nodos Ed25519-only).
 */
export function appendHybridVerificationMethod(didDocument, identityDid, pqcKey) {
  if (!pqcKey || !didDocument || !Array.isArray(didDocument.verificationMethod)) {
    return didDocument;
  }
  const fragment = `${identityDid}#ml-dsa-65`;
  if (didDocument.verificationMethod.some((vm) => vm?.id === fragment)) {
    return didDocument;
  }
  didDocument.verificationMethod.push({
    id: fragment,
    type: "ML-DSA-65",
    controller: identityDid,
    // Clave publica ML-DSA-65 (FIPS 204) en base64url, junto a la Ed25519
    // ya publicada en el verificationMethod clasico.
    publicKeyBase64url: pqcKey.mlDsa65PublicKey,
    algorithm: pqcKey.pqcAlg,
  });
  return didDocument;
}
