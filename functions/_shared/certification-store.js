// Store dual D1/SQLite para certificacion comunitaria (v22): lee
// community_attestations por target, actors (did_name/tipo) y
// witness_observations. El calculo vive en src/lib/certification-core.mjs.
import { openSqlite } from "@portaless/sqlite-driver";
import { CERTIFICATION_CATEGORY, targetSubVariants } from "../../src/lib/certification-core.mjs";

const MAX_ATTESTATION_ROWS = 2000;

async function d1All(db, sql, params = []) {
  try {
    const res = await db.prepare(sql).bind(...params).all();
    return Array.isArray(res?.results) ? res.results : [];
  } catch {
    return [];
  }
}

function sqliteAll(db, sql, params = []) {
  try {
    return db.prepare(sql).all(...params);
  } catch {
    return [];
  }
}

async function d1One(db, sql, params = []) {
  const rows = await d1All(db, sql, params);
  return rows[0] ?? null;
}

class BaseCertificationStore {
  /** Atestaciones de veracidad (content_accuracy) cuyo sub matchea el target. */
  async listAttestationsForTarget(type, key) {
    const variants = new Set(targetSubVariants(type, key));
    const rows = await this.all(
      `SELECT iss, jti, sub, category, val, iat, received_at FROM community_attestations WHERE category = ? ORDER BY iat DESC, jti DESC, iss ASC LIMIT ?`,
      [CERTIFICATION_CATEGORY, MAX_ATTESTATION_ROWS]
    );
    return rows.filter((r) => r && variants.has(String(r.sub ?? "")));
  }

  /** Mapa did -> { type, displayName } para los emisores dados. */
  async actorsMapForDids(dids) {
    const out = {};
    for (const did of Array.isArray(dids) ? dids : []) {
      if (!did) continue;
      try {
        const row = await this.one("SELECT did, type, display_name, verification FROM actors WHERE did = ? LIMIT 1", [did]);
        if (row) out[row.did] = { type: row.type, displayName: row.display_name, verification: row.verification };
      } catch {
        // tabla ausente (DB minima): se omite el nombre
      }
    }
    return out;
  }

  /** Testigos distintos que re-verificaron el target (subject_did matchea). */
  async witnessCountForTarget(type, key) {
    const variants = targetSubVariants(type, key);
    const set = new Set();
    for (const sub of variants) {
      try {
        const rows = await this.all(
          "SELECT DISTINCT witness_did FROM witness_observations WHERE subject_did = ?",
          [sub]
        );
        for (const r of rows) if (r?.witness_did) set.add(r.witness_did);
      } catch {
        // tabla ausente
      }
    }
    return set.size;
  }
}

class D1CertificationStore extends BaseCertificationStore {
  constructor(db) {
    super();
    this.db = db;
  }

  async all(sql, params) {
    return d1All(this.db, sql, params);
  }

  async one(sql, params) {
    return d1One(this.db, sql, params);
  }
}

class SqliteCertificationStore extends BaseCertificationStore {
  constructor(db) {
    super();
    this.db = db;
  }

  async all(sql, params) {
    return sqliteAll(this.db, sql, params);
  }

  async one(sql, params) {
    try {
      return this.db.prepare(sql).get(...params) ?? null;
    } catch {
      return null;
    }
  }
}

export async function createCertificationStore(env = {}) {
  if (env?.DB) return new D1CertificationStore(env.DB);
  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return new SqliteCertificationStore(db);
  }
  return null;
}
