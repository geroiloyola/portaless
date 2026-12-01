// Trust ledger publico verificable (v22, Fase 5) + gating pay-per-crawl/MCP.
// Vive en Node-L0 para que tanto functions/ (L5, endpoint HTTP
// /api/trust/ledger.json) como mcp-server (L4, tool get_verified_trust_ledger)
// compartan LA MISMA implementacion y LA MISMA politica de acceso.
//
// Fail-closed: solo publicaciones publicadas/visibles AHORA (nunca drafts,
// privados o programados) y NUNCA author_id (se seleccionan columnas
// explicitas). Sin DB -> ledger vacio (degradacion silenciosa), no error.
//
// Paywall (site_settings "trust_ledger_paywall", default DESACTIVADO):
//   - desactivado -> 200 con el ledger.
//   - activado -> se exige prueba de pago (cabecera X-Payment "<scheme> <receipt>")
//     o token MCP autorizado (bearer cuyo sha256 esta en mcp_agent_tokens);
//     si falta o es invalida -> 402 Payment Required con cabeceras claras.

import { openSqlite } from "@portaless/sqlite-driver";
import {
  computeCertification,
  certificationSummary,
  targetSubVariants,
  CERTIFICATION_CATEGORY,
} from "./certification-core.mjs";
import { parseTrustSettings, TRUST_SETTING_KEYS } from "./trust-policy-core.mjs";
import { round4 } from "./ranking-math.mjs";

export const LEDGER_PAYMENT_HEADER = "x-payment";
export const LEDGER_PAYMENT_REQUIRED_HEADER = "x-payment-required";
export const MAX_LEDGER_LIMIT = 200;
const DEFAULT_LEDGER_LIMIT = 50;
const MAX_CATALOG_CERT_PUBS = 100;

// ---------------------------------------------------------------------------
// Acceso (puro, testeable)
// ---------------------------------------------------------------------------

export function parseBearerToken(authorization) {
  if (typeof authorization !== "string") return null;
  const m = authorization.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

/** X-Payment: "<scheme> <receipt-base64url>" */
export function parsePaymentHeader(header) {
  if (typeof header !== "string" || !header.trim()) return null;
  const parts = header.trim().split(/\s+/);
  if (parts.length !== 2) return null;
  return { scheme: parts[0], receipt: parts[1] };
}

const RECEIPT_RE = /^[A-Za-z0-9_-]{16,}$/;
const HASH_RE = /^[0-9a-f]{64}$/;

/** Fixed 32-byte comparison; no early exit based on digest contents. All
 * stored candidates are visited. JS engines do not promise cycle-level timing,
 * so this is constant-work Web-API-compatible code, not a timing proof.
 */
export function matchesMcpTokenHash(hash, candidates) {
  if (typeof hash !== "string" || !HASH_RE.test(hash) || !candidates) return false;
  let found = 0;
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || !HASH_RE.test(candidate)) continue;
    let difference = 0;
    for (let i = 0; i < 64; i++) difference |= hash.charCodeAt(i) ^ candidate.charCodeAt(i);
    found |= Number(difference === 0);
  }
  return found !== 0;
}

/**
 * Evalua el acceso al ledger. bearerTokenHash es el sha256 hex del bearer
 * (calculado por el caller); mcpTokenHashes es un Set de hashes validos
 * (mcp_agent_tokens no revocados).
 */
export function evaluateLedgerAccess({ paywall, bearerTokenHash = null, paymentHeader = null, mcpTokenHashes = null }) {
  if (!paywall || paywall.enabled !== true) return { allow: true, via: "open" };
  if (matchesMcpTokenHash(bearerTokenHash, mcpTokenHashes)) {
    return { allow: true, via: "mcp-token" };
  }
  // Parsing or a caller-supplied boolean is never settlement verification.
  return { allow: false, reason: "payment_required", scheme: paywall.scheme, priceSats: paywall.priceSats };
}

