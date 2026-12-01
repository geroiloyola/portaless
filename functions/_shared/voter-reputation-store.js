// Store dual D1/SQLite para `voter_reputation` (v22) + columna de verificacion
// de grupo sobre `actors`. El calculo F4 vive en src/lib/voter-reputation-core.mjs
// (puro); aca solo se lee la evidencia de la base, se computa y se persiste.
import { openSqlite } from "@portaless/sqlite-driver";
import { VOTER_REPUTATION_TABLE_DDL, VOTER_REPUTATION_WEIGHT_INDEX_DDL } from "@portaless/persistence-migrations/ddl";
import {
  computeConductScore,
  computeReputationWeight,
  isAbuseConductCat,
  DEFAULT_REPUTATION_WEIGHT,
} from "../../src/lib/voter-reputation-core.mjs";

const MAX_REPUTATION_ROWS = 5000;

// Columnas v22 de `actors` (la migracion v22 las agrega; aca solo se usan).
const ACTOR_VERIFICATION_COLUMNS = ["org_handle", "did_doc_url", "verified_at", "verification_proof_json"];

async function d1Run(db, sql, params = []) {
  await db.prepare(sql).bind(...params).run();
}

async function d1All(db, sql, params = []) {
  const res = await db.prepare(sql).bind(...params).all();
  return Array.isArray(res?.results) ? res.results : [];
}

async function d1One(db, sql, params = []) {
  const rows = await d1All(db, sql, params);
  return rows[0] ?? null;
}

function rowToReputation(row) {
  return {
    did: row.did,
    actorType: row.actor_type,
    conductScore: Number(row.conduct_score ?? 0),
    witnessCount: Number(row.witness_count ?? 0),
    verifiedGroup: Number(row.verified_group ?? 0) === 1,
    reputationWeight: Number(row.reputation_weight ?? DEFAULT_REPUTATION_WEIGHT),
    computedAt: row.computed_at,
  };
}

class BaseVoterReputationStore {
  async ensureSchema() {}

  /** Recalcula y persiste el peso F4 de un did a partir de la evidencia. */
  async recomputeForDid(did, { hasNodeKey = false } = {}) {
    const actor = await this.getActorRow(did);
    if (!actor) return null;
    const conduct = await this.getConductCounts(did);
    const witnessCount = await this.getWitnessCount(did);
    const verifiedGroup = actor.verification === "verified" ? 1 : 0;
    const conductHistoryEmpty = conduct.total === 0;
    const conductScore = computeConductScore({ totalJtiCount: conduct.total, abuseJtiCount: conduct.abuse });
    const reputationWeight = computeReputationWeight({
      actorType: actor.type,
      conductScore,
      conductHistoryEmpty,
      witnessCount,
      verifiedGroup,
      hasNodeKey: hasNodeKey ? 1 : 0,
    });
    const computedAt = new Date().toISOString();
    await this.upsertReputation({
      did,
      actorType: actor.type,
      conductScore,
      witnessCount,
      verifiedGroup,
      reputationWeight,
      computedAt,
    });
    return rowToReputation({
      did,
      actor_type: actor.type,
      conduct_score: conductScore,
      witness_count: witnessCount,
      verified_group: verifiedGroup,
      reputation_weight: reputationWeight,
      computed_at: computedAt,
    });
  }

  async getConductCounts(did) {
    try {
      const rows = await this.all("SELECT cat FROM reader_conduct_jti WHERE reader_did = ?", [did]);
      let abuse = 0;
      for (const r of rows) if (isAbuseConductCat(r?.cat)) abuse += 1;
      return { total: rows.length, abuse };
    } catch {
      return { total: 0, abuse: 0 }; // tabla ausente (DB minima / sitio estatico)
    }
  }

  async getWitnessCount(did) {
    try {
      const row = await this.one(
        "SELECT COUNT(DISTINCT witness_did) AS n FROM witness_observations WHERE subject_did = ?",
        [did]
      );
      return Number(row?.n ?? 0);
    } catch {
      return 0;
    }
  }

  async getActorRow(did) {
    try {
      return await this.one("SELECT * FROM actors WHERE did = ? LIMIT 1", [did]);
    } catch {
      return null;
    }
  }

  /** did:apw del nodo (site_identity), o null si el sitio no tiene identidad. */
  async getNodeDid() {
    try {
      const row = await this.one("SELECT did FROM site_identity ORDER BY created_at DESC LIMIT 1", []);
      return row?.did ?? null;
    } catch {
      return null;
    }
  }

