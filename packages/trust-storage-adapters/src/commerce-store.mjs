// M-20A — Store compartido de los rieles transaccionales NEUTRALES.
// Store de commerce neutral (M-20A/B) — paquete Node-L0 para que functions/
// (L5), plugin-sandbox (L3) y mcp-server (L4) compartan LA MISMA
// implementacion D1/SQLite/InMemory (patron provenance-store.js; las fronteras
// de capas prohíben que los paquetes importen L5).
//
// El Core NUNCA procesa cobros: estas tablas solo registran ofertas
// declarativas, miembros, entitlements idempotentes otorgados por sistemas
// externos y sesiones de lector. Soporta D1, SQLite e InMemory (mismo patron
// que newsletter-store.js / api-keys.js).
//
// Validacion de URLs externa (checkout_url / terms_url): https:// estrictamente,
// sin javascript:/data:, sin credenciales embebidas y sin IPs privadas/loopback
// — reutiliza assertSafeHttpsUrl de ./url-guard.mjs (la misma frontera anti-SSRF
// del resto del Core, tambien viva en este paquete).

import { createHash, randomBytes } from "node:crypto";
import { openSqlite } from "@portaless/sqlite-driver";
import {
  COMMERCE_ENTITLEMENTS_LOOKUP_INDEX_DDL,
  COMMERCE_ENTITLEMENTS_TABLE_DDL,
  COMMERCE_MEMBERS_TABLE_DDL,
  COMMERCE_MEMBER_SESSIONS_TABLE_DDL,
  COMMERCE_OFFERS_TABLE_DDL,
} from "@portaless/persistence-migrations/ddl";
import { assertSafeHttpsUrl, UnsafeUrlError } from "./url-guard.mjs";

// ---------------------------------------------------------------------------
// Gate de activacion: todo el comercio vive bajo ENABLE_COMMERCE.
// ---------------------------------------------------------------------------

export function isCommerceEnabled(env = {}) {
  const raw = String(env?.ENABLE_COMMERCE ?? "").trim().toLowerCase();
  return raw === "true" || raw === "1";
}

/**
 * true cuando hay un backend persistente REAL configurado (D1 o SQLite).
 * createCommerceStore() cae a InMemory sin DB: los consumidores que exigen
 * persistencia (sandbox commerce:*, tools MCP) deben fail-closed aqui antes
 * de crear el store, para no operar contra una base efimera sin avisar.
 */
export function isCommerceStoreConfigured(env = {}) {
  return Boolean(env?.DB) || Boolean(env?.PORTALESS_SQLITE_PATH);
}

export function commerceDisabledResponse() {
  return new Response(JSON.stringify({ error: "commerce_disabled" }), {
    status: 404,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

// ---------------------------------------------------------------------------
// Validacion de URLs publicas https (checkout_url / terms_url).
// ---------------------------------------------------------------------------

/**
 * Valida una URL https publica. Devuelve la URL normalizada o null si no es
 * valida (nunca lanza; el motivo estable queda en validatePublicHttpsUrlDetail).
 * `allowEmpty` acepta null/"" (campo opcional ausente).
 */
export function validatePublicHttpsUrl(raw, { allowEmpty = false } = {}) {
  if (raw === null || raw === undefined || String(raw).trim() === "") {
    return allowEmpty ? null : null;
  }
  try {
    return assertSafeHttpsUrl(String(raw));
  } catch {
    return null;
  }
}

/** Variente con motivo estable para mensajes de error de formularios/API. */
export function validatePublicHttpsUrlDetail(raw, { allowEmpty = false } = {}) {
  if (raw === null || raw === undefined || String(raw).trim() === "") {
    return allowEmpty ? { ok: true, value: null } : { ok: false, error: "empty_url" };
  }
  try {
    return { ok: true, value: assertSafeHttpsUrl(String(raw)) };
  } catch (err) {
    if (err instanceof UnsafeUrlError) return { ok: false, error: err.message };
    return { ok: false, error: "invalid_url" };
  }
}

// ---------------------------------------------------------------------------
// Validacion de inputs de ofertas / miembros / entitlements.
// ---------------------------------------------------------------------------

export const COMMERCE_OFFER_KINDS = Object.freeze(["subscription", "one_time", "access", "good", "service"]);
export const COMMERCE_BILLING_INTERVALS = Object.freeze(["one_time", "day", "week", "month", "year"]);
export const COMMERCE_TRUST_MODES = Object.freeze(["off", "optional", "required"]);
export const COMMERCE_ENTITLEMENT_STATUSES = Object.freeze([
  "active", "trialing", "past_due", "canceled", "expired", "revoked",
]);
export const COMMERCE_MEMBER_STATUSES = Object.freeze(["active", "suspended", "revoked"]);

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,119}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_METADATA_BYTES = 4096; // 4 KiB
const MAX_IDEMPOTENCY_KEY = 128;

export function isValidCommerceSlug(raw) {
  return typeof raw === "string" && SLUG_RE.test(raw);
}

export function normalizeCommerceEmail(raw) {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) return null;
  return email;
}

export function isValidIdempotencyKey(raw) {
  return typeof raw === "string" && raw.length > 0 && raw.length <= MAX_IDEMPOTENCY_KEY;
}

function cleanString(raw, max) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value === "") return null;
  return value.length <= max ? value : null;
}