/** Construye el payload JSON del ledger (scope catalog|reputation|all). */
export function buildLedgerPayload({ scope = "all", limit = DEFAULT_LEDGER_LIMIT, offset = 0, catalog = [], reputation = [], generatedAt }) {
  const lim = Math.min(Math.max(Math.trunc(Number(limit) || DEFAULT_LEDGER_LIMIT), 1), MAX_LEDGER_LIMIT);
  const off = Math.max(Math.trunc(Number(offset) || 0), 0);
  const wantCatalog = scope === "all" || scope === "catalog";
  const wantReputation = scope === "all" || scope === "reputation";
  const payload = {
    schema: "portaless-trust-ledger/v1",
    scope,
    generatedAt: generatedAt ?? new Date().toISOString(),
    pagination: { limit: lim, offset: off },
  };
  if (wantCatalog) {
    const slice = catalog.slice(off, off + lim);
    payload.catalog = { total: catalog.length, items: slice };
  }
  if (wantReputation) {
    const slice = reputation.slice(off, off + lim);
    payload.reputation = { total: reputation.length, items: slice };
  }
  return payload;
}

// ---------------------------------------------------------------------------
// Store dual D1/SQLite
// ---------------------------------------------------------------------------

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

class BaseTrustLedgerStore {
  async settingsRows() {
    return this.all("SELECT key, value FROM site_settings", []);
  }

  async publicationsLive(nowIso) {
    // Solo columnas publicas: jamas author_id.
    return this.all(
      "SELECT slug, title, description, lang, pub_date, publish_at, status, provenance, provenance_head, last_actor_did, last_actor_type FROM publications ORDER BY pub_date DESC LIMIT 500",
      []
    );
  }

  async attestations() {
    return this.all(
      "SELECT iss, jti, sub, category, val, iat FROM community_attestations WHERE category = ? ORDER BY iat DESC, jti DESC, iss ASC LIMIT 2000",
      [CERTIFICATION_CATEGORY]
    );
  }

  async reputations() {
    return this.all("SELECT did, actor_type, reputation_weight, witness_count, verified_group, computed_at FROM voter_reputation LIMIT 5000", []);
  }

  async actorsPublic() {
    return this.all("SELECT did, type, display_name, verification FROM actors LIMIT 2000", []);
  }

  async witnessObservations() {
    return this.all("SELECT subject_did, witness_did FROM witness_observations LIMIT 2000", []);
  }

  async mcpTokenHashes() {
    const rows = await this.all("SELECT token_hash FROM mcp_agent_tokens WHERE revoked = 0 OR revoked IS NULL", []);
    return new Set(rows.map((r) => r?.token_hash).filter(Boolean));
  }

  isLive(pub, nowMs) {
    if (!pub) return false;
    if (pub.status !== "published") return false;
    if (pub.publish_at) {
      const t = Date.parse(pub.publish_at);
      if (Number.isFinite(t) && t > nowMs) return false;
    }
    return true;
  }

  /** Catalogo publico con provenance + certification por publicacion live. */
  async catalog(nowMs = Date.now()) {
    const [pubs, attestations, reps, actors, witnesses] = await Promise.all([
      this.publicationsLive(),
      this.attestations(),
      this.reputations(),
      this.actorsPublic(),
      this.witnessObservations(),
    ]);
    const weights = {};
    for (const r of reps) if (r?.did) weights[r.did] = Number(r.reputation_weight ?? 0.1);
    const actorMap = {};
    for (const a of actors) if (a?.did) actorMap[a.did] = { type: a.type, displayName: a.display_name, verification: a.verification };
    const witnessBySubject = new Map();
    for (const w of witnesses) {
      if (!w?.subject_did) continue;
      if (!witnessBySubject.has(w.subject_did)) witnessBySubject.set(w.subject_did, new Set());
      if (w.witness_did) witnessBySubject.get(w.subject_did).add(w.witness_did);
    }

    const out = [];
    for (const pub of pubs) {
      if (!this.isLive(pub, nowMs)) continue; // fail-closed: drafts/privados/futuro jamas
      const key = pub.slug;
      const variants = targetSubVariants("publication", key);
      const subAttestations = attestations.filter((a) => a && variants.includes(String(a.sub ?? "")));
      let witnessCount = 0;
      for (const v of variants) witnessCount += witnessBySubject.get(v)?.size ?? 0;
      let certification = null;
      if (out.length < MAX_CATALOG_CERT_PUBS) {
        const cert = computeCertification({ attestations: subAttestations, weights, actors: actorMap, witnessCount });
        certification = certificationSummary(cert);
      }
      out.push({
        slug: key,
        title: pub.title,
        description: pub.description ?? "",
        lang: pub.lang ?? "es",
        pubDate: pub.pub_date,
        href: `/blog/${key}/`,
        provenanceStatus: pub.provenance ?? "manual",
        ...(pub.provenance_head ? { provenanceHead: pub.provenance_head } : {}),
        ...(pub.last_actor_did ? { lastActorDid: pub.last_actor_did } : {}),
        ...(pub.last_actor_type ? { lastActorType: pub.last_actor_type } : {}),
        ...(certification ? { certification } : {}),
      });
    }
    return out;
  }

