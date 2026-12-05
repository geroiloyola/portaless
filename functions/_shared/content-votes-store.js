// D1 & SQLite storage adapter for DID-signed `content_votes` and `content_vote_jtis`.
import { openSqlite } from "@portaless/sqlite-driver";
import {
  CONTENT_VOTES_TABLE_DDL,
  CONTENT_VOTES_TARGET_INDEX_DDL,
  CONTENT_VOTE_JTIS_TABLE_DDL,
} from "@portaless/persistence-migrations/ddl";

const MAX_VOTE_ROWS = 5000;

function isUniqueViolation(err) {
  const code = err?.code;
  if (
    code === "SQLITE_CONSTRAINT_PRIMARYKEY" ||
    code === "SQLITE_CONSTRAINT_UNIQUE" ||
    code === "SQLITE_CONSTRAINT"
  ) {
    return true;
  }
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT|D1_ERROR.*UNIQUE/i.test(
    String(err?.message ?? "")
  );
}

function summarizeRows(targetKey, rows) {
  let upvotes = 0;
  let downvotes = 0;
  for (const row of rows) {
    const v = Number(row?.vote);
    if (v === 1) upvotes += 1;
    else if (v === -1) downvotes += 1;
  }
  return {
    target: targetKey,
    upvotes,
    downvotes,
    score: upvotes - downvotes,
  };
}

class D1ContentVotesStore {
  constructor(db) {
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.db.prepare(CONTENT_VOTES_TABLE_DDL).bind().run();
        await this.db.prepare(CONTENT_VOTES_TARGET_INDEX_DDL).bind().run();
        await this.db.prepare(CONTENT_VOTE_JTIS_TABLE_DDL).bind().run();
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async getVoteSummary(targetKey) {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare("SELECT vote FROM content_votes WHERE target_key = ?")
      .bind(targetKey)
      .all();
    return summarizeRows(targetKey, results ?? []);
  }

  async listAllContentVotes(limit = MAX_VOTE_ROWS) {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare(
        "SELECT target_key, voter_did, vote, issued_at, updated_at FROM content_votes ORDER BY issued_at DESC LIMIT ?"
      )
      .bind(limit)
      .all();
    return results ?? [];
  }

  async upsertContentVote(vote) {
    await this.ensureSchema();
    const nowIso = new Date().toISOString();

    const jtiUsed = await this.db
      .prepare("SELECT jti FROM content_vote_jtis WHERE jti = ? LIMIT 1")
      .bind(vote.jti)
      .all();
    if ((jtiUsed?.results ?? []).length > 0) {
      return {
        ok: false,
        status: 409,
        error: "replay_detected",
        message: "El identificador jti de este voto ya fue utilizado.",
      };
    }

    const existingRes = await this.db
      .prepare("SELECT issued_at FROM content_votes WHERE target_key = ? AND voter_did = ? LIMIT 1")
      .bind(vote.targetKey, vote.voterDid)
      .all();
    const existing = existingRes?.results?.[0];
    if (existing && Date.parse(vote.issuedAt) < Date.parse(existing.issued_at)) {
      return {
        ok: false,
        status: 409,
        error: "stale_vote",
        message: "Existe un voto más reciente registrado para este DID.",
      };
    }

    try {
      await this.db
        .prepare("INSERT INTO content_vote_jtis (jti, used_at) VALUES (?, ?)")
        .bind(vote.jti, nowIso)
        .run();
    } catch (err) {
      if (isUniqueViolation(err)) {
        return {
          ok: false,
          status: 409,
          error: "replay_detected",
          message: "El identificador jti de este voto ya fue utilizado.",
        };
      }
      throw err;
    }

    if (vote.vote === 0) {
      await this.db
        .prepare("DELETE FROM content_votes WHERE target_key = ? AND voter_did = ?")
        .bind(vote.targetKey, vote.voterDid)
        .run();
    } else {
      try {
        await this.db
          .prepare(
            "INSERT INTO content_votes (target_key, voter_did, vote, jti, issued_at, signature, updated_at, hybrid_alg, ml_dsa65_signature) " +
              "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
              "ON CONFLICT(target_key, voter_did) DO UPDATE SET " +
              "vote = excluded.vote, jti = excluded.jti, issued_at = excluded.issued_at, " +
              "signature = excluded.signature, updated_at = excluded.updated_at, " +
              "hybrid_alg = excluded.hybrid_alg, ml_dsa65_signature = excluded.ml_dsa65_signature"
          )
          .bind(
            vote.targetKey,
            vote.voterDid,
            vote.vote,
            vote.jti,
            vote.issuedAt,
            vote.signature,
            nowIso,
            vote.hybridAlg ?? null,
            vote.mlDsa65Signature ?? null
          )
          .run();
      } catch (err) {
        if (isUniqueViolation(err)) {
          return {
            ok: false,
            status: 409,
            error: "replay_detected",
            message: "El identificador jti de este voto ya fue utilizado.",
          };
        }
        throw err;
      }
    }

    return {
      ok: true,
      summary: await this.getVoteSummary(vote.targetKey),
    };
  }
}

class SqliteContentVotesStore {
  constructor(db) {
    this.db = db;
    this.db.exec(CONTENT_VOTES_TABLE_DDL);
    this.db.exec(CONTENT_VOTES_TARGET_INDEX_DDL);
    this.db.exec(CONTENT_VOTE_JTIS_TABLE_DDL);
  }

