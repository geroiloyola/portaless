// D1 & SQLite storage adapter for `publications` table.
import { openSqlite } from "@portaless/sqlite-driver";
import {
  PUBLICATIONS_STATUS_INDEX_DDL,
  PUBLICATIONS_TABLE_DDL,
} from "@portaless/persistence-migrations/ddl";
import { isPublicationLive } from "./publications.js";

export const DUPLICATE_PUBLICATION_SLUG = "DUPLICATE_PUBLICATION_SLUG";
const MAX_ROWS = 200;

function isUniqueViolation(err) {
  const code = err?.code;
  if (code === "SQLITE_CONSTRAINT_PRIMARYKEY" || code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT") {
    return true;
  }
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT|D1_ERROR.*UNIQUE/i.test(String(err?.message ?? ""));
}

function rowToPublication(row) {
  if (!row) return null;
  let flairs = [];
  try {
    const parsed = JSON.parse(row.flairs_json || "[]");
    if (Array.isArray(parsed)) flairs = parsed;
  } catch {
    flairs = [];
  }
  let repostOf = null;
  if (row.repost_of_json) {
    try {
      const parsed = JSON.parse(row.repost_of_json);
      if (parsed && typeof parsed === "object") repostOf = parsed;
    } catch {
      repostOf = null;
    }
  }
  return {
    slug: row.slug,
    title: row.title,
    description: row.description ?? "",
    body: row.body ?? "",
    flairs,
    status: row.status === "published" ? "published" : "draft",
    lang: row.lang === "en" ? "en" : "es",
    pubDate: row.pub_date,
    publishAt: row.publish_at ?? null,
    authorId: row.author_id ?? null,
    repostOf,
    // v21: resumen de provenance declarada (nunca author_id en lo publico).
    provenance: row.provenance ?? "manual",
    lastActorDid: row.last_actor_did ?? null,
    lastActorType: row.last_actor_type ?? null,
    provenanceHead: row.provenance_head ?? null,
    // M-20A (v29): control de acceso del paywall en Modo Nodo.
    access: row.access ?? "public",
    teaser: row.teaser ?? null,
    offerSlug: row.offer_slug ?? null,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by ?? null,
  };
}

