// v1.9.0 (Fase 2, Lote 2.2) — SQLiteReplayStore: anti-replay atómico de
// nonces GST v2 sobre gst_replay_nonces (migración v28).
//
// Solo backend/nodo (nunca src/): usa better-sqlite3 vía la interfaz mínima
// SqliteLike. La detección de replay es el INSERT OR IGNORE atómico sobre la
// PRIMARY KEY nonce_hash: `changes === 1` => primera vez; `changes === 0` =>
// REPLAY_DETECTED (fail-closed, sin carrera TOCTOU SELECT -> INSERT).
//
// El nonce se persiste SOLO como SHA-256 hex (nonce_hash), nunca crudo.
// La purga de vencidos es oportunista y acotada (LIMIT 100) para no bloquear
// SQLite ni crecer sin límite bajo test:resources.

import { createHash } from "node:crypto";

export interface SqliteLike {
  prepare(sql: string): {
    run(...args: unknown[]): { changes: number };
    get(...args: unknown[]): Record<string, unknown> | undefined;
    all(...args: unknown[]): unknown[];
  };
  exec(sql: string): unknown;
}

export const GST_REPLAY_SCOPE = "gst-v2";
export const REPLAY_PURGE_LIMIT = 100;

export type ReplayConsumeResult =
  | { ok: true; firstSeen: true }
  | { ok: false; code: "REPLAY_DETECTED" }
  | { ok: false; code: "INVALID_INPUT" };

export interface ConsumeNonceInput {
  scope: string;
  issuerId: string;
  nonce: string;
  /** segundos epoch actuales */
  nowSec: number;
  /** time-to-live del nonce en segundos (> 0, finito) */
  ttlSec: number;
}

export function hashNonce(scope: string, issuerId: string, nonce: string): string {
  return createHash("sha256")
    .update(JSON.stringify([scope, issuerId, nonce]), "utf8")
    .digest("hex");
}

export class SQLiteReplayStore {
  constructor(private db: SqliteLike) {}

  /**
   * Consume un nonce de forma atómica. Devuelve { ok: true } solo la primera
   * vez; en cualquier repetición dentro del TTL devuelve REPLAY_DETECTED.
   */
  consumeNonce(input: ConsumeNonceInput): ReplayConsumeResult {
    const { scope, issuerId, nonce, nowSec, ttlSec } = input ?? ({} as ConsumeNonceInput);
    if (
      typeof scope !== "string" || !scope ||
      typeof issuerId !== "string" || !issuerId ||
      typeof nonce !== "string" || !nonce ||
      !Number.isFinite(nowSec) ||
      !Number.isFinite(ttlSec) || ttlSec <= 0
    ) {
      return { ok: false, code: "INVALID_INPUT" };
    }
    const nonceHash = hashNonce(scope, issuerId, nonce);
    const seenAt = new Date(nowSec * 1000).toISOString();
    const expiresAt = new Date((nowSec + ttlSec) * 1000).toISOString();

    // Purga oportunista acotada de nonces vencidos (no bloquea: LIMIT 100).
    this.db
      .prepare(
        `DELETE FROM gst_replay_nonces WHERE rowid IN (
           SELECT rowid FROM gst_replay_nonces WHERE expires_at <= ? LIMIT ${REPLAY_PURGE_LIMIT}
         )`
      )
      .run(seenAt);

    const res = this.db
      .prepare(
        "INSERT OR IGNORE INTO gst_replay_nonces (nonce_hash, scope, issuer_id, seen_at, expires_at) VALUES (?, ?, ?, ?, ?)"
      )
      .run(nonceHash, scope, issuerId, seenAt, expiresAt);

    if (res.changes === 1) return { ok: true, firstSeen: true };
    // Colisión de PRIMARY KEY: el nonce ya fue consumido y sigue vigente.
    return { ok: false, code: "REPLAY_DETECTED" };
  }
}