  async getVoteSummary(targetKey) {
    const rows = this.db
      .prepare("SELECT vote FROM content_votes WHERE target_key = ?")
      .all(targetKey);
    return summarizeRows(targetKey, rows);
  }

  async listAllContentVotes(limit = MAX_VOTE_ROWS) {
    return this.db
      .prepare(
        "SELECT target_key, voter_did, vote, issued_at, updated_at FROM content_votes ORDER BY issued_at DESC LIMIT ?"
      )
      .all(limit);
  }

  async upsertContentVote(vote) {
    const nowIso = new Date().toISOString();

    const jtiUsed = this.db
      .prepare("SELECT jti FROM content_vote_jtis WHERE jti = ? LIMIT 1")
      .get(vote.jti);
    if (jtiUsed) {
      return {
        ok: false,
        status: 409,
        error: "replay_detected",
        message: "El identificador jti de este voto ya fue utilizado.",
      };
    }

    const existing = this.db
      .prepare("SELECT issued_at FROM content_votes WHERE target_key = ? AND voter_did = ? LIMIT 1")
      .get(vote.targetKey, vote.voterDid);
    if (existing && Date.parse(vote.issuedAt) < Date.parse(existing.issued_at)) {
      return {
        ok: false,
        status: 409,
        error: "stale_vote",
        message: "Existe un voto más reciente registrado para este DID.",
      };
    }

    try {
      this.db
        .prepare("INSERT INTO content_vote_jtis (jti, used_at) VALUES (?, ?)")
        .run(vote.jti, nowIso);
    } catch (err) {
      if (isUniqueViolation(err)) {
        return {
          ok: false,
          status: 409,
          error: "replay_detected",
          message: "El identificador jti de este voto ya fue utilizado.",
        };
      }
      throw err;
    }

    if (vote.vote === 0) {
      this.db
        .prepare("DELETE FROM content_votes WHERE target_key = ? AND voter_did = ?")
        .run(vote.targetKey, vote.voterDid);
    } else {
      try {
        this.db
          .prepare(
            "INSERT INTO content_votes (target_key, voter_did, vote, jti, issued_at, signature, updated_at, hybrid_alg, ml_dsa65_signature) " +
              "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
              "ON CONFLICT(target_key, voter_did) DO UPDATE SET " +
              "vote = excluded.vote, jti = excluded.jti, issued_at = excluded.issued_at, " +
              "signature = excluded.signature, updated_at = excluded.updated_at, " +
              "hybrid_alg = excluded.hybrid_alg, ml_dsa65_signature = excluded.ml_dsa65_signature"
          )
          .run(
            vote.targetKey,
            vote.voterDid,
            vote.vote,
            vote.jti,
            vote.issuedAt,
            vote.signature,
            nowIso,
            vote.hybridAlg ?? null,
            vote.mlDsa65Signature ?? null
          );
      } catch (err) {
        if (isUniqueViolation(err)) {
          return {
            ok: false,
            status: 409,
            error: "replay_detected",
            message: "El identificador jti de este voto ya fue utilizado.",
          };
        }
        throw err;
      }
    }

    return {
      ok: true,
      summary: await this.getVoteSummary(vote.targetKey),
    };
  }
}

export async function createContentVotesStore(env = {}) {
  if (env?.DB) return new D1ContentVotesStore(env.DB);
  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return new SqliteContentVotesStore(db);
  }
  return null;
}
