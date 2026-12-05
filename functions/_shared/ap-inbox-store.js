// Persistencia del inbox ActivityPub (v0.12.0): seguidores y actividades.
//
// Dos tablas, ambas idempotentes de crear:
//   - ap_followers (actor_uri PK): un actor remoto aparece una sola vez; su
//     status pasa de 'pending' a 'accepted' cuando el Accept sale y a
//     'revoked' cuando llega un Undo.
//   - ap_inbox_activities (activity_id PK): deduplica replays y guarda el
//     payload SANEADO de un Create. `deleted_at` es el tombstone de un Delete.
//
// Nunca guarda material de firma ni HTML crudo ejecutable.

import { openSqlite } from "@portaless/sqlite-driver";
import {
  AP_FOLLOWERS_STATUS_INDEX_DDL,
  AP_FOLLOWERS_TABLE_DDL,
  AP_INBOX_ACTIVITIES_ACTOR_INDEX_DDL,
  AP_INBOX_ACTIVITIES_TABLE_DDL,
} from "@portaless/persistence-migrations/ddl";

export const AP_FOLLOWER_STATUSES = Object.freeze(["pending", "accepted", "revoked"]);

const SCHEMA_STATEMENTS = [
  AP_FOLLOWERS_TABLE_DDL,
  AP_FOLLOWERS_STATUS_INDEX_DDL,
  AP_INBOX_ACTIVITIES_TABLE_DDL,
  AP_INBOX_ACTIVITIES_ACTOR_INDEX_DDL,
];

const FOLLOWER_COLUMNS =
  "actor_uri, inbox_uri, shared_inbox_uri, follow_activity_id, status, created_at, updated_at";

const ACTIVITY_COLUMNS =
  "activity_id, actor_uri, activity_type, object_id, payload_json, received_at, deleted_at";

function rowToFollower(row) {
  if (!row) return null;
  return {
    actorUri: row.actor_uri,
    inboxUri: row.inbox_uri,
    sharedInboxUri: row.shared_inbox_uri ?? null,
    followActivityId: row.follow_activity_id ?? null,
    status: AP_FOLLOWER_STATUSES.includes(row.status) ? row.status : "pending",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToActivity(row) {
  if (!row) return null;
  return {
    activityId: row.activity_id,
    actorUri: row.actor_uri,
    activityType: row.activity_type,
    objectId: row.object_id ?? null,
    payloadJson: row.payload_json,
    receivedAt: row.received_at,
    deletedAt: row.deleted_at ?? null,
  };
}

function isUniqueViolation(error) {
  const code = error?.code;
  if (code === "SQLITE_CONSTRAINT_PRIMARYKEY" || code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT") {
    return true;
  }
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT|D1_ERROR.*UNIQUE/i.test(String(error?.message ?? ""));
}

class D1ApInboxStore {
  constructor(db) {
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        for (const sql of SCHEMA_STATEMENTS) {
          await this.db.prepare(sql).bind().run();
        }
      })().catch((error) => {
        this.ready = null;
        throw error;
      });
    }
    return this.ready;
  }

  async upsertFollower({ actorUri, inboxUri, sharedInboxUri, followActivityId, status = "pending", now }) {
    await this.ensureSchema();
    const at = now ?? new Date().toISOString();
    await this.db
      .prepare(
        "INSERT INTO ap_followers (actor_uri, inbox_uri, shared_inbox_uri, follow_activity_id, status, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(actor_uri) DO UPDATE SET inbox_uri = excluded.inbox_uri, " +
          "shared_inbox_uri = excluded.shared_inbox_uri, follow_activity_id = excluded.follow_activity_id, " +
          "status = excluded.status, updated_at = excluded.updated_at"
      )
      .bind(actorUri, inboxUri, sharedInboxUri ?? null, followActivityId ?? null, status, at, at)
      .run();
    return this.getFollower(actorUri);
  }

  async getFollower(actorUri) {
    await this.ensureSchema();
    const row = await this.db
      .prepare(`SELECT ${FOLLOWER_COLUMNS} FROM ap_followers WHERE actor_uri = ? LIMIT 1`)
      .bind(actorUri)
      .first();
    return rowToFollower(row);
  }

  async setFollowerStatus(actorUri, status, now) {
    await this.ensureSchema();
    const result = await this.db
      .prepare("UPDATE ap_followers SET status = ?, updated_at = ? WHERE actor_uri = ?")
      .bind(status, now ?? new Date().toISOString(), actorUri)
      .run();
    return Number(result?.meta?.changes ?? 0) > 0;
  }

  async countFollowers(status) {
    await this.ensureSchema();
    const row = status
      ? await this.db.prepare("SELECT COUNT(*) AS n FROM ap_followers WHERE status = ?").bind(status).first()
      : await this.db.prepare("SELECT COUNT(*) AS n FROM ap_followers").bind().first();
    return Number(row?.n ?? 0);
  }

  async recordActivity(record) {
    await this.ensureSchema();
    try {
      await this.db
        .prepare(
          "INSERT INTO ap_inbox_activities (activity_id, actor_uri, activity_type, object_id, payload_json, received_at) " +
            "VALUES (?, ?, ?, ?, ?, ?)"
        )
        .bind(
          record.activityId,
          record.actorUri,
          record.activityType,
          record.objectId ?? null,
          record.payloadJson,
          record.receivedAt
        )
        .run();
      return { ok: true, duplicate: false };
    } catch (error) {
      if (isUniqueViolation(error)) return { ok: true, duplicate: true };
      throw error;
    }
  }

  async getActivity(activityId) {
    await this.ensureSchema();
    const row = await this.db
      .prepare(`SELECT ${ACTIVITY_COLUMNS} FROM ap_inbox_activities WHERE activity_id = ? LIMIT 1`)
      .bind(activityId)
      .first();
    return rowToActivity(row);
  }

  async findByObject(objectId) {
    await this.ensureSchema();
    const row = await this.db
      .prepare(
        `SELECT ${ACTIVITY_COLUMNS} FROM ap_inbox_activities WHERE activity_id = ? OR object_id = ? ORDER BY received_at DESC LIMIT 1`
      )
      .bind(objectId, objectId)
      .first();
    return rowToActivity(row);
  }

  async tombstone(activityId, now) {
    await this.ensureSchema();
    const result = await this.db
      .prepare("UPDATE ap_inbox_activities SET deleted_at = ? WHERE activity_id = ? AND deleted_at IS NULL")
      .bind(now ?? new Date().toISOString(), activityId)
      .run();
    return Number(result?.meta?.changes ?? 0) > 0;
  }

  async listActivities(actorUri, limit = 50) {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare(
        `SELECT ${ACTIVITY_COLUMNS} FROM ap_inbox_activities WHERE actor_uri = ? AND deleted_at IS NULL ` +
          "ORDER BY received_at DESC LIMIT ?"
      )
      .bind(actorUri, Math.max(1, Math.min(200, Number(limit) || 50)))
      .all();
    return (results ?? []).map(rowToActivity);
  }
}

