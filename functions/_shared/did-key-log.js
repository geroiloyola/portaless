// v0.14.0 (Fase R3) — Capa de nodo del Key Event Log de did:apw.
//
// El motor criptografico vive en packages/pqc-crypto (via functions/_shared/
// pqc-hybrid.js, el unico punto de entrada del paquete en functions/). Aqui
// solo hay persistencia (D1 / SQLite) y las operaciones que expone el nodo:
//   - appendDidKeyEvent: inserta una transicion ya firmada (append-only).
//   - loadDidKeyLog / readDidKeyState: lee y verifica el log.
//   - describeDidKeyState: metadatos publicables en /.well-known/did.json.
//
// Reglas:
//   - El log es APPEND-ONLY: `(did, seq)` y `event_hash` son claves; un replay
//     del mismo evento es idempotente, uno distinto con el mismo seq falla.
//   - Ninguna columna guarda claves privadas: solo publicas y firmas.
//   - Sin storage (sitio estatico) no hay log: las funciones devuelven null y
//     did.json sigue sirviendo el documento de siempre.

import { openSqlite } from "@portaless/sqlite-driver";
import {
  DID_KEY_EVENTS_DID_INDEX_DDL,
  DID_KEY_EVENTS_TABLE_DDL,
} from "@portaless/persistence-migrations/ddl";
import { isKeyActive, verifyDidKeyLog } from "./pqc-hybrid.js";

export const DID_KEY_EVENTS_URL = "/api/did/key-log";

const COLUMNS =
  "seq, did, event_type, event_hash, prev_event_hash, ed25519_public_key, ml_dsa65_public_key, next_key_commitment, reason, signature_json, occurred_at";

function rowToEvent(row) {
  return {
    seq: Number(row.seq),
    did: row.did,
    eventType: row.event_type,
    eventHash: row.event_hash,
    prevEventHash: row.prev_event_hash ?? null,
    ed25519PublicKey: row.ed25519_public_key ?? null,
    mlDsa65PublicKey: row.ml_dsa65_public_key ?? null,
    nextKeyCommitment: row.next_key_commitment ?? null,
    reason: row.reason ?? null,
    signatureJson: row.signature_json,
    occurredAt: row.occurred_at,
  };
}