/**
 * Valida el payload de una oferta. En creacion (partial=false) exige los
 * campos obligatorios incl. checkout_url; en actualizacion (partial=true)
 * solo valida lo presente. Devuelve { ok:true, value } o { ok:false, error }.
 */
export function validateOfferInput(body, { partial = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "invalid_body" };
  }
  const value = {};

  if (!partial || body.slug !== undefined) {
    const slug = typeof body.slug === "string" ? body.slug.trim() : "";
    if (!isValidCommerceSlug(slug)) return { ok: false, error: "invalid_slug" };
    value.slug = slug;
  }
  if (!partial || body.name !== undefined) {
    const name = cleanString(body.name, 200);
    if (!name) return { ok: false, error: "invalid_name" };
    value.name = name;
  }
  if (!partial || body.summary !== undefined) {
    const summary = cleanString(body.summary, 2000);
    if (!summary) return { ok: false, error: "invalid_summary" };
    value.summary = summary;
  }
  if (!partial || body.kind !== undefined) {
    if (!COMMERCE_OFFER_KINDS.includes(body.kind)) return { ok: false, error: "invalid_kind" };
    value.kind = body.kind;
  }
  if (body.displayPrice !== undefined) {
    value.displayPrice = cleanString(body.displayPrice, 40);
  }
  if (body.currency !== undefined) {
    const currency = cleanString(body.currency, 3);
    if (body.currency !== null && body.currency !== "" && !currency) {
      return { ok: false, error: "invalid_currency" };
    }
    value.currency = currency ? currency.toUpperCase() : null;
  }
  if (body.billingInterval !== undefined) {
    if (body.billingInterval === null || body.billingInterval === "") {
      value.billingInterval = null;
    } else if (!COMMERCE_BILLING_INTERVALS.includes(body.billingInterval)) {
      return { ok: false, error: "invalid_billing_interval" };
    } else {
      value.billingInterval = body.billingInterval;
    }
  }
  if (!partial || body.checkoutUrl !== undefined) {
    const checkout = validatePublicHttpsUrlDetail(body.checkoutUrl);
    if (!checkout.ok) return { ok: false, error: `invalid_checkout_url:${checkout.error}` };
    if (!checkout.value) return { ok: false, error: "invalid_checkout_url:empty_url" };
    value.checkoutUrl = checkout.value;
  }
  if (body.termsUrl !== undefined) {
    const terms = validatePublicHttpsUrlDetail(body.termsUrl, { allowEmpty: true });
    if (!terms.ok) return { ok: false, error: `invalid_terms_url:${terms.error}` };
    value.termsUrl = terms.value;
  }
  if (body.fulfillmentSummary !== undefined) {
    value.fulfillmentSummary = cleanString(body.fulfillmentSummary, 1000);
  }
  if (body.trustMode !== undefined) {
    if (!COMMERCE_TRUST_MODES.includes(body.trustMode)) return { ok: false, error: "invalid_trust_mode" };
    value.trustMode = body.trustMode;
  }
  if (body.metadata !== undefined) {
    if (body.metadata === null) {
      value.metadataJson = null;
    } else if (typeof body.metadata === "object" && !Array.isArray(body.metadata)) {
      const json = JSON.stringify(body.metadata);
      if (json.length > MAX_METADATA_BYTES) return { ok: false, error: "metadata_too_large" };
      value.metadataJson = json;
    } else {
      return { ok: false, error: "invalid_metadata" };
    }
  }
  if (body.active !== undefined) {
    if (typeof body.active !== "boolean") return { ok: false, error: "invalid_active" };
    value.active = body.active ? 1 : 0;
  }
  return { ok: true, value };
}

// ---------------------------------------------------------------------------
// Helpers de tokens (nunca se guarda el token en claro: solo SHA-256 hex).
// ---------------------------------------------------------------------------

