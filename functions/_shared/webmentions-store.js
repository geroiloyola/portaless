// D1 & SQLite storage adapter for W3C Webmentions with fail-closed moderation.

import { openSqlite } from "@portaless/sqlite-driver";
import {
  WEBMENTIONS_TABLE_DDL,
  WEBMENTIONS_TARGET_STATUS_INDEX_DDL,
} from "@portaless/persistence-migrations/ddl";

function rowToWebmention(row) {
  if (!row) return null;
  return {
    id: row.id,
    sourceUrl: row.source_url,
    targetUrl: row.target_url,
    targetKey: row.target_key,
    mentionType: row.mention_type,
    authorName: row.author_name || "",
    authorUrl: row.author_url || "",
    excerpt: row.excerpt || "",
    status: row.status,
    verifiedAt: row.verified_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

class D1WebmentionsStore {
  constructor(db) {
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.db.prepare(WEBMENTIONS_TABLE_DDL).bind().run();
        await this.db.prepare(WEBMENTIONS_TARGET_STATUS_INDEX_DDL).bind().run();
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async upsertVerifiedMention(input) {
    await this.ensureSchema();
    const now = new Date().toISOString();
    const existing = await this.db
      .prepare("SELECT * FROM webmentions WHERE source_url = ? AND target_key = ? LIMIT 1")
      .bind(input.sourceUrl, input.targetKey)
      .first();

    if (existing) {
      await this.db
        .prepare(
          "UPDATE webmentions SET target_url = ?, mention_type = ?, author_name = ?, author_url = ?, excerpt = ?, verified_at = ?, updated_at = ? WHERE id = ?",
        )
        .bind(
          input.targetUrl,
          input.mentionType,
          input.authorName || "",
          input.authorUrl || "",
          input.excerpt || "",
          now,
          now,
          existing.id,
        )
        .run();
      const updated = await this.db.prepare("SELECT * FROM webmentions WHERE id = ?").bind(existing.id).first();
      return rowToWebmention(updated);
    }

    const id = crypto.randomUUID();
    await this.db
      .prepare(
        "INSERT INTO webmentions (id, source_url, target_url, target_key, mention_type, author_name, author_url, excerpt, status, verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)",
      )
      .bind(
        id,
        input.sourceUrl,
        input.targetUrl,
        input.targetKey,
        input.mentionType,
        input.authorName || "",
        input.authorUrl || "",
        input.excerpt || "",
        now,
        now,
        now,
      )
      .run();
    const created = await this.db.prepare("SELECT * FROM webmentions WHERE id = ?").bind(id).first();
    return rowToWebmention(created);
  }

  async deleteBySourceAndTarget(sourceUrl, targetKey) {
    await this.ensureSchema();
    const res = await this.db
      .prepare("DELETE FROM webmentions WHERE source_url = ? AND target_key = ?")
      .bind(sourceUrl, targetKey)
      .run();
    return Number(res?.meta?.changes || 0) > 0;
  }

  async listApprovedByTargetKey(targetKey) {
    await this.ensureSchema();
    const res = await this.db
      .prepare("SELECT * FROM webmentions WHERE target_key = ? AND status = 'approved' ORDER BY verified_at DESC")
      .bind(targetKey)
      .all();
    return (res.results || []).map(rowToWebmention);
  }

  async listAll(statusFilter = "") {
    await this.ensureSchema();
    const res = statusFilter
      ? await this.db
          .prepare("SELECT * FROM webmentions WHERE status = ? ORDER BY created_at DESC")
          .bind(statusFilter)
          .all()
      : await this.db.prepare("SELECT * FROM webmentions ORDER BY created_at DESC").bind().all();
    return (res.results || []).map(rowToWebmention);
  }

  async getCounts() {
    await this.ensureSchema();
    const res = await this.db
      .prepare("SELECT status, COUNT(*) as cnt FROM webmentions GROUP BY status")
      .bind()
      .all();
    const counts = { pending: 0, approved: 0, rejected: 0, spam: 0, total: 0 };
    for (const row of res.results || []) {
      const cnt = Number(row.cnt || 0);
      if (row.status in counts) counts[row.status] = cnt;
      counts.total += cnt;
    }
    return counts;
  }

  async updateStatus(id, status) {
    await this.ensureSchema();
    const now = new Date().toISOString();
    const res = await this.db
      .prepare("UPDATE webmentions SET status = ?, updated_at = ? WHERE id = ?")
      .bind(status, now, id)
      .run();
    if (!Number(res?.meta?.changes || 0)) return null;
    const updated = await this.db.prepare("SELECT * FROM webmentions WHERE id = ?").bind(id).first();
    return rowToWebmention(updated);
  }

  async deleteById(id) {
    await this.ensureSchema();
    const res = await this.db.prepare("DELETE FROM webmentions WHERE id = ?").bind(id).run();
    return Number(res?.meta?.changes || 0) > 0;
  }
}

class SqliteWebmentionsStore {
  constructor(db) {
    this.db = db;
    this.db.exec(WEBMENTIONS_TABLE_DDL);
    this.db.exec(WEBMENTIONS_TARGET_STATUS_INDEX_DDL);
  }

  async upsertVerifiedMention(input) {
    const now = new Date().toISOString();
    const existing = this.db
      .prepare("SELECT * FROM webmentions WHERE source_url = ? AND target_key = ? LIMIT 1")
      .get(input.sourceUrl, input.targetKey);

    if (existing) {
      this.db
        .prepare(
          "UPDATE webmentions SET target_url = ?, mention_type = ?, author_name = ?, author_url = ?, excerpt = ?, verified_at = ?, updated_at = ? WHERE id = ?",
        )
        .run(
          input.targetUrl,
          input.mentionType,
          input.authorName || "",
          input.authorUrl || "",
          input.excerpt || "",
          now,
          now,
          existing.id,
        );
      return rowToWebmention(this.db.prepare("SELECT * FROM webmentions WHERE id = ?").get(existing.id));
    }

    const id = crypto.randomUUID();
    this.db
      .prepare(
        "INSERT INTO webmentions (id, source_url, target_url, target_key, mention_type, author_name, author_url, excerpt, status, verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)",
      )
      .run(
        id,
        input.sourceUrl,
        input.targetUrl,
        input.targetKey,
        input.mentionType,
        input.authorName || "",
        input.authorUrl || "",
        input.excerpt || "",
        now,
        now,
        now,
      );
    return rowToWebmention(this.db.prepare("SELECT * FROM webmentions WHERE id = ?").get(id));
  }

  async deleteBySourceAndTarget(sourceUrl, targetKey) {
    const res = this.db
      .prepare("DELETE FROM webmentions WHERE source_url = ? AND target_key = ?")
      .run(sourceUrl, targetKey);
    return Number(res?.changes || 0) > 0;
  }

  async listApprovedByTargetKey(targetKey) {
    return this.db
      .prepare("SELECT * FROM webmentions WHERE target_key = ? AND status = 'approved' ORDER BY verified_at DESC")
      .all(targetKey)
      .map(rowToWebmention);
  }

  async listAll(statusFilter = "") {
    const rows = statusFilter
      ? this.db.prepare("SELECT * FROM webmentions WHERE status = ? ORDER BY created_at DESC").all(statusFilter)
      : this.db.prepare("SELECT * FROM webmentions ORDER BY created_at DESC").all();
    return rows.map(rowToWebmention);
  }

  async getCounts() {
    const rows = this.db
      .prepare("SELECT status, COUNT(*) as cnt FROM webmentions GROUP BY status")
      .all();
    const counts = { pending: 0, approved: 0, rejected: 0, spam: 0, total: 0 };
    for (const row of rows) {
      const cnt = Number(row.cnt || 0);
      if (row.status in counts) counts[row.status] = cnt;
      counts.total += cnt;
    }
    return counts;
  }

  async updateStatus(id, status) {
    const now = new Date().toISOString();
    const res = this.db
      .prepare("UPDATE webmentions SET status = ?, updated_at = ? WHERE id = ?")
      .run(status, now, id);
    if (!Number(res?.changes || 0)) return null;
    return rowToWebmention(this.db.prepare("SELECT * FROM webmentions WHERE id = ?").get(id));
  }

  async deleteById(id) {
    const res = this.db.prepare("DELETE FROM webmentions WHERE id = ?").run(id);
    return Number(res?.changes || 0) > 0;
  }
}

export async function createWebmentionsStore(env) {
  if (env && env.DB) {
    return new D1WebmentionsStore(env.DB);
  }
  const dbPath = env && (env.PORTALESS_SQLITE_PATH || env.PORTALESS_DB_PATH);
  if (!dbPath) {
    return null;
  }
  const db = await openSqlite(dbPath);
  return new SqliteWebmentionsStore(db);
}
