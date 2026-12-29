// v0.14.0 (Fase R3) — Capa de nodo del witnessing / transparency log de sellos
// SLH-DSA.
//
// El arbol de Merkle, el recibo y su verificacion criptografica viven en
// packages/pqc-crypto/src/witness.ts (via functions/_shared/pqc-hybrid.js, el
// unico punto de entrada del paquete en functions/). Aqui solo hay:
//   - persistencia de recibos en slh_dsa_witness_receipts (D1 / SQLite),
//   - el egress a los testigos externos, que pasa OBLIGATORIAMENTE por la
//     guarda anti-SSRF (functions/_shared/url-guard.js): solo https://, sin
//     credenciales en la URL, sin redirecciones (redirect: "error") y con
//     timeout acotado,
//   - la verificacion de extremo a extremo de un sello testificado.
//
// Reglas:
//   - Al testigo solo viaja el sealHash (SHA-256 del sello canonico) y el
//     gt-*: nunca el contenido ni material privado.
//   - Un recibo que no verifica (inclusion, firma del testigo contra su clave
//     pineada, coherencia temporal) NO se persiste ni se acepta.
//   - Sin storage (sitio estatico) el witnessing es opcional: las funciones de
//     lectura devuelven null/[] y submitSealToWitness sigue pudiendo verificar,
//     solo que sin persistir.

import { openSqlite } from "@portaless/sqlite-driver";
import {
  SLH_DSA_WITNESS_RECEIPTS_SEAL_INDEX_DDL,
  SLH_DSA_WITNESS_RECEIPTS_TABLE_DDL,
} from "@portaless/persistence-migrations/ddl";
import {
  computeSealHash,
  verifySlhTimestampSeal,
  verifyWitnessReceipt,
} from "./pqc-hybrid.js";
import { UnsafeUrlError, assertSafeHttpsUrl } from "./url-guard.js";
import { resolveNodeSsrfFetch } from "./node-ssrf-fetch.js";

/** Ruta de envio que se asume cuando el testigo no declara una propia. */
export const WITNESS_SUBMIT_PATH = "/api/v1/witness/submit";
export const WITNESS_DEFAULT_TIMEOUT_MS = 5000;
/** Tope de lectura de la respuesta del testigo (anti-OOM). */
export const WITNESS_MAX_RESPONSE_BYTES = 64 * 1024;

const COLUMNS =
  "id, seal_hash, gus_timestamp, witness_id, witness_alg, log_url, tree_size, leaf_index, root_hash, inclusion_proof_json, checkpoint_signature, ml_dsa65_signature, witnessed_at";

function rowToReceipt(row) {
  let auditPath = [];
  try {
    const parsed = JSON.parse(row.inclusion_proof_json ?? "[]");
    if (Array.isArray(parsed)) auditPath = parsed;
  } catch {
    auditPath = [];
  }
  return {
    receiptVersion: "apw-witness/v1",
    id: row.id,
    sealHash: row.seal_hash,
    gusTimestamp: row.gus_timestamp,
    witnessId: row.witness_id,
    witnessAlg: row.witness_alg,
    logOrigin: row.log_url,
    treeSize: Number(row.tree_size),
    leafIndex: Number(row.leaf_index),
    rootHash: row.root_hash,
    auditPath,
    witnessSignature: row.checkpoint_signature,
    ...(row.ml_dsa65_signature ? { mlDsa65Signature: row.ml_dsa65_signature } : {}),
    witnessedAt: row.witnessed_at,
  };
}

function receiptColumns(receipt) {
  return [
    receipt.id,
    receipt.sealHash,
    receipt.gusTimestamp,
    receipt.witnessId,
    receipt.witnessAlg,
    receipt.logOrigin,
    receipt.treeSize,
    receipt.leafIndex,
    receipt.rootHash,
    JSON.stringify(receipt.auditPath ?? []),
    receipt.witnessSignature,
    receipt.mlDsa65Signature ?? null,
    receipt.witnessedAt,
  ];
}

