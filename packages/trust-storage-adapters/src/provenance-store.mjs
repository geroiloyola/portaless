// D1 & SQLite storage adapter for v21 provenance: `actors` + `provenance_events`
// + columnas de provenance en `publications`. Mismo patron que
// publications-store.js: D1 si env.DB, SQLite si PORTALESS_SQLITE_PATH, null
// (degradacion silenciosa en sitios estaticos puros) si no hay DB.
import { openSqlite } from "@portaless/sqlite-driver";
import {
  ACTORS_TABLE_DDL,
  PROVENANCE_EVENTS_HASH_INDEX_DDL,
  PROVENANCE_EVENTS_NO_DELETE_DDL,
  PROVENANCE_EVENTS_NO_UPDATE_DDL,
  PROVENANCE_EVENTS_TABLE_DDL,
  PROVENANCE_EVENTS_TARGET_INDEX_DDL,
} from "@portaless/persistence-migrations/ddl";
import { deriveProvenanceState, signProvenanceEvent } from "./provenance-core.mjs";

const PUBLICATIONS_PROVENANCE_COLUMNS = [
  "ALTER TABLE publications ADD COLUMN provenance TEXT NOT NULL DEFAULT 'manual'",
  "ALTER TABLE publications ADD COLUMN last_actor_did TEXT",
  "ALTER TABLE publications ADD COLUMN last_actor_type TEXT",
  "ALTER TABLE publications ADD COLUMN provenance_head TEXT",
];

function rowToEvent(row) {
  if (!row) return null;
  let metadata = null;
  if (row.metadata_json) {
    try {
      metadata = JSON.parse(row.metadata_json);
    } catch {
      metadata = null;
    }
  }
  // Solo campos canonicos (snake_case): cualquier campo extra romperia el
  // hash canonico al verificar la cadena offline.
  return {
    event_id: row.event_id,
    target_type: row.target_type,
    target_key: row.target_key,
    actor_did: row.actor_did,
    actor_type: row.actor_type,
    action: row.action,
    prev_hash: row.prev_hash ?? null,
    event_hash: row.event_hash,
    signature: row.signature,
    metadata,
    created_at: row.created_at,
  };
}