export function generateOpaqueToken(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

export function hashCommerceToken(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

export function newCommerceId(prefix) {
  return `${prefix}_${randomBytes(16).toString("hex")}`;
}

// ---------------------------------------------------------------------------
// Mapeadores fila -> objeto publico (snake_case -> camelCase).
// ---------------------------------------------------------------------------

function rowToOffer(row) {
  if (!row) return null;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    summary: row.summary,
    kind: row.kind,
    displayPrice: row.display_price ?? null,
    currency: row.currency ?? null,
    billingInterval: row.billing_interval ?? null,
    checkoutUrl: row.checkout_url ?? null,
    termsUrl: row.terms_url ?? null,
    fulfillmentSummary: row.fulfillment_summary ?? null,
    trustMode: row.trust_mode ?? "optional",
    metadata: row.metadata_json ? safeParseJson(row.metadata_json) : null,
    active: Number(row.active ?? 1) === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToMember(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    emailVerifiedAt: row.email_verified_at ?? null,
    displayName: row.display_name ?? null,
    readerDid: row.reader_did ?? null,
    status: row.status ?? "active",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToEntitlement(row) {
  if (!row) return null;
  return {
    id: row.id,
    memberId: row.member_id,
    offerId: row.offer_id,
    grantSource: row.grant_source,
    externalRef: row.external_ref ?? null,
    idempotencyKey: row.idempotency_key,
    status: row.status,
    currentPeriodEnd: row.current_period_end ?? null,
    trustReceipt: row.trust_receipt_json ? safeParseJson(row.trust_receipt_json) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    // Joins opcionales (listados por email/offerSlug).
    ...(row.member_email ? { memberEmail: row.member_email } : {}),
    ...(row.offer_slug ? { offerSlug: row.offer_slug } : {}),
  };
}

function rowToSession(row) {
  if (!row) return null;
  return {
    id: row.id,
    memberId: row.member_id,
    tokenHash: row.token_hash,
    purpose: row.purpose,
    expiresAt: row.expires_at,
    consumedAt: row.consumed_at ?? null,
    revokedAt: row.revoked_at ?? null,
    createdAt: row.created_at,
  };
}

function safeParseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const OFFER_COLUMNS =
  "id, slug, name, summary, kind, display_price, currency, billing_interval, checkout_url, terms_url, fulfillment_summary, trust_mode, metadata_json, active, created_at, updated_at";
const MEMBER_COLUMNS = "id, email, email_verified_at, display_name, reader_did, status, created_at, updated_at";
const ENTITLEMENT_COLUMNS =
  "id, member_id, offer_id, grant_source, external_ref, idempotency_key, status, current_period_end, trust_receipt_json, created_at, updated_at";
const SESSION_COLUMNS = "id, member_id, token_hash, purpose, expires_at, consumed_at, revoked_at, created_at";

// ---------------------------------------------------------------------------
// Implementacion D1.
// ---------------------------------------------------------------------------

class D1CommerceStore {
  constructor(db) {
    this.db = db;
    this.kind = "d1";
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        for (const ddl of [
          COMMERCE_OFFERS_TABLE_DDL,
          COMMERCE_MEMBERS_TABLE_DDL,
          COMMERCE_ENTITLEMENTS_TABLE_DDL,
          COMMERCE_ENTITLEMENTS_LOOKUP_INDEX_DDL,
          COMMERCE_MEMBER_SESSIONS_TABLE_DDL,
        ]) {
          await this.db.prepare(ddl).bind().run();
        }
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async listOffers({ includeInactive = false } = {}) {
    await this.ensureSchema();
    const where = includeInactive ? "" : " WHERE active = 1";
    const { results } = await this.db.prepare(`SELECT ${OFFER_COLUMNS} FROM commerce_offers${where} ORDER BY created_at DESC LIMIT 200`).bind().all();
    return (results ?? []).map(rowToOffer);
  }

  async getOfferBySlug(slug) {
    await this.ensureSchema();
    const row = await this.db.prepare(`SELECT ${OFFER_COLUMNS} FROM commerce_offers WHERE slug = ? LIMIT 1`).bind(slug).first();
    return rowToOffer(row);
  }

  async getOfferById(id) {
    await this.ensureSchema();
    const row = await this.db.prepare(`SELECT ${OFFER_COLUMNS} FROM commerce_offers WHERE id = ? LIMIT 1`).bind(id).first();
    return rowToOffer(row);
  }

  async createOffer(record) {
    await this.ensureSchema();
    await this.db.prepare(
      "INSERT INTO commerce_offers (id, slug, name, summary, kind, display_price, currency, billing_interval, checkout_url, terms_url, fulfillment_summary, trust_mode, metadata_json, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      record.id, record.slug, record.name, record.summary, record.kind,
      record.displayPrice ?? null, record.currency ?? null, record.billingInterval ?? null,
      record.checkoutUrl ?? null, record.termsUrl ?? null, record.fulfillmentSummary ?? null,
      record.trustMode ?? "optional", record.metadataJson ?? null, record.active ?? 1,
      record.createdAt, record.updatedAt
    ).run();
    return this.getOfferById(record.id);
  }

  async updateOffer(slug, patch) {
    await this.ensureSchema();
    const existing = await this.getOfferBySlug(slug);
    if (!existing) return null;
    const merged = { ...existing, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
    await this.db.prepare(
      "UPDATE commerce_offers SET name = ?, summary = ?, kind = ?, display_price = ?, currency = ?, billing_interval = ?, checkout_url = ?, terms_url = ?, fulfillment_summary = ?, trust_mode = ?, metadata_json = ?, active = ?, updated_at = ? WHERE slug = ?"
    ).bind(
      merged.name, merged.summary, merged.kind, merged.displayPrice, merged.currency,
      merged.billingInterval, merged.checkoutUrl, merged.termsUrl, merged.fulfillmentSummary,
      merged.trustMode, merged.metadataJson ?? (merged.metadata ? JSON.stringify(merged.metadata) : null),
      merged.active ? 1 : 0, merged.updatedAt, slug
    ).run();
    return this.getOfferBySlug(slug);
  }

  async getMemberByEmail(email) {
    await this.ensureSchema();
    const row = await this.db.prepare(`SELECT ${MEMBER_COLUMNS} FROM commerce_members WHERE email = ? LIMIT 1`).bind(email).first();
    return rowToMember(row);
  }

  async getMemberById(id) {
    await this.ensureSchema();
    const row = await this.db.prepare(`SELECT ${MEMBER_COLUMNS} FROM commerce_members WHERE id = ? LIMIT 1`).bind(id).first();
    return rowToMember(row);
  }

  async createMember(record) {
    await this.ensureSchema();
    await this.db.prepare(
      "INSERT INTO commerce_members (id, email, email_verified_at, display_name, reader_did, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      record.id, record.email, record.emailVerifiedAt ?? null, record.displayName ?? null,
      record.readerDid ?? null, record.status ?? "active", record.createdAt, record.updatedAt
    ).run();
    return this.getMemberById(record.id);
  }

  async updateMember(id, patch) {
    await this.ensureSchema();
    const existing = await this.getMemberById(id);
    if (!existing) return null;
    const merged = { ...existing, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
    await this.db.prepare(
      "UPDATE commerce_members SET email_verified_at = ?, display_name = ?, reader_did = ?, status = ?, updated_at = ? WHERE id = ?"
    ).bind(merged.emailVerifiedAt, merged.displayName, merged.readerDid, merged.status, merged.updatedAt, id).run();
    return this.getMemberById(id);
  }

  async getEntitlementByIdempotencyKey(key) {
    await this.ensureSchema();
    const row = await this.db.prepare(`SELECT ${ENTITLEMENT_COLUMNS} FROM commerce_entitlements WHERE idempotency_key = ? LIMIT 1`).bind(key).first();
    return rowToEntitlement(row);
  }

  async getEntitlementById(id) {
    await this.ensureSchema();
    const row = await this.db.prepare(`SELECT ${ENTITLEMENT_COLUMNS} FROM commerce_entitlements WHERE id = ? LIMIT 1`).bind(id).first();
    return rowToEntitlement(row);
  }

  async listEntitlements({ memberId = null, offerId = null, email = null, offerSlug = null, limit = 200 } = {}) {
    await this.ensureSchema();
    // F-01: un filtro offerId explícito pero inválido (cadena vacía) NUNCA se
    // ignora en silencio (eso devolvería todos los entitlements). Fail-closed.
    if (offerId === "") throw new Error("invalid_offer_id_filter");
    const conditions = [];
    const bindings = [];
    if (memberId) { conditions.push("e.member_id = ?"); bindings.push(memberId); }
    if (offerId) { conditions.push("e.offer_id = ?"); bindings.push(offerId); }
    if (email) { conditions.push("m.email = ?"); bindings.push(email); }
    if (offerSlug) { conditions.push("o.slug = ?"); bindings.push(offerSlug); }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    const cap = Math.min(Math.max(1, Number(limit) || 200), 200);
    const { results } = await this.db.prepare(
      `SELECT e.${ENTITLEMENT_COLUMNS.split(", ").join(", e.")}, m.email AS member_email, o.slug AS offer_slug ` +
      `FROM commerce_entitlements e ` +
      `JOIN commerce_members m ON m.id = e.member_id ` +
      `JOIN commerce_offers o ON o.id = e.offer_id${where} ` +
      `ORDER BY e.created_at DESC LIMIT ${cap}`
    ).bind(...bindings).all();
    return (results ?? []).map(rowToEntitlement);
  }

  /**
   * Conteos agregados de entitlements VIGENTES por offer_id (solo lectura
   * agregada: nunca expone miembros, emails ni refs externas). La regla de
   * "vigente" es isEntitlementCurrent (una sola implementacion).
   */
  async countCurrentEntitlementsByOffer() {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare("SELECT offer_id, status, current_period_end FROM commerce_entitlements")
      .bind()
      .all();
    const counts = {};
    for (const row of results ?? []) {
      if (!isEntitlementCurrent({ status: row.status, currentPeriodEnd: row.current_period_end })) continue;
      counts[row.offer_id] = (counts[row.offer_id] ?? 0) + 1;
    }
    return counts;
  }

  /**
   * Contenido protegido (access members/paid) publicado y vivo, para los
   * "unlocks" del catalogo agent-first y de commerce:read. Solo metadatos
   * publicos (slug/titulo/teaser): NUNCA el cuerpo. Defensivo: si la tabla
   * publications no existe o le faltan las columnas (schema viejo), [].
   */
  async listProtectedPublications(nowIso = new Date().toISOString()) {
    await this.ensureSchema();
    try {
      const { results } = await this.db
        .prepare(
          "SELECT slug, title, teaser, access, offer_slug FROM publications " +
            "WHERE status = 'published' AND (access = 'members' OR access = 'paid') " +
            "AND (publish_at IS NULL OR publish_at = '' OR publish_at <= ?) " +
            "ORDER BY pub_date DESC LIMIT 200"
        )
        .bind(nowIso)
        .all();
      return (results ?? []).map((row) => ({
        slug: row.slug,
        title: row.title,
        teaser: row.teaser ?? null,
        access: row.access,
        offerSlug: row.offer_slug ?? null,
      }));
    } catch {
      return [];
    }
  }

  async createEntitlement(record) {
    await this.ensureSchema();
    try {
      await this.db.prepare(
        "INSERT INTO commerce_entitlements (id, member_id, offer_id, grant_source, external_ref, idempotency_key, status, current_period_end, trust_receipt_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(
        record.id, record.memberId, record.offerId, record.grantSource, record.externalRef ?? null,
        record.idempotencyKey, record.status, record.currentPeriodEnd ?? null,
        record.trustReceiptJson ?? null, record.createdAt, record.updatedAt
      ).run();
    } catch (err) {
      // F-17: normalizar la violación UNIQUE de idempotency_key (anti-replay
      // atómico) a un error estable que el endpoint reconoce. Cualquier otro
      // error (p. ej. UNIQUE del id primario) se propaga sin tocar.
      const msg = String(err?.message ?? err);
      if (msg.includes("UNIQUE constraint failed") && msg.includes("idempotency_key")) {
        throw new Error("duplicate_idempotency_key");
      }
      throw err;
    }
    return this.getEntitlementById(record.id);
  }

  async updateEntitlement(id, patch) {
    await this.ensureSchema();
    const existing = await this.getEntitlementById(id);
    if (!existing) return null;
    const merged = { ...existing, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
    await this.db.prepare(
      "UPDATE commerce_entitlements SET status = ?, current_period_end = ?, trust_receipt_json = ?, updated_at = ? WHERE id = ?"
    ).bind(
      merged.status, merged.currentPeriodEnd,
      merged.trustReceiptJson ?? (merged.trustReceipt ? JSON.stringify(merged.trustReceipt) : null),
      merged.updatedAt, id
    ).run();
    return this.getEntitlementById(id);
  }

  async createSession(record) {
    await this.ensureSchema();
    await this.db.prepare(
      "INSERT INTO commerce_member_sessions (id, member_id, token_hash, purpose, expires_at, consumed_at, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      record.id, record.memberId, record.tokenHash, record.purpose, record.expiresAt,
      record.consumedAt ?? null, record.revokedAt ?? null, record.createdAt
    ).run();
    return this.getSessionById(record.id);
  }

  async getSessionById(id) {
    await this.ensureSchema();
    const row = await this.db.prepare(`SELECT ${SESSION_COLUMNS} FROM commerce_member_sessions WHERE id = ? LIMIT 1`).bind(id).first();
    return rowToSession(row);
  }

  async getSessionByTokenHash(tokenHash) {
    await this.ensureSchema();
    const row = await this.db.prepare(`SELECT ${SESSION_COLUMNS} FROM commerce_member_sessions WHERE token_hash = ? LIMIT 1`).bind(tokenHash).first();
    return rowToSession(row);
  }

  async consumeSession(id, consumedAt) {
    await this.ensureSchema();
    const result = await this.db.prepare(
      "UPDATE commerce_member_sessions SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL AND revoked_at IS NULL"
    ).bind(consumedAt, id).run();
    return Number(result?.meta?.changes ?? 0) > 0;
  }

  async revokeSession(id, revokedAt) {
    await this.ensureSchema();
    const result = await this.db.prepare(
      "UPDATE commerce_member_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL"
    ).bind(revokedAt, id).run();
    return Number(result?.meta?.changes ?? 0) > 0;
  }

  async close() {}
}

// ---------------------------------------------------------------------------
// Implementacion SQLite (better-sqlite3 via @portaless/sqlite-driver).
// ---------------------------------------------------------------------------

class SqliteCommerceStore {
  constructor(db) {
    this.db = db;
    this.kind = "sqlite";
    for (const ddl of [
      COMMERCE_OFFERS_TABLE_DDL,
      COMMERCE_MEMBERS_TABLE_DDL,
      COMMERCE_ENTITLEMENTS_TABLE_DDL,
      COMMERCE_ENTITLEMENTS_LOOKUP_INDEX_DDL,
      COMMERCE_MEMBER_SESSIONS_TABLE_DDL,
    ]) {
      this.db.exec(ddl);
    }
  }

  async listOffers({ includeInactive = false } = {}) {
    const where = includeInactive ? "" : " WHERE active = 1";
    return this.db.prepare(`SELECT ${OFFER_COLUMNS} FROM commerce_offers${where} ORDER BY created_at DESC LIMIT 200`).all().map(rowToOffer);
  }

  async getOfferBySlug(slug) {
    return rowToOffer(this.db.prepare(`SELECT ${OFFER_COLUMNS} FROM commerce_offers WHERE slug = ? LIMIT 1`).get(slug));
  }

  async getOfferById(id) {
    return rowToOffer(this.db.prepare(`SELECT ${OFFER_COLUMNS} FROM commerce_offers WHERE id = ? LIMIT 1`).get(id));
  }

  async createOffer(record) {
    this.db.prepare(
      "INSERT INTO commerce_offers (id, slug, name, summary, kind, display_price, currency, billing_interval, checkout_url, terms_url, fulfillment_summary, trust_mode, metadata_json, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(
      record.id, record.slug, record.name, record.summary, record.kind,
      record.displayPrice ?? null, record.currency ?? null, record.billingInterval ?? null,
      record.checkoutUrl ?? null, record.termsUrl ?? null, record.fulfillmentSummary ?? null,
      record.trustMode ?? "optional", record.metadataJson ?? null, record.active ?? 1,
      record.createdAt, record.updatedAt
    );
    return this.getOfferById(record.id);
  }

  async updateOffer(slug, patch) {
    const existing = await this.getOfferBySlug(slug);
    if (!existing) return null;
    const merged = { ...existing, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
    this.db.prepare(
      "UPDATE commerce_offers SET name = ?, summary = ?, kind = ?, display_price = ?, currency = ?, billing_interval = ?, checkout_url = ?, terms_url = ?, fulfillment_summary = ?, trust_mode = ?, metadata_json = ?, active = ?, updated_at = ? WHERE slug = ?"
    ).run(
      merged.name, merged.summary, merged.kind, merged.displayPrice, merged.currency,
      merged.billingInterval, merged.checkoutUrl, merged.termsUrl, merged.fulfillmentSummary,
      merged.trustMode, merged.metadataJson ?? (merged.metadata ? JSON.stringify(merged.metadata) : null),
      merged.active ? 1 : 0, merged.updatedAt, slug
    );
    return this.getOfferBySlug(slug);
  }

  async getMemberByEmail(email) {
    return rowToMember(this.db.prepare(`SELECT ${MEMBER_COLUMNS} FROM commerce_members WHERE email = ? LIMIT 1`).get(email));
  }

  async getMemberById(id) {
    return rowToMember(this.db.prepare(`SELECT ${MEMBER_COLUMNS} FROM commerce_members WHERE id = ? LIMIT 1`).get(id));
  }

  async createMember(record) {
    this.db.prepare(
      "INSERT INTO commerce_members (id, email, email_verified_at, display_name, reader_did, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(
      record.id, record.email, record.emailVerifiedAt ?? null, record.displayName ?? null,
      record.readerDid ?? null, record.status ?? "active", record.createdAt, record.updatedAt
    );
    return this.getMemberById(record.id);
  }

  async updateMember(id, patch) {
    const existing = await this.getMemberById(id);
    if (!existing) return null;
    const merged = { ...existing, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
    this.db.prepare(
      "UPDATE commerce_members SET email_verified_at = ?, display_name = ?, reader_did = ?, status = ?, updated_at = ? WHERE id = ?"
    ).run(merged.emailVerifiedAt, merged.displayName, merged.readerDid, merged.status, merged.updatedAt, id);
    return this.getMemberById(id);
  }

  async getEntitlementByIdempotencyKey(key) {
    return rowToEntitlement(this.db.prepare(`SELECT ${ENTITLEMENT_COLUMNS} FROM commerce_entitlements WHERE idempotency_key = ? LIMIT 1`).get(key));
  }

  async getEntitlementById(id) {
    return rowToEntitlement(this.db.prepare(`SELECT ${ENTITLEMENT_COLUMNS} FROM commerce_entitlements WHERE id = ? LIMIT 1`).get(id));
  }

  async listEntitlements({ memberId = null, offerId = null, email = null, offerSlug = null, limit = 200 } = {}) {
    // F-01: ver guarda invalid_offer_id_filter de D1CommerceStore.
    if (offerId === "") throw new Error("invalid_offer_id_filter");
    const conditions = [];
    const bindings = [];
    if (memberId) { conditions.push("e.member_id = ?"); bindings.push(memberId); }
    if (offerId) { conditions.push("e.offer_id = ?"); bindings.push(offerId); }
    if (email) { conditions.push("m.email = ?"); bindings.push(email); }
    if (offerSlug) { conditions.push("o.slug = ?"); bindings.push(offerSlug); }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    const cap = Math.min(Math.max(1, Number(limit) || 200), 200);
    return this.db.prepare(
      `SELECT e.${ENTITLEMENT_COLUMNS.split(", ").join(", e.")}, m.email AS member_email, o.slug AS offer_slug ` +
      `FROM commerce_entitlements e ` +
      `JOIN commerce_members m ON m.id = e.member_id ` +
      `JOIN commerce_offers o ON o.id = e.offer_id${where} ` +
      `ORDER BY e.created_at DESC LIMIT ${cap}`
    ).all(...bindings).map(rowToEntitlement);
  }

  /** Ver countCurrentEntitlementsByOffer de D1CommerceStore. */
  async countCurrentEntitlementsByOffer() {
    const rows = this.db
      .prepare("SELECT offer_id, status, current_period_end FROM commerce_entitlements")
      .all();
    const counts = {};
    for (const row of rows ?? []) {
      if (!isEntitlementCurrent({ status: row.status, currentPeriodEnd: row.current_period_end })) continue;
      counts[row.offer_id] = (counts[row.offer_id] ?? 0) + 1;
    }
    return counts;
  }

  /** Ver listProtectedPublications de D1CommerceStore. */
  async listProtectedPublications(nowIso = new Date().toISOString()) {
    try {
      const rows = this.db
        .prepare(
          "SELECT slug, title, teaser, access, offer_slug FROM publications " +
            "WHERE status = 'published' AND (access = 'members' OR access = 'paid') " +
            "AND (publish_at IS NULL OR publish_at = '' OR publish_at <= ?) " +
            "ORDER BY pub_date DESC LIMIT 200"
        )
        .all(nowIso);
      return (rows ?? []).map((row) => ({
        slug: row.slug,
        title: row.title,
        teaser: row.teaser ?? null,
        access: row.access,
        offerSlug: row.offer_slug ?? null,
      }));
    } catch {
      return [];
    }
  }

  async createEntitlement(record) {
    try {
      this.db.prepare(
        "INSERT INTO commerce_entitlements (id, member_id, offer_id, grant_source, external_ref, idempotency_key, status, current_period_end, trust_receipt_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).run(
        record.id, record.memberId, record.offerId, record.grantSource, record.externalRef ?? null,
        record.idempotencyKey, record.status, record.currentPeriodEnd ?? null,
        record.trustReceiptJson ?? null, record.createdAt, record.updatedAt
      );
    } catch (err) {
      // F-17: better-sqlite3 lanza SqliteError con code SQLITE_CONSTRAINT_UNIQUE
      // y message "UNIQUE constraint failed: commerce_entitlements.idempotency_key".
      const msg = String(err?.message ?? err);
      const code = String(err?.code ?? "");
      if ((code.includes("SQLITE_CONSTRAINT") || msg.includes("UNIQUE constraint failed")) && msg.includes("idempotency_key")) {
        throw new Error("duplicate_idempotency_key");
      }
      throw err;
    }
    return this.getEntitlementById(record.id);
  }

  async updateEntitlement(id, patch) {
    const existing = await this.getEntitlementById(id);
    if (!existing) return null;
    const merged = { ...existing, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
    this.db.prepare(
      "UPDATE commerce_entitlements SET status = ?, current_period_end = ?, trust_receipt_json = ?, updated_at = ? WHERE id = ?"
    ).run(
      merged.status, merged.currentPeriodEnd,
      merged.trustReceiptJson ?? (merged.trustReceipt ? JSON.stringify(merged.trustReceipt) : null),
      merged.updatedAt, id
    );
    return this.getEntitlementById(id);
  }

  async createSession(record) {
    this.db.prepare(
      "INSERT INTO commerce_member_sessions (id, member_id, token_hash, purpose, expires_at, consumed_at, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(
      record.id, record.memberId, record.tokenHash, record.purpose, record.expiresAt,
      record.consumedAt ?? null, record.revokedAt ?? null, record.createdAt
    );
    return this.getSessionById(record.id);
  }

  async getSessionById(id) {
    return rowToSession(this.db.prepare(`SELECT ${SESSION_COLUMNS} FROM commerce_member_sessions WHERE id = ? LIMIT 1`).get(id));
  }

  async getSessionByTokenHash(tokenHash) {
    return rowToSession(this.db.prepare(`SELECT ${SESSION_COLUMNS} FROM commerce_member_sessions WHERE token_hash = ? LIMIT 1`).get(tokenHash));
  }

  async consumeSession(id, consumedAt) {
    const info = this.db.prepare(
      "UPDATE commerce_member_sessions SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL AND revoked_at IS NULL"
    ).run(consumedAt, id);
    return Number(info?.changes ?? 0) > 0;
  }

  async revokeSession(id, revokedAt) {
    const info = this.db.prepare(
      "UPDATE commerce_member_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL"
    ).run(revokedAt, id);
    return Number(info?.changes ?? 0) > 0;
  }

  async close() {
    this.db.close();
  }
}

// ---------------------------------------------------------------------------
// Implementacion InMemory (tests y entornos sin DB; no persiste).
// ---------------------------------------------------------------------------

class InMemoryCommerceStore {
  constructor() {
    this.kind = "memory";
    this.offers = new Map();
    this.members = new Map();
    this.entitlements = new Map();
    this.sessions = new Map();
  }

  async listOffers({ includeInactive = false } = {}) {
    return [...this.offers.values()]
      .filter((o) => includeInactive || o.active)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 200)
      .map((o) => ({ ...o }));
  }

  async getOfferBySlug(slug) {
    const found = [...this.offers.values()].find((o) => o.slug === slug);
    return found ? { ...found } : null;
  }

  async getOfferById(id) {
    const found = this.offers.get(id);
    return found ? { ...found } : null;
  }

  async createOffer(record) {
    if ([...this.offers.values()].some((o) => o.slug === record.slug)) {
      throw new Error("duplicate_offer_slug");
    }
    const stored = { ...record, active: record.active ?? 1, trustMode: record.trustMode ?? "optional" };
    this.offers.set(record.id, stored);
    return { ...stored, active: Number(stored.active) === 1 };
  }

  async updateOffer(slug, patch) {
    const existing = await this.getOfferBySlug(slug);
    if (!existing) return null;
    const merged = { ...existing, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
    this.offers.set(existing.id, merged);
    return { ...merged };
  }

  async getMemberByEmail(email) {
    const found = [...this.members.values()].find((m) => m.email === email);
    return found ? { ...found } : null;
  }

  async getMemberById(id) {
    const found = this.members.get(id);
    return found ? { ...found } : null;
  }

  async createMember(record) {
    if ([...this.members.values()].some((m) => m.email === record.email)) {
      throw new Error("duplicate_member_email");
    }
    const stored = { ...record, status: record.status ?? "active" };
    this.members.set(record.id, stored);
    return { ...stored };
  }

  async updateMember(id, patch) {
    const existing = await this.getMemberById(id);
    if (!existing) return null;
    const merged = { ...existing, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
    this.members.set(id, merged);
    return { ...merged };
  }

  async getEntitlementByIdempotencyKey(key) {
    const found = [...this.entitlements.values()].find((e) => e.idempotencyKey === key);
    return found ? { ...found } : null;
  }

  async getEntitlementById(id) {
    const found = this.entitlements.get(id);
    return found ? { ...found } : null;
  }

  async listEntitlements({ memberId = null, offerId = null, email = null, offerSlug = null, limit = 200 } = {}) {
    // F-01: ver guarda invalid_offer_id_filter de D1CommerceStore.
    if (offerId === "") throw new Error("invalid_offer_id_filter");
    const cap = Math.min(Math.max(1, Number(limit) || 200), 200);
    const out = [];
    for (const e of this.entitlements.values()) {
      if (memberId && e.memberId !== memberId) continue;
      if (offerId && e.offerId !== offerId) continue;
      const member = this.members.get(e.memberId);
      const offer = this.offers.get(e.offerId);
      if (email && member?.email !== email) continue;
      if (offerSlug && offer?.slug !== offerSlug) continue;
      out.push({
        ...e,
        ...(member ? { memberEmail: member.email } : {}),
        ...(offer ? { offerSlug: offer.slug } : {}),
      });
      if (out.length >= cap) break;
    }
    return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  /** Ver countCurrentEntitlementsByOffer de D1CommerceStore. */
  async countCurrentEntitlementsByOffer() {
    const counts = {};
    for (const e of this.entitlements.values()) {
      if (!isEntitlementCurrent(e)) continue;
      counts[e.offerId] = (counts[e.offerId] ?? 0) + 1;
    }
    return counts;
  }

  /** El store en memoria no tiene tabla publications: sin unlocks. */
  async listProtectedPublications() {
    return [];
  }

  async createEntitlement(record) {
    if ([...this.entitlements.values()].some((e) => e.idempotencyKey === record.idempotencyKey)) {
      throw new Error("duplicate_idempotency_key");
    }
    this.entitlements.set(record.id, { ...record });
    return { ...record };
  }

  async updateEntitlement(id, patch) {
    const existing = await this.getEntitlementById(id);
    if (!existing) return null;
    const merged = { ...existing, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
    this.entitlements.set(id, merged);
    return { ...merged };
  }

  async createSession(record) {
    if ([...this.sessions.values()].some((s) => s.tokenHash === record.tokenHash)) {
      throw new Error("duplicate_token_hash");
    }
    this.sessions.set(record.id, { ...record });
    return { ...record };
  }

  async getSessionById(id) {
    const found = this.sessions.get(id);
    return found ? { ...found } : null;
  }

  async getSessionByTokenHash(tokenHash) {
    const found = [...this.sessions.values()].find((s) => s.tokenHash === tokenHash);
    return found ? { ...found } : null;
  }

  async consumeSession(id, consumedAt) {
    const session = this.sessions.get(id);
    if (!session || session.consumedAt || session.revokedAt) return false;
    this.sessions.set(id, { ...session, consumedAt });
    return true;
  }

  async revokeSession(id, revokedAt) {
    const session = this.sessions.get(id);
    if (!session || session.revokedAt) return false;
    this.sessions.set(id, { ...session, revokedAt });
    return true;
  }

  async close() {}
}

// ---------------------------------------------------------------------------
// Factory.
// ---------------------------------------------------------------------------

export async function createCommerceStore(env = {}) {
  if (env?.DB) return new D1CommerceStore(env.DB);
  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return new SqliteCommerceStore(db);
  }
  return new InMemoryCommerceStore();
}

/** true cuando un entitlement esta vigente ahora (active/trialing y no vencido). */
export function isEntitlementCurrent(entitlement, nowIso = new Date().toISOString()) {
  if (!entitlement) return false;
  if (entitlement.status !== "active" && entitlement.status !== "trialing") return false;
  if (!entitlement.currentPeriodEnd) return true; // perpetuo / compra unica
  const end = Date.parse(entitlement.currentPeriodEnd);
  if (!Number.isFinite(end)) return false; // fecha invalida -> fail-closed
  return end > Date.parse(nowIso);
}