class D1WitnessReceiptStore {
  constructor(db) {
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.db.prepare(SLH_DSA_WITNESS_RECEIPTS_TABLE_DDL).bind().run();
        await this.db.prepare(SLH_DSA_WITNESS_RECEIPTS_SEAL_INDEX_DDL).bind().run();
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async save(receipt) {
    await this.ensureSchema();
    try {
      await this.db
        .prepare(`INSERT INTO slh_dsa_witness_receipts (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(...receiptColumns(receipt))
        .run();
      return { ok: true, duplicate: false };
    } catch (error) {
      const message = String(error?.message ?? "");
      if (/UNIQUE|PRIMARY KEY|constraint/i.test(message)) return { ok: true, duplicate: true };
      return { ok: false, error: "save_failed" };
    }
  }

  async list(sealHash) {
    await this.ensureSchema();
    const result = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM slh_dsa_witness_receipts WHERE seal_hash = ? ORDER BY witnessed_at DESC`
      )
      .bind(sealHash)
      .all();
    const rows = Array.isArray(result) ? result : (result?.results ?? []);
    return rows.map(rowToReceipt);
  }

  async close() {}
}

class SqliteWitnessReceiptStore {
  constructor(db) {
    this.db = db;
    this.db.exec(SLH_DSA_WITNESS_RECEIPTS_TABLE_DDL);
    this.db.exec(SLH_DSA_WITNESS_RECEIPTS_SEAL_INDEX_DDL);
  }

  async save(receipt) {
    try {
      this.db
        .prepare(`INSERT INTO slh_dsa_witness_receipts (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(...receiptColumns(receipt));
      return { ok: true, duplicate: false };
    } catch (error) {
      const message = String(error?.message ?? "");
      if (/UNIQUE|PRIMARY KEY|constraint/i.test(message)) return { ok: true, duplicate: true };
      return { ok: false, error: "save_failed" };
    }
  }

  async list(sealHash) {
    const rows = this.db
      .prepare(
        `SELECT ${COLUMNS} FROM slh_dsa_witness_receipts WHERE seal_hash = ? ORDER BY witnessed_at DESC`
      )
      .all(sealHash);
    return rows.map(rowToReceipt);
  }

  async close() {
    this.db?.close?.();
  }
}

/** D1 (env.DB) -> SQLite (env.PORTALESS_SQLITE_PATH) -> null (sin persistencia). */
export async function createWitnessReceiptStore(env = {}) {
  if (env?.DB) return new D1WitnessReceiptStore(env.DB);
  const dbPath = env?.PORTALESS_SQLITE_PATH || env?.PORTALESS_DB_PATH;
  if (dbPath) {
    const db = await openSqlite(dbPath);
    return new SqliteWitnessReceiptStore(db);
  }
  return null;
}

/** Persiste un recibo ya verificado (idempotente por id). */
export async function persistWitnessReceipt(env, receipt) {
  const store = await createWitnessReceiptStore(env);
  if (!store) return { ok: false, error: "not_configured" };
  try {
    return await store.save(receipt);
  } finally {
    await store.close();
  }
}

/** Recibos persistidos de un sello (null si no hay storage). */
export async function loadWitnessReceipts(env, sealHash) {
  const store = await createWitnessReceiptStore(env);
  if (!store) return null;
  try {
    return await store.list(sealHash);
  } finally {
    await store.close();
  }
}

/** Lee como maximo `maxBytes` del cuerpo de la respuesta (anti-OOM). */
async function readBoundedJson(response, maxBytes = WITNESS_MAX_RESPONSE_BYTES) {
  const body = response?.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value ?? []);
        total += chunk.length;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false, error: "response_too_large" };
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock?.();
    }
    const buffer = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      buffer.set(chunk, offset);
      offset += chunk.length;
    }
    return { ok: true, text: new TextDecoder().decode(buffer) };
  }
  // Fallback para mocks/fetch sin stream: se acota despues de leer.
  if (typeof response?.text === "function") {
    const text = await response.text();
    if (typeof text === "string" && text.length > maxBytes) {
      return { ok: false, error: "response_too_large" };
    }
    return { ok: true, text: typeof text === "string" ? text : "" };
  }
  return { ok: false, error: "empty_response" };
}

function resolveSubmitUrl(witness) {
  const submitPath = witness.submitPath ?? WITNESS_SUBMIT_PATH;
  const base = new URL(assertSafeHttpsUrl(witness.logOrigin, { allowInsecure: witness.allowInsecure === true }));
  const target = new URL(submitPath, base);
  // Segunda comprobacion sobre la URL final: un submitPath absoluto no puede
  // sacarnos del origen https ya validado ni colar credenciales.
  assertSafeHttpsUrl(target.toString(), { allowInsecure: witness.allowInsecure === true });
  if (target.origin !== base.origin) {
    throw new UnsafeUrlError("submit_path_cross_origin");
  }
  return target.toString();
}

/**
 * Envia el sealHash a uno o mas testigos y persiste los recibos que verifiquen.
 *
 * Los testigos se declaran con su clave publica PINEADA:
 *   { id, logOrigin, ed25519, mlDsa65?, submitPath? }
 * `fetchImpl` es inyectable para tests; en produccion usa el fetch del runtime.
 */
export async function submitSealToWitness(input = {}) {
  const {
    seal,
    witnesses = [],
    env = {},
    fetchImpl,
    timeoutMs = WITNESS_DEFAULT_TIMEOUT_MS,
    persist = true,
    now = () => new Date(),
  } = input;

  const sealHash = await computeSealHash(seal);
  const gusTimestamp = typeof seal?.gusTimestamp === "string" ? seal.gusTimestamp : null;
  const accepted = [];
  const rejected = [];

  if (!Array.isArray(witnesses) || witnesses.length === 0) {
    return { ok: false, sealHash, accepted, rejected, error: "no_witnesses" };
  }

  for (const witness of witnesses) {
    const witnessId = witness?.id ?? witness?.witnessId ?? "unknown";
    let url;
    try {
      url = resolveSubmitUrl(witness ?? {});
    } catch (error) {
      rejected.push({
        witnessId,
        reason: error instanceof UnsafeUrlError ? error.reason : "unsafe_url",
      });
      continue;
    }

    const effectiveFetch = await resolveNodeSsrfFetch({
      env,
      fetchImpl,
      envKey: "__witnessFetch",
      allowInsecure: witness?.allowInsecure === true,
    });

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    let response;
    try {
      response = await effectiveFetch(url, {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json" },
        signal: controller?.signal,
        body: JSON.stringify({
          receiptVersion: "apw-witness/v1",
          sealHash,
          gusTimestamp,
          witnessId,
        }),
      });
    } catch (error) {
      const msg = String(error?.message ?? "");
      rejected.push({
        witnessId,
        reason:
          error?.name === "AbortError"
            ? "witness_timeout"
            : /^ssrf_/.test(msg)
              ? "ssrf_blocked"
              : "witness_unreachable",
      });
      continue;
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (!response || response.ok !== true) {
      rejected.push({ witnessId, reason: `witness_http_${response?.status ?? 0}` });
      continue;
    }

    const read = await readBoundedJson(response);
    if (!read.ok) {
      rejected.push({ witnessId, reason: read.error });
      continue;
    }
    let receipt;
    try {
      receipt = JSON.parse(read.text);
    } catch {
      rejected.push({ witnessId, reason: "invalid_receipt_json" });
      continue;
    }

    const verification = await verifyWitnessReceipt({
      receipt,
      witnessPublicKey: { ed25519: witness?.ed25519 ?? null, mlDsa65: witness?.mlDsa65 ?? null },
      expectedSealHash: sealHash,
      expectedGusTimestamp: gusTimestamp,
    });
    if (!verification.valid) {
      rejected.push({ witnessId, reason: verification.reason });
      continue;
    }

    const stored = {
      ...receipt,
      id: String(receipt.id ?? `${witnessId}:${sealHash}:${receipt.leafIndex}`),
      sealHash,
      logOrigin: receipt.logOrigin ?? witness.logOrigin,
      witnessId: receipt.witnessId ?? witnessId,
    };
    if (persist) {
      const saved = await persistWitnessReceipt(env, stored);
      if (!saved.ok && saved.error !== "not_configured") {
        rejected.push({ witnessId, reason: saved.error });
        continue;
      }
    }
    accepted.push({ witnessId, receipt: stored, persisted: persist ? true : false });
  }

  return {
    ok: accepted.length > 0,
    sealHash,
    gusTimestamp,
    accepted,
    rejected,
    witnessedAt: now().toISOString(),
  };
}

/**
 * Verificacion estricta de un sello SLH-DSA testificado (fail-closed):
 *   1. el sello SLH-DSA es valido y esta ligado a (subjectDid + contentHash + gt-*),
 *   2. el sealHash del recibo coincide con el del sello,
 *   3. la prueba de inclusion Merkle valida contra rootHash,
 *   4. la firma del testigo valida contra su clave publica pineada,
 *   5. el recibo no es anterior al sello (coherencia temporal).
 */
export async function verifyWitnessedSlhSeal(input = {}) {
  const { seal, receipt, slhPublicKeyB64u, witnessPublicKey, expected, notBefore, requirePqc } = input;

  if (!seal || typeof seal !== "object") return { ok: false, reason: "missing_seal" };
  if (!receipt || typeof receipt !== "object") return { ok: false, reason: "missing_receipt" };
  if (!slhPublicKeyB64u) return { ok: false, reason: "missing_slh_key" };
  if (!expected?.subjectDid || !expected?.contentHash || !expected?.gusTimestamp) {
    return { ok: false, reason: "missing_expected_binding" };
  }

  const sealCheck = await verifySlhTimestampSeal({ seal, publicKeyB64u: slhPublicKeyB64u, expected });
  if (!sealCheck.valid) return { ok: false, reason: `slh_${sealCheck.reason}` };

  const sealHash = await computeSealHash(seal);
  const receiptCheck = await verifyWitnessReceipt({
    receipt,
    witnessPublicKey: witnessPublicKey ?? {},
    expectedSealHash: sealHash,
    expectedGusTimestamp: seal.gusTimestamp,
    notBefore: notBefore ?? seal.utcTimestamp ?? null,
    requirePqc: requirePqc === true,
  });
  if (!receiptCheck.valid) return { ok: false, reason: `witness_${receiptCheck.reason}` };

  return {
    ok: true,
    reason: "ok",
    sealHash,
    witnessId: receipt.witnessId,
    leafIndex: receipt.leafIndex,
    treeSize: receipt.treeSize,
    rootHash: receipt.rootHash,
  };
}