  /** Tabla publica de reputacion: actors + voter_reputation (pesos F4). */
  async reputation() {
    const [actors, reps] = await Promise.all([this.actorsPublic(), this.reputations()]);
    const repByDid = new Map(reps.map((r) => [r.did, r]));
    return actors.map((a) => {
      const rep = repByDid.get(a.did);
      return {
        did: a.did,
        type: a.type,
        displayName: a.display_name,
        verification: a.verification ?? null,
        ...(rep
          ? {
              reputationWeight: Number(rep.reputation_weight ?? 0.1),
              witnessCount: Number(rep.witness_count ?? 0),
              verifiedGroup: Number(rep.verified_group ?? 0) === 1,
              computedAt: rep.computed_at,
            }
          : {}),
      };
    });
  }

  async trustSettings() {
    return parseTrustSettings(await this.settingsRows());
  }
}

class D1TrustLedgerStore extends BaseTrustLedgerStore {
  constructor(db) {
    super();
    this.db = db;
  }
  async all(sql, params) {
    return d1All(this.db, sql, params);
  }
}

class SqliteTrustLedgerStore extends BaseTrustLedgerStore {
  constructor(db) {
    super();
    this.db = db;
  }
  async all(sql, params) {
    return sqliteAll(this.db, sql, params);
  }
}

export async function createTrustLedgerStore(env = {}) {
  if (env?.DB) return new D1TrustLedgerStore(env.DB);
  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return new SqliteTrustLedgerStore(db);
  }
  return null;
}

/**
 * Lee el ledger completo y evalua el acceso. Devuelve { access, payload }.
 * Sin DB -> access allow (open) con ledger vacio (sitio estatico puro).
 */
export async function readTrustLedger(env, { scope = "all", limit, offset, bearerTokenHash = null, paymentHeader = null, nowMs = Date.now(), paymentContext = null } = {}) {
  const store = await createTrustLedgerStore(env);
  if (!store) {
    return {
      access: { allow: true, via: "open" },
      payload: buildLedgerPayload({ scope, limit, offset, catalog: [], reputation: [], generatedAt: new Date(nowMs).toISOString() }),
      store: null,
    };
  }
  try {
    const [settings, mcpTokenHashes] = await Promise.all([store.trustSettings(), store.mcpTokenHashes().catch(() => new Set())]);
    let access = evaluateLedgerAccess({
      paywall: settings.paywall,
      bearerTokenHash,
      paymentHeader,
      mcpTokenHashes,
    });
    if (!access.allow && typeof env?.TRUST_LEDGER_PAYMENT_VERIFIER?.verify === "function") {
      const payment = parsePaymentHeader(paymentHeader);
      if (payment && payment.scheme === settings.paywall.scheme && RECEIPT_RE.test(payment.receipt)) {
        try {
          // Trusted host binding, not site_settings or untrusted request data.
          // The adapter must verify settlement, audience, price and one-use
          // admission atomically. Exceptions/unavailability stay denied.
          const verified = await env.TRUST_LEDGER_PAYMENT_VERIFIER.verify({
            ...payment, priceSats: settings.paywall.priceSats, scope, paymentContext, nowMs,
          });
          if (verified === true) access = { allow: true, via: "payment" };
        } catch { /* fail closed, never log receipt or verifier errors */ }
      }
    }
    if (!access.allow) return { access, payload: null, store };
    const [catalog, reputation] = await Promise.all([store.catalog(nowMs), store.reputation()]);
    return {
      access,
      payload: buildLedgerPayload({ scope, limit, offset, catalog, reputation, generatedAt: new Date(nowMs).toISOString() }),
      store,
    };
  } catch (err) {
    return { access: { allow: false, reason: "ledger_unavailable" }, payload: null, store, error: err };
  }
}

export { TRUST_SETTING_KEYS, round4 };
