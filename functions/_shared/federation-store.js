// D1 & SQLite storage adapter for node content federation (federated_peers & federated_items).

import { openSqlite } from "@portaless/sqlite-driver";
import {
  FEDERATED_ITEMS_PUBLISHED_INDEX_DDL,
  FEDERATED_ITEMS_TABLE_DDL,
  FEDERATED_PEERS_TABLE_DDL,
} from "@portaless/persistence-migrations/ddl";

function rowToPeer(row) {
  if (!row) return null;
  return {
    id: row.id,
    origin: row.origin,
    did: row.did,
    publicKeyB64: row.public_key_b64,
    displayName: row.display_name || "",
    status: row.status,
    lastSyncedAt: row.last_synced_at || null,
    lastError: row.last_error || null,
    itemCount: Number(row.item_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToItem(row) {
  if (!row) return null;
  let flairs = [];
  try {
    const parsed = JSON.parse(row.flairs_json || "[]");
    if (Array.isArray(parsed)) flairs = parsed;
  } catch {
    flairs = [];
  }
  return {
    id: row.id,
    peerId: row.peer_id,
    peerOrigin: row.peer_origin,
    peerDid: row.peer_did,
    peerName: row.peer_name || "",
    slug: row.slug,
    url: row.url,
    title: row.title,
    description: row.description,
    flairs,
    publishedAt: row.published_at,
    verifiedAt: row.verified_at,
  };
}

class D1FederationStore {
  constructor(db) {
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        await this.db.prepare(FEDERATED_PEERS_TABLE_DDL).bind().run();
        await this.db.prepare(FEDERATED_ITEMS_TABLE_DDL).bind().run();
        await this.db.prepare(FEDERATED_ITEMS_PUBLISHED_INDEX_DDL).bind().run();
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async listPeers() {
    await this.ensureSchema();
    const res = await this.db
      .prepare(
        "SELECT p.*, (SELECT COUNT(*) FROM federated_items i WHERE i.peer_id = p.id) AS item_count FROM federated_peers p ORDER BY p.created_at DESC",
      )
      .bind()
      .all();
    return (res.results || []).map(rowToPeer);
  }

  async getPeerById(id) {
    await this.ensureSchema();
    const row = await this.db
      .prepare(
        "SELECT p.*, (SELECT COUNT(*) FROM federated_items i WHERE i.peer_id = p.id) AS item_count FROM federated_peers p WHERE p.id = ? LIMIT 1",
      )
      .bind(id)
      .first();
    return rowToPeer(row);
  }

  async getPeerByOrigin(origin) {
    await this.ensureSchema();
    const row = await this.db
      .prepare("SELECT * FROM federated_peers WHERE origin = ? LIMIT 1")
      .bind(origin)
      .first();
    return rowToPeer(row);
  }

  async createPeer(input) {
    await this.ensureSchema();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await this.db
      .prepare(
        "INSERT INTO federated_peers (id, origin, did, public_key_b64, display_name, status, last_synced_at, last_error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', NULL, NULL, ?, ?)",
      )
      .bind(id, input.origin, input.did, input.publicKeyB64, input.displayName || "", now, now)
      .run();
    return this.getPeerById(id);
  }

  async updatePeer(id, patch) {
    await this.ensureSchema();
    const existing = await this.getPeerById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const nextStatus = patch.status === "paused" || patch.status === "active" ? patch.status : existing.status;
    const nextName = patch.displayName !== undefined ? String(patch.displayName || "").trim() : existing.displayName;
    await this.db
      .prepare("UPDATE federated_peers SET status = ?, display_name = ?, updated_at = ? WHERE id = ?")
      .bind(nextStatus, nextName, now, id)
      .run();
    return this.getPeerById(id);
  }

  async deletePeer(id) {
    await this.ensureSchema();
    await this.db.prepare("DELETE FROM federated_items WHERE peer_id = ?").bind(id).run();
    const res = await this.db.prepare("DELETE FROM federated_peers WHERE id = ?").bind(id).run();
    return Number(res?.meta?.changes || 0) > 0;
  }

  async replacePeerItems(peer, items) {
    await this.ensureSchema();
    const now = new Date().toISOString();
    await this.db.prepare("DELETE FROM federated_items WHERE peer_id = ?").bind(peer.id).run();
    for (const item of items) {
      await this.db
        .prepare(
          "INSERT INTO federated_items (id, peer_id, peer_origin, peer_did, slug, url, title, description, flairs_json, published_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(
          crypto.randomUUID(),
          peer.id,
          peer.origin,
          peer.did,
          item.slug,
          item.url,
          item.title,
          item.description,
          JSON.stringify(item.flairs || []),
          item.publishedAt,
          now,
        )
        .run();
    }
    await this.db
      .prepare("UPDATE federated_peers SET last_synced_at = ?, last_error = NULL, updated_at = ? WHERE id = ?")
      .bind(now, now, peer.id)
      .run();
    return this.getPeerById(peer.id);
  }

  async markPeerSyncError(peerId, errMsg) {
    await this.ensureSchema();
    const now = new Date().toISOString();
    await this.db
      .prepare("UPDATE federated_peers SET last_error = ?, updated_at = ? WHERE id = ?")
      .bind(String(errMsg || "SYNC_FAILED").slice(0, 240), now, peerId)
      .run();
    return this.getPeerById(peerId);
  }

  async listActiveFederatedItems(limit = 50) {
    await this.ensureSchema();
    const res = await this.db
      .prepare(
        "SELECT i.*, p.display_name AS peer_name FROM federated_items i JOIN federated_peers p ON p.id = i.peer_id WHERE p.status = 'active' ORDER BY i.published_at DESC LIMIT ?",
      )
      .bind(limit)
      .all();
    return (res.results || []).map(rowToItem);
  }
}

class SqliteFederationStore {
  constructor(db) {
    this.db = db;
    this.db.exec(FEDERATED_PEERS_TABLE_DDL);
    this.db.exec(FEDERATED_ITEMS_TABLE_DDL);
    this.db.exec(FEDERATED_ITEMS_PUBLISHED_INDEX_DDL);
  }

  async listPeers() {
    return this.db
      .prepare(
        "SELECT p.*, (SELECT COUNT(*) FROM federated_items i WHERE i.peer_id = p.id) AS item_count FROM federated_peers p ORDER BY p.created_at DESC",
      )
      .all()
      .map(rowToPeer);
  }

  async getPeerById(id) {
    const row = this.db
      .prepare(
        "SELECT p.*, (SELECT COUNT(*) FROM federated_items i WHERE i.peer_id = p.id) AS item_count FROM federated_peers p WHERE p.id = ? LIMIT 1",
      )
      .get(id);
    return rowToPeer(row);
  }

  async getPeerByOrigin(origin) {
    return rowToPeer(this.db.prepare("SELECT * FROM federated_peers WHERE origin = ? LIMIT 1").get(origin));
  }

  async createPeer(input) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO federated_peers (id, origin, did, public_key_b64, display_name, status, last_synced_at, last_error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', NULL, NULL, ?, ?)",
      )
      .run(id, input.origin, input.did, input.publicKeyB64, input.displayName || "", now, now);
    return this.getPeerById(id);
  }

  async updatePeer(id, patch) {
    const existing = await this.getPeerById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const nextStatus = patch.status === "paused" || patch.status === "active" ? patch.status : existing.status;
    const nextName = patch.displayName !== undefined ? String(patch.displayName || "").trim() : existing.displayName;
    this.db
      .prepare("UPDATE federated_peers SET status = ?, display_name = ?, updated_at = ? WHERE id = ?")
      .run(nextStatus, nextName, now, id);
    return this.getPeerById(id);
  }

  async deletePeer(id) {
    this.db.prepare("DELETE FROM federated_items WHERE peer_id = ?").run(id);
    const res = this.db.prepare("DELETE FROM federated_peers WHERE id = ?").run(id);
    return Number(res?.changes || 0) > 0;
  }

  async replacePeerItems(peer, items) {
    const now = new Date().toISOString();
    this.db.prepare("DELETE FROM federated_items WHERE peer_id = ?").run(peer.id);
    const ins = this.db.prepare(
      "INSERT INTO federated_items (id, peer_id, peer_origin, peer_did, slug, url, title, description, flairs_json, published_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const item of items) {
      ins.run(
        crypto.randomUUID(),
        peer.id,
        peer.origin,
        peer.did,
        item.slug,
        item.url,
        item.title,
        item.description,
        JSON.stringify(item.flairs || []),
        item.publishedAt,
        now,
      );
    }
    this.db
      .prepare("UPDATE federated_peers SET last_synced_at = ?, last_error = NULL, updated_at = ? WHERE id = ?")
      .run(now, now, peer.id);
    return this.getPeerById(peer.id);
  }

  async markPeerSyncError(peerId, errMsg) {
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE federated_peers SET last_error = ?, updated_at = ? WHERE id = ?")
      .run(String(errMsg || "SYNC_FAILED").slice(0, 240), now, peerId);
    return this.getPeerById(peerId);
  }

  async listActiveFederatedItems(limit = 50) {
    return this.db
      .prepare(
        "SELECT i.*, p.display_name AS peer_name FROM federated_items i JOIN federated_peers p ON p.id = i.peer_id WHERE p.status = 'active' ORDER BY i.published_at DESC LIMIT ?",
      )
      .all(limit)
      .map(rowToItem);
  }
}

export async function createFederationStore(env) {
  if (env && env.DB) {
    return new D1FederationStore(env.DB);
  }
  const dbPath = env && (env.PORTALESS_SQLITE_PATH || env.PORTALESS_DB_PATH);
  if (!dbPath) {
    return null;
  }
  const db = await openSqlite(dbPath);
  return new SqliteFederationStore(db);
}