class SqliteApInboxStore {
  constructor(db) {
    this.db = db;
    for (const sql of SCHEMA_STATEMENTS) this.db.exec(sql);
  }

  async upsertFollower({ actorUri, inboxUri, sharedInboxUri, followActivityId, status = "pending", now }) {
    const at = now ?? new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO ap_followers (actor_uri, inbox_uri, shared_inbox_uri, follow_activity_id, status, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(actor_uri) DO UPDATE SET inbox_uri = excluded.inbox_uri, " +
          "shared_inbox_uri = excluded.shared_inbox_uri, follow_activity_id = excluded.follow_activity_id, " +
          "status = excluded.status, updated_at = excluded.updated_at"
      )
      .run(actorUri, inboxUri, sharedInboxUri ?? null, followActivityId ?? null, status, at, at);
    return this.getFollower(actorUri);
  }

  async getFollower(actorUri) {
    return rowToFollower(
      this.db.prepare(`SELECT ${FOLLOWER_COLUMNS} FROM ap_followers WHERE actor_uri = ? LIMIT 1`).get(actorUri)
    );
  }

  async setFollowerStatus(actorUri, status, now) {
    const info = this.db
      .prepare("UPDATE ap_followers SET status = ?, updated_at = ? WHERE actor_uri = ?")
      .run(status, now ?? new Date().toISOString(), actorUri);
    return Number(info?.changes ?? 0) > 0;
  }

  async countFollowers(status) {
    const row = status
      ? this.db.prepare("SELECT COUNT(*) AS n FROM ap_followers WHERE status = ?").get(status)
      : this.db.prepare("SELECT COUNT(*) AS n FROM ap_followers").get();
    return Number(row?.n ?? 0);
  }

  async recordActivity(record) {
    try {
      this.db
        .prepare(
          "INSERT INTO ap_inbox_activities (activity_id, actor_uri, activity_type, object_id, payload_json, received_at) " +
            "VALUES (?, ?, ?, ?, ?, ?)"
        )
        .run(
          record.activityId,
          record.actorUri,
          record.activityType,
          record.objectId ?? null,
          record.payloadJson,
          record.receivedAt
        );
      return { ok: true, duplicate: false };
    } catch (error) {
      if (isUniqueViolation(error)) return { ok: true, duplicate: true };
      throw error;
    }
  }

  async getActivity(activityId) {
    return rowToActivity(
      this.db.prepare(`SELECT ${ACTIVITY_COLUMNS} FROM ap_inbox_activities WHERE activity_id = ? LIMIT 1`).get(activityId)
    );
  }

  async findByObject(objectId) {
    return rowToActivity(
      this.db
        .prepare(
          `SELECT ${ACTIVITY_COLUMNS} FROM ap_inbox_activities WHERE activity_id = ? OR object_id = ? ORDER BY received_at DESC LIMIT 1`
        )
        .get(objectId, objectId)
    );
  }

  async tombstone(activityId, now) {
    const info = this.db
      .prepare("UPDATE ap_inbox_activities SET deleted_at = ? WHERE activity_id = ? AND deleted_at IS NULL")
      .run(now ?? new Date().toISOString(), activityId);
    return Number(info?.changes ?? 0) > 0;
  }

  async listActivities(actorUri, limit = 50) {
    return this.db
      .prepare(
        `SELECT ${ACTIVITY_COLUMNS} FROM ap_inbox_activities WHERE actor_uri = ? AND deleted_at IS NULL ` +
          "ORDER BY received_at DESC LIMIT ?"
      )
      .all(actorUri, Math.max(1, Math.min(200, Number(limit) || 50)))
      .map(rowToActivity);
  }
}

export async function createApInboxStore(env = {}) {
  if (env?.DB) return new D1ApInboxStore(env.DB);
  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return new SqliteApInboxStore(db);
  }
  return null;
}