function rowToActor(row) {
  if (!row) return null;
  let members = null;
  if (row.members_json) {
    try {
      members = JSON.parse(row.members_json);
    } catch {
      members = null;
    }
  }
  return {
    did: row.did,
    type: row.type,
    displayName: row.display_name,
    verification: row.verification ?? null,
    members,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function d1All(db, sql, params) {
  const { results } = await db.prepare(sql).bind(...params).all();
  return results ?? [];
}

async function d1One(db, sql, params) {
  const rows = await d1All(db, sql, params);
  return rows[0] ?? null;
}

async function d1Run(db, sql, params) {
  await db.prepare(sql).bind(...params).run();
}

class BaseProvenanceStore {
  async ensureSchema() {}

  async upsertActor(actor) {
    const now = new Date().toISOString();
    const membersJson = actor.members ? JSON.stringify(actor.members) : null;
    await this.run(
      `INSERT INTO actors (did, type, display_name, verification, members_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(did) DO UPDATE SET type = excluded.type, display_name = excluded.display_name,
         verification = excluded.verification, members_json = excluded.members_json, updated_at = excluded.updated_at`,
      [actor.did, actor.type, actor.displayName, actor.verification ?? null, membersJson, now, now]
    );
    return this.getActor(actor.did);
  }

  async getActor(did) {
    const row = await this.one("SELECT * FROM actors WHERE did = ? LIMIT 1", [did]);
    return rowToActor(row);
  }

  async getHeadForTarget(targetType, targetKey) {
    const row = await this.one(
      "SELECT event_hash FROM provenance_events WHERE target_type = ? AND target_key = ? ORDER BY created_at DESC, event_id DESC LIMIT 1",
      [targetType, targetKey]
    );
    return row?.event_hash ?? null;
  }

  async listEvents(targetType, targetKey, { limit = 50, offset = 0 } = {}) {
    const rows = await this.all(
      "SELECT * FROM provenance_events WHERE target_type = ? AND target_key = ? ORDER BY created_at ASC, event_id ASC LIMIT ? OFFSET ?",
      [targetType, targetKey, limit, offset]
    );
    return rows.map(rowToEvent);
  }

  async countEvents(targetType, targetKey) {
    const row = await this.one(
      "SELECT COUNT(*) AS n FROM provenance_events WHERE target_type = ? AND target_key = ?",
      [targetType, targetKey]
    );
    return Number(row?.n ?? 0);
  }

  async listActorsForEvents(events) {
    const dids = [...new Set((events ?? []).map((e) => e.actor_did).filter(Boolean))];
    const actors = [];
    for (const did of dids) {
      const actor = await this.getActor(did);
      if (actor) actors.push(actor);
    }
    return actors;
  }

  /**
   * Agrega un evento firmado a la cadena del target y, si el target es una
   * publication, actualiza sus columnas de provenance de forma consistente.
   * signer: { did, signBytes } con signer.did === actorDid.
   */
  async appendProvenanceEvent({ targetType, targetKey, actorDid, actorType, action, signer, metadata, createdAt, pqc = null }) {
    // Central enforcement also covers MCP/L4 writers. Missing settings table
    // means the historical ON default; any other storage error fails closed.
    try {
      const policy = await this.one("SELECT value FROM site_settings WHERE key = ?", ["provenance_enabled"]);
      if (policy?.value === "false") return null;
    } catch (err) {
      if (!/no such table.*site_settings/i.test(String(err?.message))) throw err;
    }
    // Internal account IDs must never enter a publicly verifiable signed event.
    if (metadata && typeof metadata === "object") {
      const { by, author_id, authorId, updatedBy, userId, ...publicMetadata } = metadata;
      metadata = publicMetadata;
    }
    if (!signer || signer.did !== actorDid) {
      throw new Error("appendProvenanceEvent: signer.did must equal actorDid");
    }
    const prevHash = await this.getHeadForTarget(targetType, targetKey);
    const event = await signProvenanceEvent(
      { targetType, targetKey, actorDid, actorType, action, prevHash, metadata: metadata ?? null, createdAt },
      signer
    );
    // v0.9.0 PQC (opcional): evidencia hibrida Ed25519+ML-DSA-65 y sello
    // SLH-DSA (FIPS 205) sobre (contentHash + gt-*). `pqc` puede ser un
    // objeto o un builder async que recibe el evento firmado (necesita su
    // event_hash). Sin `pqc` las columnas quedan NULL y el evento es legado
    // Ed25519-only (retrocompatible).
    const pqcEvidence = typeof pqc === "function" ? await pqc(event) : (pqc ?? null);
    const pqcHybridAlg = pqcEvidence?.hybridAlg ?? null;
    const pqcHybridSignature = pqcEvidence?.hybridSignature
      ? (typeof pqcEvidence.hybridSignature === "string" ? pqcEvidence.hybridSignature : JSON.stringify(pqcEvidence.hybridSignature))
      : null;
    const pqcSlhSeal = pqcEvidence?.slhSeal
      ? (typeof pqcEvidence.slhSeal === "string" ? pqcEvidence.slhSeal : JSON.stringify(pqcEvidence.slhSeal))
      : null;
    await this.run(
      `INSERT INTO provenance_events (event_id, target_type, target_key, actor_did, actor_type, action, prev_hash, event_hash, signature, metadata_json, created_at, hybrid_alg, hybrid_signature, slh_seal)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        event.event_id,
        event.target_type,
        event.target_key,
        event.actor_did,
        event.actor_type,
        event.action,
        event.prev_hash,
        event.event_hash,
        event.signature,
        event.metadata ? JSON.stringify(event.metadata) : null,
        event.created_at,
        pqcHybridAlg,
        pqcHybridSignature,
        pqcSlhSeal,
      ]
    );
    if (targetType === "publication") {
      const events = await this.listEvents(targetType, targetKey, { limit: 1000, offset: 0 });
      const state = deriveProvenanceState(events);
      await this.run(
        "UPDATE publications SET provenance = ?, last_actor_did = ?, last_actor_type = ?, provenance_head = ? WHERE slug = ?",
        [state.status, actorDid, actorType, event.event_hash, targetKey]
      );
    }
    return rowToEvent({ ...event, metadata_json: event.metadata ? JSON.stringify(event.metadata) : null });
  }

  /**
   * v0.9.0 PQC: evidencia hibrida (Ed25519+ML-DSA-65) y sello SLH-DSA de un
   * evento, SIN tocar el evento canonico (los campos extra romperian el hash
   * de la cadena). Devuelve nulls para eventos legados.
   *
   * v2.0.0 (H-A): incluye `createdAt` (created_at) para que la politica de
   * cutover v2 de verifyProvenancePqc pueda aplicarse con la evidencia real
   * del store (created_at forma parte del event_hash firmado).
   */
  async getEventPqcEvidence(eventId) {
    const row = await this.one(
      "SELECT event_id, event_hash, hybrid_alg, hybrid_signature, slh_seal, created_at FROM provenance_events WHERE event_id = ? LIMIT 1",
      [eventId]
    );
    if (!row) return null;
    return {
      eventId: row.event_id,
      eventHash: row.event_hash,
      hybridAlg: row.hybrid_alg ?? null,
      hybridSignature: row.hybrid_signature ?? null,
      slhSeal: row.slh_seal ?? null,
      createdAt: row.created_at ?? null,
    };
  }

  async getPublicationProvenance(slug) {
    const row = await this.one(
      "SELECT slug, provenance, last_actor_did, last_actor_type, provenance_head FROM publications WHERE slug = ? LIMIT 1",
      [slug]
    );
    if (!row) return null;
    return {
      slug: row.slug,
      status: row.provenance ?? "manual",
      lastActorDid: row.last_actor_did ?? null,
      lastActorType: row.last_actor_type ?? null,
      head: row.provenance_head ?? null,
    };
  }
}

class D1ProvenanceStore extends BaseProvenanceStore {
  constructor(db) {
    super();
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        for (const ddl of [
          ACTORS_TABLE_DDL,
          PROVENANCE_EVENTS_TABLE_DDL,
          PROVENANCE_EVENTS_TARGET_INDEX_DDL,
          PROVENANCE_EVENTS_HASH_INDEX_DDL,
          PROVENANCE_EVENTS_NO_UPDATE_DDL,
          PROVENANCE_EVENTS_NO_DELETE_DDL,
          ...PUBLICATIONS_PROVENANCE_COLUMNS,
        ]) {
          try {
            await this.db.prepare(ddl).bind().run();
          } catch {
            // already exists
          }
        }
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async run(sql, params) {
    await this.ensureSchema();
    await d1Run(this.db, sql, params);
  }
  async one(sql, params) {
    await this.ensureSchema();
    return d1One(this.db, sql, params);
  }
  async all(sql, params) {
    await this.ensureSchema();
    return d1All(this.db, sql, params);
  }
}

class SqliteProvenanceStore extends BaseProvenanceStore {
  constructor(db) {
    super();
    this.db = db;
    for (const ddl of [
      ACTORS_TABLE_DDL,
      PROVENANCE_EVENTS_TABLE_DDL,
      PROVENANCE_EVENTS_TARGET_INDEX_DDL,
      PROVENANCE_EVENTS_HASH_INDEX_DDL,
      PROVENANCE_EVENTS_NO_UPDATE_DDL,
      PROVENANCE_EVENTS_NO_DELETE_DDL,
      ...PUBLICATIONS_PROVENANCE_COLUMNS,
    ]) {
      try {
        this.db.exec(ddl);
      } catch {
        // already exists
      }
    }
  }

  async run(sql, params) {
    this.db.prepare(sql).run(...params);
  }
  async one(sql, params) {
    return this.db.prepare(sql).get(...params) ?? null;
  }
  async all(sql, params) {
    return this.db.prepare(sql).all(...params);
  }
}

export async function createProvenanceStore(env = {}) {
  if (env?.DB) return new D1ProvenanceStore(env.DB);
  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return new SqliteProvenanceStore(db);
  }
  return null;
}