  /** Actualiza los campos de verificacion de grupo de un actor (v22). */
  async setActorVerification(did, { verification, orgHandle = null, didDocUrl = null, verifiedAt = null, proof = null }) {
    const proofJson = proof ? JSON.stringify(proof) : null;
    await this.run(
      "UPDATE actors SET verification = ?, org_handle = COALESCE(?, org_handle), did_doc_url = COALESCE(?, did_doc_url), " +
        "verified_at = COALESCE(?, verified_at), verification_proof_json = COALESCE(?, verification_proof_json), updated_at = ? " +
        "WHERE did = ?",
      [verification, orgHandle, didDocUrl, verifiedAt, proofJson, new Date().toISOString(), did]
    );
    return this.getActorRow(did);
  }
}

class D1VoterReputationStore extends BaseVoterReputationStore {
  constructor(db) {
    super();
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        await d1Run(this.db, VOTER_REPUTATION_TABLE_DDL);
        await d1Run(this.db, VOTER_REPUTATION_WEIGHT_INDEX_DDL);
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

  async upsertReputation(row) {
    await this.ensureSchema();
    await d1Run(
      this.db,
      "INSERT INTO voter_reputation (did, actor_type, conduct_score, witness_count, verified_group, reputation_weight, computed_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(did) DO UPDATE SET actor_type = excluded.actor_type, conduct_score = excluded.conduct_score, " +
        "witness_count = excluded.witness_count, verified_group = excluded.verified_group, " +
        "reputation_weight = excluded.reputation_weight, computed_at = excluded.computed_at",
      [row.did, row.actorType, row.conductScore, row.witnessCount, row.verifiedGroup ? 1 : 0, row.reputationWeight, row.computedAt]
    );
  }

  async getReputation(did) {
    const row = await this.one("SELECT * FROM voter_reputation WHERE did = ? LIMIT 1", [did]);
    return row ? rowToReputation(row) : null;
  }

  async listReputations(limit = MAX_REPUTATION_ROWS) {
    const rows = await this.all(
      "SELECT * FROM voter_reputation ORDER BY reputation_weight DESC, did ASC LIMIT ?",
      [limit]
    );
    return rows.map(rowToReputation);
  }

  async weightsForDids(dids) {
    if (!Array.isArray(dids) || dids.length === 0) return {};
    const out = {};
    // D1 no soporta IN con lista dinamica de forma portable: consulta por did.
    for (const did of dids) {
      const row = await this.one("SELECT did, reputation_weight FROM voter_reputation WHERE did = ? LIMIT 1", [did]);
      if (row) out[row.did] = Number(row.reputation_weight ?? DEFAULT_REPUTATION_WEIGHT);
    }
    return out;
  }
}

class SqliteVoterReputationStore extends BaseVoterReputationStore {
  constructor(db) {
    super();
    this.db = db;
    this.db.exec(VOTER_REPUTATION_TABLE_DDL);
    this.db.exec(VOTER_REPUTATION_WEIGHT_INDEX_DDL);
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

  async upsertReputation(row) {
    this.db
      .prepare(
        "INSERT INTO voter_reputation (did, actor_type, conduct_score, witness_count, verified_group, reputation_weight, computed_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(did) DO UPDATE SET actor_type = excluded.actor_type, conduct_score = excluded.conduct_score, " +
          "witness_count = excluded.witness_count, verified_group = excluded.verified_group, " +
          "reputation_weight = excluded.reputation_weight, computed_at = excluded.computed_at"
      )
      .run(row.did, row.actorType, row.conductScore, row.witnessCount, row.verifiedGroup ? 1 : 0, row.reputationWeight, row.computedAt);
  }

  async getReputation(did) {
    const row = this.db.prepare("SELECT * FROM voter_reputation WHERE did = ? LIMIT 1").get(did);
    return row ? rowToReputation(row) : null;
  }

  async listReputations(limit = MAX_REPUTATION_ROWS) {
    return this.db
      .prepare("SELECT * FROM voter_reputation ORDER BY reputation_weight DESC, did ASC LIMIT ?")
      .all(limit)
      .map(rowToReputation);
  }

  async weightsForDids(dids) {
    const out = {};
    if (!Array.isArray(dids) || dids.length === 0) return out;
    const stmt = this.db.prepare("SELECT did, reputation_weight FROM voter_reputation WHERE did = ? LIMIT 1");
    for (const did of dids) {
      const row = stmt.get(did);
      if (row) out[row.did] = Number(row.reputation_weight ?? DEFAULT_REPUTATION_WEIGHT);
    }
    return out;
  }
}

export { ACTOR_VERIFICATION_COLUMNS };

export async function createVoterReputationStore(env = {}) {
  if (env?.DB) return new D1VoterReputationStore(env.DB);
  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return new SqliteVoterReputationStore(db);
  }
  return null;
}