class D1PublicationsStore {
  constructor(db) {
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.db.prepare(PUBLICATIONS_TABLE_DDL).bind().run();
        await this.db.prepare(PUBLICATIONS_STATUS_INDEX_DDL).bind().run();
        for (const colSql of [
          "ALTER TABLE publications ADD COLUMN publish_at TEXT",
          "ALTER TABLE publications ADD COLUMN author_id TEXT",
          "ALTER TABLE publications ADD COLUMN repost_of_json TEXT",
          "ALTER TABLE publications ADD COLUMN provenance TEXT NOT NULL DEFAULT 'manual'",
          "ALTER TABLE publications ADD COLUMN last_actor_did TEXT",
          "ALTER TABLE publications ADD COLUMN last_actor_type TEXT",
          "ALTER TABLE publications ADD COLUMN provenance_head TEXT",
          // M-20A (v29): paywall en Modo Nodo.
          "ALTER TABLE publications ADD COLUMN access TEXT NOT NULL DEFAULT 'public'",
          "ALTER TABLE publications ADD COLUMN teaser TEXT",
          "ALTER TABLE publications ADD COLUMN offer_slug TEXT",
        ]) {
          try {
            await this.db.prepare(colSql).bind().run();
          } catch {
            // Column already exists.
          }
        }
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async listAll() {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare("SELECT slug, title, description, body, flairs_json, status, lang, pub_date, publish_at, author_id, repost_of_json, provenance, last_actor_did, last_actor_type, provenance_head, access, teaser, offer_slug, updated_at, updated_by FROM publications ORDER BY updated_at DESC LIMIT ?")
      .bind(MAX_ROWS)
      .all();
    return (results ?? []).map(rowToPublication);
  }

  async listPublished(now = new Date()) {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare("SELECT slug, title, description, body, flairs_json, status, lang, pub_date, publish_at, author_id, repost_of_json, provenance, last_actor_did, last_actor_type, provenance_head, access, teaser, offer_slug, updated_at, updated_by FROM publications WHERE status = 'published' ORDER BY pub_date DESC LIMIT ?")
      .bind(MAX_ROWS)
      .all();
    return (results ?? []).map(rowToPublication).filter((p) => isPublicationLive(p, now));
  }

  async getBySlug(slug) {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare("SELECT slug, title, description, body, flairs_json, status, lang, pub_date, publish_at, author_id, repost_of_json, provenance, last_actor_did, last_actor_type, provenance_head, access, teaser, offer_slug, updated_at, updated_by FROM publications WHERE slug = ? LIMIT 1")
      .bind(slug)
      .all();
    return rowToPublication(results?.[0] ?? null);
  }

  async create(pub) {
    await this.ensureSchema();
    const repostJson = pub.repostOf ? JSON.stringify(pub.repostOf) : null;
    try {
      await this.db
        .prepare(
          "INSERT INTO publications (slug, title, description, body, flairs_json, status, lang, pub_date, publish_at, author_id, repost_of_json, access, teaser, offer_slug, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .bind(
          pub.slug,
          pub.title,
          pub.description ?? "",
          pub.body ?? "",
          JSON.stringify(pub.flairs ?? []),
          pub.status ?? "draft",
          pub.lang ?? "es",
          pub.pubDate,
          pub.publishAt ?? null,
          pub.authorId ?? null,
          repostJson,
          pub.access ?? "public",
          pub.teaser ?? null,
          pub.offerSlug ?? null,
          pub.updatedAt,
          pub.updatedBy ?? null
        )
        .run();
    } catch (err) {
      if (isUniqueViolation(err)) throw new Error(DUPLICATE_PUBLICATION_SLUG);
      throw err;
    }
    return this.getBySlug(pub.slug);
  }

  async update(slug, patch) {
    await this.ensureSchema();
    const existing = await this.getBySlug(slug);
    if (!existing) return null;
    const nextRepost = patch.repostOf !== undefined ? patch.repostOf : existing.repostOf;
    const next = {
      title: patch.title ?? existing.title,
      description: patch.description ?? existing.description,
      body: patch.body ?? existing.body,
      flairs: patch.flairs ?? existing.flairs,
      status: patch.status ?? existing.status,
      lang: patch.lang ?? existing.lang,
      pubDate: patch.pubDate ?? existing.pubDate,
      publishAt: patch.publishAt !== undefined ? patch.publishAt : existing.publishAt,
      repostOfJson: nextRepost ? JSON.stringify(nextRepost) : null,
      access: patch.access ?? existing.access ?? "public",
      teaser: patch.teaser !== undefined ? patch.teaser : existing.teaser,
      offerSlug: patch.offerSlug !== undefined ? patch.offerSlug : existing.offerSlug,
      updatedAt: patch.updatedAt ?? new Date().toISOString(),
      updatedBy: patch.updatedBy ?? existing.updatedBy,
    };
    await this.db
      .prepare(
        "UPDATE publications SET title = ?, description = ?, body = ?, flairs_json = ?, status = ?, lang = ?, pub_date = ?, publish_at = ?, repost_of_json = ?, access = ?, teaser = ?, offer_slug = ?, updated_at = ?, updated_by = ? WHERE slug = ?"
      )
      .bind(
        next.title,
        next.description,
        next.body,
        JSON.stringify(next.flairs),
        next.status,
        next.lang,
        next.pubDate,
        next.publishAt,
        next.repostOfJson,
        next.access,
        next.teaser,
        next.offerSlug,
        next.updatedAt,
        next.updatedBy,
        slug
      )
      .run();
    return this.getBySlug(slug);
  }

  async remove(slug) {
    await this.ensureSchema();
    const res = await this.db.prepare("DELETE FROM publications WHERE slug = ?").bind(slug).run();
    return Number(res?.meta?.changes ?? res?.changes ?? 0) > 0;
  }
}

class SqlitePublicationsStore {
  constructor(db) {
    this.db = db;
    this.db.exec(PUBLICATIONS_TABLE_DDL);
    this.db.exec(PUBLICATIONS_STATUS_INDEX_DDL);
    for (const colSql of [
      "ALTER TABLE publications ADD COLUMN publish_at TEXT",
      "ALTER TABLE publications ADD COLUMN author_id TEXT",
      "ALTER TABLE publications ADD COLUMN repost_of_json TEXT",
          "ALTER TABLE publications ADD COLUMN provenance TEXT NOT NULL DEFAULT 'manual'",
          "ALTER TABLE publications ADD COLUMN last_actor_did TEXT",
          "ALTER TABLE publications ADD COLUMN last_actor_type TEXT",
          "ALTER TABLE publications ADD COLUMN provenance_head TEXT",
          // M-20A (v29): paywall en Modo Nodo.
          "ALTER TABLE publications ADD COLUMN access TEXT NOT NULL DEFAULT 'public'",
          "ALTER TABLE publications ADD COLUMN teaser TEXT",
          "ALTER TABLE publications ADD COLUMN offer_slug TEXT",
    ]) {
      try {
        this.db.exec(colSql);
      } catch {
        // Column already exists.
      }
    }
  }