class D1DidKeyEventsStore {
  constructor(db) {
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.db.prepare(DID_KEY_EVENTS_TABLE_DDL).bind().run();
        await this.db.prepare(DID_KEY_EVENTS_DID_INDEX_DDL).bind().run();
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async append(event) {
    await this.ensureSchema();
    try {
      await this.db
        .prepare(
          `INSERT INTO did_key_events (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          event.seq,
          event.did,
          event.eventType,
          event.eventHash,
          event.prevEventHash ?? null,
          event.ed25519PublicKey ?? null,
          event.mlDsa65PublicKey ?? null,
          event.nextKeyCommitment ?? null,
          event.reason ?? null,
          event.signatureJson,
          event.occurredAt
        )
        .run();
      return { ok: true, duplicate: false };
    } catch (error) {
      // Replay exacto: el mismo evento ya esta en el log (idempotente).
      const message = String(error?.message ?? "");
      if (/UNIQUE|PRIMARY KEY|constraint/i.test(message)) return { ok: true, duplicate: true };
      return { ok: false, error: "append_failed" };
    }
  }

  async list(did) {
    await this.ensureSchema();
    const result = await this.db
      .prepare(`SELECT ${COLUMNS} FROM did_key_events WHERE did = ? ORDER BY seq ASC`)
      .bind(did)
      .all();
    const rows = Array.isArray(result) ? result : (result?.results ?? []);
    return rows.map(rowToEvent);
  }

  async close() {}
}

class SqliteDidKeyEventsStore {
  constructor(db) {
    this.db = db;
    this.db.exec(DID_KEY_EVENTS_TABLE_DDL);
    this.db.exec(DID_KEY_EVENTS_DID_INDEX_DDL);
  }

  async append(event) {
    try {
      this.db
        .prepare(`INSERT INTO did_key_events (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          event.seq,
          event.did,
          event.eventType,
          event.eventHash,
          event.prevEventHash ?? null,
          event.ed25519PublicKey ?? null,
          event.mlDsa65PublicKey ?? null,
          event.nextKeyCommitment ?? null,
          event.reason ?? null,
          event.signatureJson,
          event.occurredAt
        );
      return { ok: true, duplicate: false };
    } catch (error) {
      const message = String(error?.message ?? "");
      if (/UNIQUE|PRIMARY KEY|constraint/i.test(message)) return { ok: true, duplicate: true };
      return { ok: false, error: "append_failed" };
    }
  }

  async list(did) {
    const rows = this.db
      .prepare(`SELECT ${COLUMNS} FROM did_key_events WHERE did = ? ORDER BY seq ASC`)
      .all(did);
    return rows.map(rowToEvent);
  }

  async close() {
    this.db?.close?.();
  }
}

/** D1 (env.DB) -> SQLite (env.PORTALESS_SQLITE_PATH) -> null (sin log). */
export async function createDidKeyEventsStore(env = {}) {
  if (env?.DB) return new D1DidKeyEventsStore(env.DB);
  const dbPath = env?.PORTALESS_SQLITE_PATH || env?.PORTALESS_DB_PATH;
  if (dbPath) {
    const db = await openSqlite(dbPath);
    return new SqliteDidKeyEventsStore(db);
  }
  return null;
}

/**
 * Anexa una transicion ya firmada. Verifica el log COMPLETO antes de aceptar
 * (una transicion invalida no se persiste) y es idempotente ante replays.
 */
export async function appendDidKeyEvent(env, event) {
  const store = await createDidKeyEventsStore(env);
  if (!store) return { ok: false, error: "not_configured" };
  try {
    const existing = await store.list(event?.did ?? "");
    // Replay exacto: mismo event_hash ya persistido => idempotente (no se
    // re-verifica, porque el log ya lo contiene y duplicarlo romperia el seq).
    if (existing.some((item) => item.eventHash === event?.eventHash)) {
      return { ok: true, duplicate: true, state: await verifyDidKeyLog(existing) };
    }
    const candidate = [...existing, event];
    const state = await verifyDidKeyLog(candidate);
    if (!state.valid) {
      return { ok: false, error: state.reason, detail: state.detail ?? null };
    }
    const appended = await store.append(event);
    if (!appended.ok) return appended;
    return { ok: true, duplicate: appended.duplicate, state };
  } finally {
    await store.close();
  }
}

/** Lee el log de un DID (array vacio si no hay eventos). */
export async function loadDidKeyLog(env, did) {
  const store = await createDidKeyEventsStore(env);
  if (!store) return null;
  try {
    return await store.list(did);
  } finally {
    await store.close();
  }
}

/** Estado efectivo verificado del log de un DID, o null sin storage. */
export async function readDidKeyState(env, did) {
  const events = await loadDidKeyLog(env, did);
  if (!events) return null;
  if (events.length === 0) {
    return { valid: true, reason: "empty_log", activeKeys: [], revokedKeys: [], historyLength: 0, lastEventHash: null };
  }
  return verifyDidKeyLog(events);
}

/** True cuando una clave publica sigue vigente segun el log del DID. */
export async function isDidKeyActive(env, did, publicKey) {
  const state = await readDidKeyState(env, did);
  if (!state || !state.valid) return null;
  return isKeyActive(state, publicKey);
}

/**
 * Metadatos publicables en /.well-known/did.json. Fail-soft: si la tabla no
 * existe todavia (migracion pendiente) o el log no verifica, devuelve null y
 * el documento DID sale exactamente como antes.
 */
export async function describeDidKeyState(env, did) {
  try {
    const state = await readDidKeyState(env, did);
    if (!state || !state.valid || state.historyLength === 0) return null;
    return {
      historyLength: state.historyLength,
      lastEventHash: state.lastEventHash,
      activeKeys: state.activeKeys.map((key) => ({
        keyId: key.keyId,
        seq: key.seq,
        ed25519PublicKey: key.ed25519PublicKey ?? null,
        mlDsa65PublicKey: key.mlDsa65PublicKey ?? null,
      })),
      revokedKeys: state.revokedKeys.map((key) => ({
        keyId: key.keyId,
        seq: key.seq,
        ed25519PublicKey: key.ed25519PublicKey ?? null,
        mlDsa65PublicKey: key.mlDsa65PublicKey ?? null,
      })),
      eventsUrl: DID_KEY_EVENTS_URL,
    };
  } catch {
    return null;
  }
}