  async listAll() {
    const rows = this.db
      .prepare("SELECT slug, title, description, body, flairs_json, status, lang, pub_date, publish_at, author_id, repost_of_json, provenance, last_actor_did, last_actor_type, provenance_head, access, teaser, offer_slug, updated_at, updated_by FROM publications ORDER BY updated_at DESC LIMIT ?")
      .all(MAX_ROWS);
    return rows.map(rowToPublication);
  }

  async listPublished(now = new Date()) {
    const rows = this.db
      .prepare("SELECT slug, title, description, body, flairs_json, status, lang, pub_date, publish_at, author_id, repost_of_json, provenance, last_actor_did, last_actor_type, provenance_head, access, teaser, offer_slug, updated_at, updated_by FROM publications WHERE status = 'published' ORDER BY pub_date DESC LIMIT ?")
      .all(MAX_ROWS);
    return rows.map(rowToPublication).filter((p) => isPublicationLive(p, now));
  }

  async getBySlug(slug) {
    const row = this.db
      .prepare("SELECT slug, title, description, body, flairs_json, status, lang, pub_date, publish_at, author_id, repost_of_json, provenance, last_actor_did, last_actor_type, provenance_head, access, teaser, offer_slug, updated_at, updated_by FROM publications WHERE slug = ? LIMIT 1")
      .get(slug);
    return rowToPublication(row ?? null);
  }

  async create(pub) {
    const repostJson = pub.repostOf ? JSON.stringify(pub.repostOf) : null;
    try {
      this.db
        .prepare(
          "INSERT INTO publications (slug, title, description, body, flairs_json, status, lang, pub_date, publish_at, author_id, repost_of_json, access, teaser, offer_slug, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .run(
          pub.slug,
          pub.title,
          pub.description ?? "",
          pub.body ?? "",
          JSON.stringify(pub.flairs ?? []),
          pub.status ?? "draft",
          pub.lang ?? "es",
          pub.pubDate,
          pub.publishAt ?? null,
          pub.authorId ?? null,
          repostJson,
          pub.access ?? "public",
          pub.teaser ?? null,
          pub.offerSlug ?? null,
          pub.updatedAt,
          pub.updatedBy ?? null
        );
    } catch (err) {
      if (isUniqueViolation(err)) throw new Error(DUPLICATE_PUBLICATION_SLUG);
      throw err;
    }
    return this.getBySlug(pub.slug);
  }

  async update(slug, patch) {
    const existing = await this.getBySlug(slug);
    if (!existing) return null;
    const nextRepost = patch.repostOf !== undefined ? patch.repostOf : existing.repostOf;
    const next = {
      title: patch.title ?? existing.title,
      description: patch.description ?? existing.description,
      body: patch.body ?? existing.body,
      flairs: patch.flairs ?? existing.flairs,
      status: patch.status ?? existing.status,
      lang: patch.lang ?? existing.lang,
      pubDate: patch.pubDate ?? existing.pubDate,
      publishAt: patch.publishAt !== undefined ? patch.publishAt : existing.publishAt,
      repostOfJson: nextRepost ? JSON.stringify(nextRepost) : null,
      access: patch.access ?? existing.access ?? "public",
      teaser: patch.teaser !== undefined ? patch.teaser : existing.teaser,
      offerSlug: patch.offerSlug !== undefined ? patch.offerSlug : existing.offerSlug,
      updatedAt: patch.updatedAt ?? new Date().toISOString(),
      updatedBy: patch.updatedBy ?? existing.updatedBy,
    };
    this.db
      .prepare(
        "UPDATE publications SET title = ?, description = ?, body = ?, flairs_json = ?, status = ?, lang = ?, pub_date = ?, publish_at = ?, repost_of_json = ?, access = ?, teaser = ?, offer_slug = ?, updated_at = ?, updated_by = ? WHERE slug = ?"
      )
      .run(
        next.title,
        next.description,
        next.body,
        JSON.stringify(next.flairs),
        next.status,
        next.lang,
        next.pubDate,
        next.publishAt,
        next.repostOfJson,
        next.access,
        next.teaser,
        next.offerSlug,
        next.updatedAt,
        next.updatedBy,
        slug
      );
    return this.getBySlug(slug);
  }

  async remove(slug) {
    const info = this.db.prepare("DELETE FROM publications WHERE slug = ?").run(slug);
    return Number(info?.changes ?? 0) > 0;
  }
}

export async function createPublicationsStore(env = {}) {
  if (env?.DB) return new D1PublicationsStore(env.DB);
  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return new SqlitePublicationsStore(db);
  }
  return null;
}
