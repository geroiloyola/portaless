// Webhooks salientes firmados (v0.11.0, Fase 1B).
//
// Contrato:
//   - Eventos soportados: publish, update, vote, webmention. Cualquier otro se
//     rechaza fail-closed (nunca se despacha).
//   - Firma verificable por el receptor:
//       X-Portaless-Timestamp: <epoch en segundos, UTC>
//       X-Portaless-Event: <evento>
//       X-Portaless-Delivery: <uuid de la entrega>
//       X-Portaless-Signature-256: sha256=<hex HMAC-SHA256(`${ts}.${rawBody}`)>
//     El receptor recalcula el HMAC con su copia del secreto y compara en
//     tiempo constante (verifyWebhookSignature).
//   - Anti-SSRF en el registro Y antes de cada despacho: solo https://, sin
//     credenciales en la URL, y ningun host que resuelva a loopback, redes
//     privadas, link-local, CGNAT, multicast, reservadas ni metadata cloud.
//   - Resiliencia: timeout acotado por intento y como maximo 2 reintentos ante
//     5xx, timeout o error de red. El despacho nunca bloquea la respuesta del
//     endpoint que lo origino (waitUntil cuando el runtime lo ofrece) y deja
//     constancia en `webhook_deliveries`.
//   - Secretos: el secreto de firma se guarda sellado con AES-256-GCM
//     (secret_enc + secret_iv) usando una llave derivada de
//     PORTALESS_WEBHOOK_SECRET_KEY. Sin esa variable el alta falla cerrada.

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { openSqlite } from "@portaless/sqlite-driver";
import {
  WEBHOOKS_ENABLED_INDEX_DDL,
  WEBHOOKS_TABLE_DDL,
  WEBHOOK_DELIVERIES_TABLE_DDL,
  WEBHOOK_DELIVERIES_WEBHOOK_INDEX_DDL,
} from "@portaless/persistence-migrations/ddl";

export const WEBHOOK_EVENTS = Object.freeze(["publish", "update", "vote", "webmention"]);

export const WEBHOOK_SIGNATURE_HEADER = "x-portaless-signature-256";
export const WEBHOOK_TIMESTAMP_HEADER = "x-portaless-timestamp";
export const WEBHOOK_EVENT_HEADER = "x-portaless-event";
export const WEBHOOK_DELIVERY_HEADER = "x-portaless-delivery";

export const WEBHOOK_TIMEOUT_MS = 5000;
export const WEBHOOK_MAX_ATTEMPTS = 3; // 1 intento + 2 reintentos
export const WEBHOOK_RETRY_DELAY_MS = 250;
export const WEBHOOK_MAX_URL_LENGTH = 2048;

export class WebhookUrlError extends Error {
  constructor(reason) {
    super(reason);
    this.name = "WebhookUrlError";
    this.reason = reason;
  }
}

export function isValidWebhookEvent(event) {
  return typeof event === "string" && WEBHOOK_EVENTS.includes(event);
}

// ---------------------------------------------------------------------------
// Anti-SSRF
// ---------------------------------------------------------------------------

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".localdomain", ".internal", ".home.arpa", ".invalid"];

/**
 * Rangos IPv4 prohibidos (CIDR como [red, bits]). Cubre loopback, RFC 1918,
 * link-local (incluida la metadata 169.254.169.254), CGNAT, documentacion,
 * benchmark, multicast y reservados.
 */
const BLOCKED_IPV4_RANGES = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function ipv4ToInt(address) {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

function inIpv4Range(value, base, bits) {
  const baseValue = ipv4ToInt(base);
  if (baseValue === null) return false;
  const size = 2 ** (32 - bits);
  const start = Math.floor(baseValue / size) * size;
  return value >= start && value < start + size;
}

function isBlockedIpv4(address) {
  const value = ipv4ToInt(address);
  if (value === null) return false;
  return BLOCKED_IPV4_RANGES.some(([base, bits]) => inIpv4Range(value, base, bits));
}

function parseIpv6(address) {
  const lower = address.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  if (!lower.includes(":")) return null;
  // IPv4-mapped en forma literal (::ffff:127.0.0.1): se evalua el IPv4 embebido.
  const mapped = lower.match(/^(?:::ffff:|::)((?:\d{1,3}\.){3}\d{1,3})$/);
  if (mapped) return { mapped: mapped[1] };
  // IPv4-mapped en forma hex (el parser de URL normaliza [::ffff:127.0.0.1] a
  // [::ffff:7f00:1]): se reconstruye el IPv4 desde los dos grupos de 16 bits.
  const hexMapped = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped) {
    const high = Number.parseInt(hexMapped[1], 16);
    const low = Number.parseInt(hexMapped[2], 16);
    return { mapped: [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".") };
  }
  return { groups: lower.split(":") };
}

function isBlockedIpv6(address) {
  const parsed = parseIpv6(address);
  if (!parsed) return false;
  if (parsed.mapped) return isBlockedIpv4(parsed.mapped);
  const groups = parsed.groups;
  const first = groups[0] === "" ? "0" : groups[0];
  const firstValue = Number.parseInt(first || "0", 16);
  if (Number.isNaN(firstValue)) return false;
  // ::1 loopback y :: sin especificar
  if (groups.every((group) => group === "" || group === "0" || group === "1")) {
    if (groups.filter((group) => group === "1").length <= 1) return true;
  }
  // fc00::/7 (unique local) y fe80::/10 (link-local)
  if ((firstValue & 0xfe00) === 0xfc00) return true;
  if ((firstValue & 0xffc0) === 0xfe80) return true;
  // ff00::/8 multicast
  if ((firstValue & 0xff00) === 0xff00) return true;
  return false;
}

function isIpLiteral(hostname) {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":");
}

/**
 * Valida una URL de webhook. Devuelve la URL normalizada o lanza
 * WebhookUrlError con un motivo estable (nunca refleja la URL cruda en logs).
 *
 * `allowInsecure` existe SOLO para tests: permite http:// y hosts privados.
 * En produccion se activa con PORTALESS_WEBHOOK_ALLOW_INSECURE=1 y queda
 * registrado como override explicito del operador.
 */
export function assertDeliverableWebhookUrl(rawUrl, { allowInsecure = false } = {}) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new WebhookUrlError("empty_url");
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > WEBHOOK_MAX_URL_LENGTH) {
    throw new WebhookUrlError("url_too_long");
  }

  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new WebhookUrlError("invalid_url");
  }

  if (url.username || url.password) throw new WebhookUrlError("url_has_credentials");
  if (url.protocol !== "https:" && !(allowInsecure && url.protocol === "http:")) {
    throw new WebhookUrlError("insecure_scheme");
  }
  if (!url.hostname) throw new WebhookUrlError("missing_host");

  const hostname = url.hostname.toLowerCase();

  if (isIpLiteral(hostname)) {
    const blocked = hostname.includes(":") ? isBlockedIpv6(hostname) : isBlockedIpv4(hostname);
    if (blocked && !allowInsecure) throw new WebhookUrlError("private_address");
  } else {
    if (BLOCKED_HOSTNAMES.has(hostname) && !allowInsecure) throw new WebhookUrlError("internal_hostname");
    if (BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix)) && !allowInsecure) {
      throw new WebhookUrlError("internal_hostname");
    }
    // Un hostname sin punto solo puede ser un alias interno.
    if (!hostname.includes(".") && !allowInsecure) throw new WebhookUrlError("internal_hostname");
  }

  return url.toString();
}

/** True cuando el operador habilito explicitamente el override de test. */
export function allowsInsecureWebhookTargets(env = {}) {
  return String(env?.PORTALESS_WEBHOOK_ALLOW_INSECURE ?? "").trim() === "1";
}

// ---------------------------------------------------------------------------
// Firma HMAC-SHA256
// ---------------------------------------------------------------------------

export function computeWebhookSignature(secret, timestamp, rawBody) {
  return createHmac("sha256", String(secret)).update(`${timestamp}.${rawBody}`).digest("hex");
}

export function formatWebhookSignature(secret, timestamp, rawBody) {
  return `sha256=${computeWebhookSignature(secret, timestamp, rawBody)}`;
}

/**
 * Verificacion del lado del receptor. Comparacion en tiempo constante y
 * rechazo explicito de formatos distintos de `sha256=<64 hex>`.
 */
export function verifyWebhookSignature({
  secret,
  timestamp,
  rawBody,
  signature,
  toleranceSeconds = 300,
  now = Date.now(),
}) {
  if (typeof secret !== "string" || !secret) return false;
  if (typeof signature !== "string" || !/^sha256=[0-9a-f]{64}$/i.test(signature)) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  if (toleranceSeconds > 0) {
    const skew = Math.abs(Math.floor(now / 1000) - ts);
    if (skew > toleranceSeconds) return false;
  }
  const expected = Buffer.from(computeWebhookSignature(secret, ts, rawBody), "hex");
  const received = Buffer.from(signature.slice("sha256=".length), "hex");
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}

// ---------------------------------------------------------------------------
// Sello del secreto en reposo (AES-256-GCM con WebCrypto)
// ---------------------------------------------------------------------------

const SEAL_ALGORITHM = "AES-GCM";
const SEAL_KEY_BYTES = 32;
const SEAL_IV_BYTES = 12;
const MIN_SEAL_SECRET_LENGTH = 32;

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(value) {
  const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function sealKeyMaterial(env = {}) {
  const raw = env?.PORTALESS_WEBHOOK_SECRET_KEY;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length < MIN_SEAL_SECRET_LENGTH) return null;
  return trimmed;
}

/** True solo si hay llave de sellado configurada (fail-closed sin ella). */
export function canSealWebhookSecrets(env = {}) {
  return sealKeyMaterial(env) !== null;
}

async function importSealKey(env, usages) {
  const material = sealKeyMaterial(env);
  if (!material) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
  return crypto.subtle.importKey("raw", digest, { name: SEAL_ALGORITHM, length: SEAL_KEY_BYTES * 8 }, false, usages);
}

export async function sealWebhookSecret(env, secret) {
  const key = await importSealKey(env, ["encrypt"]);
  if (!key) throw new Error("webhook_secret_key_not_configured");
  if (typeof secret !== "string" || secret.length < 16) throw new Error("webhook_secret_too_short");
  const iv = crypto.getRandomValues(new Uint8Array(SEAL_IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    { name: SEAL_ALGORITHM, iv },
    key,
    new TextEncoder().encode(secret)
  );
  return {
    secretEnc: bytesToBase64Url(new Uint8Array(ciphertext)),
    secretIv: bytesToBase64Url(iv),
  };
}

export async function openWebhookSecret(env, secretEnc, secretIv) {
  const key = await importSealKey(env, ["decrypt"]);
  if (!key) return null;
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: SEAL_ALGORITHM, iv: base64UrlToBytes(secretIv) },
      key,
      base64UrlToBytes(secretEnc)
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Store (D1 / SQLite) -- nunca expone secret_enc/secret_iv al llamador
// ---------------------------------------------------------------------------

function rowToWebhook(row) {
  if (!row) return null;
  let events = [];
  try {
    const parsed = JSON.parse(row.events_json || "[]");
    if (Array.isArray(parsed)) events = parsed.filter((event) => isValidWebhookEvent(event));
  } catch {
    events = [];
  }
  return {
    id: row.id,
    url: row.url,
    events,
    enabled: Number(row.enabled) === 1,
    createdBy: row.created_by ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const WEBHOOK_SELECT =
  "SELECT id, url, events_json, enabled, created_by, created_at, updated_at FROM webhooks";

class D1WebhooksStore {
  constructor(db) {
    this.db = db;
    this.ready = null;
  }

  ensureSchema() {
    if (!this.ready) {
      this.ready = (async () => {
        for (const sql of [
          WEBHOOKS_TABLE_DDL,
          WEBHOOKS_ENABLED_INDEX_DDL,
          WEBHOOK_DELIVERIES_TABLE_DDL,
          WEBHOOK_DELIVERIES_WEBHOOK_INDEX_DDL,
        ]) {
          await this.db.prepare(sql).bind().run();
        }
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async list() {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare(`${WEBHOOK_SELECT} ORDER BY created_at DESC LIMIT 200`)
      .bind()
      .all();
    return (results ?? []).map(rowToWebhook);
  }

  async listEnabledForEvent(event) {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare(`${WEBHOOK_SELECT} WHERE enabled = 1 ORDER BY created_at ASC LIMIT 200`)
      .bind()
      .all();
    return (results ?? []).map(rowToWebhook).filter((hook) => hook.events.includes(event));
  }

  async get(id) {
    await this.ensureSchema();
    const row = await this.db.prepare(`${WEBHOOK_SELECT} WHERE id = ? LIMIT 1`).bind(id).first();
    return rowToWebhook(row);
  }

  async getWithSecret(id) {
    await this.ensureSchema();
    const row = await this.db
      .prepare("SELECT id, url, secret_enc, secret_iv, events_json FROM webhooks WHERE id = ? LIMIT 1")
      .bind(id)
      .first();
    return row ?? null;
  }

  async create(record) {
    await this.ensureSchema();
    await this.db
      .prepare(
        "INSERT INTO webhooks (id, url, secret_enc, secret_iv, events_json, enabled, created_by, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(
        record.id,
        record.url,
        record.secretEnc,
        record.secretIv,
        JSON.stringify(record.events),
        record.enabled ? 1 : 0,
        record.createdBy,
        record.createdAt,
        record.updatedAt
      )
      .run();
    return this.get(record.id);
  }

  async update(id, patch) {
    await this.ensureSchema();
    const current = await this.db
      .prepare("SELECT id, url, secret_enc, secret_iv, events_json, enabled, created_by, created_at, updated_at FROM webhooks WHERE id = ? LIMIT 1")
      .bind(id)
      .first();
    if (!current) return null;
    const next = {
      url: patch.url ?? current.url,
      secretEnc: patch.secretEnc ?? current.secret_enc,
      secretIv: patch.secretIv ?? current.secret_iv,
      eventsJson: patch.events ? JSON.stringify(patch.events) : current.events_json,
      enabled: patch.enabled === undefined ? Number(current.enabled) : patch.enabled ? 1 : 0,
      updatedAt: patch.updatedAt ?? new Date().toISOString(),
    };
    await this.db
      .prepare("UPDATE webhooks SET url = ?, secret_enc = ?, secret_iv = ?, events_json = ?, enabled = ?, updated_at = ? WHERE id = ?")
      .bind(next.url, next.secretEnc, next.secretIv, next.eventsJson, next.enabled, next.updatedAt, id)
      .run();
    return this.get(id);
  }

  async remove(id) {
    await this.ensureSchema();
    await this.db.prepare("DELETE FROM webhook_deliveries WHERE webhook_id = ?").bind(id).run();
    const result = await this.db.prepare("DELETE FROM webhooks WHERE id = ?").bind(id).run();
    return Number(result?.meta?.changes ?? 0) > 0;
  }

  async recordDelivery(record) {
    await this.ensureSchema();
    await this.db
      .prepare(
        "INSERT INTO webhook_deliveries (id, webhook_id, event, status_code, attempts, delivered_at, error_code, created_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(
        record.id,
        record.webhookId,
        record.event,
        record.statusCode,
        record.attempts,
        record.deliveredAt,
        record.errorCode,
        record.createdAt
      )
      .run();
  }

  async listDeliveries(webhookId, limit = 20) {
    await this.ensureSchema();
    const { results } = await this.db
      .prepare(
        "SELECT id, webhook_id, event, status_code, attempts, delivered_at, error_code, created_at " +
          "FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT ?"
      )
      .bind(webhookId, Math.max(1, Math.min(100, Number(limit) || 20)))
      .all();
    return results ?? [];
  }
}

class SqliteWebhooksStore {
  constructor(db) {
    this.db = db;
    for (const sql of [
      WEBHOOKS_TABLE_DDL,
      WEBHOOKS_ENABLED_INDEX_DDL,
      WEBHOOK_DELIVERIES_TABLE_DDL,
      WEBHOOK_DELIVERIES_WEBHOOK_INDEX_DDL,
    ]) {
      this.db.exec(sql);
    }
  }

  async list() {
    return this.db.prepare(`${WEBHOOK_SELECT} ORDER BY created_at DESC LIMIT 200`).all().map(rowToWebhook);
  }

  async listEnabledForEvent(event) {
    return this.db
      .prepare(`${WEBHOOK_SELECT} WHERE enabled = 1 ORDER BY created_at ASC LIMIT 200`)
      .all()
      .map(rowToWebhook)
      .filter((hook) => hook.events.includes(event));
  }

  async get(id) {
    return rowToWebhook(this.db.prepare(`${WEBHOOK_SELECT} WHERE id = ? LIMIT 1`).get(id));
  }

  async getWithSecret(id) {
    return (
      this.db
        .prepare("SELECT id, url, secret_enc, secret_iv, events_json FROM webhooks WHERE id = ? LIMIT 1")
        .get(id) ?? null
    );
  }

  async create(record) {
    this.db
      .prepare(
        "INSERT INTO webhooks (id, url, secret_enc, secret_iv, events_json, enabled, created_by, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .run(
        record.id,
        record.url,
        record.secretEnc,
        record.secretIv,
        JSON.stringify(record.events),
        record.enabled ? 1 : 0,
        record.createdBy,
        record.createdAt,
        record.updatedAt
      );
    return this.get(record.id);
  }

  async update(id, patch) {
    const current = this.db
      .prepare("SELECT id, url, secret_enc, secret_iv, events_json, enabled FROM webhooks WHERE id = ? LIMIT 1")
      .get(id);
    if (!current) return null;
    this.db
      .prepare("UPDATE webhooks SET url = ?, secret_enc = ?, secret_iv = ?, events_json = ?, enabled = ?, updated_at = ? WHERE id = ?")
      .run(
        patch.url ?? current.url,
        patch.secretEnc ?? current.secret_enc,
        patch.secretIv ?? current.secret_iv,
        patch.events ? JSON.stringify(patch.events) : current.events_json,
        patch.enabled === undefined ? Number(current.enabled) : patch.enabled ? 1 : 0,
        patch.updatedAt ?? new Date().toISOString(),
        id
      );
    return this.get(id);
  }

  async remove(id) {
    this.db.prepare("DELETE FROM webhook_deliveries WHERE webhook_id = ?").run(id);
    const info = this.db.prepare("DELETE FROM webhooks WHERE id = ?").run(id);
    return Number(info?.changes ?? 0) > 0;
  }

  async recordDelivery(record) {
    this.db
      .prepare(
        "INSERT INTO webhook_deliveries (id, webhook_id, event, status_code, attempts, delivered_at, error_code, created_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .run(
        record.id,
        record.webhookId,
        record.event,
        record.statusCode,
        record.attempts,
        record.deliveredAt,
        record.errorCode,
        record.createdAt
      );
  }

  async listDeliveries(webhookId, limit = 20) {
    return this.db
      .prepare(
        "SELECT id, webhook_id, event, status_code, attempts, delivered_at, error_code, created_at " +
          "FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT ?"
      )
      .all(webhookId, Math.max(1, Math.min(100, Number(limit) || 20)));
  }
}

export async function createWebhooksStore(env = {}) {
  if (env?.DB) return new D1WebhooksStore(env.DB);
  if (env?.PORTALESS_SQLITE_PATH) {
    const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
    return new SqliteWebhooksStore(db);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Despacho
// ---------------------------------------------------------------------------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryableStatus(status) {
  return status >= 500 && status <= 599;
}

/**
 * Entrega un evento a un unico webhook. Nunca lanza: devuelve el resultado
 * para que el llamador lo registre en `webhook_deliveries`.
 */
async function deliverToWebhook({
  env,
  store,
  hook,
  event,
  rawBody,
  deliveryId,
  fetchImpl,
  timeoutMs,
  maxAttempts,
  retryDelayMs,
}) {
  const createdAt = new Date().toISOString();
  const allowInsecure = allowsInsecureWebhookTargets(env);
  let attempts = 0;
  let statusCode = null;
  let errorCode = null;

  let url;
  try {
    url = assertDeliverableWebhookUrl(hook.url, { allowInsecure });
  } catch (error) {
    await store.recordDelivery({
      id: deliveryId,
      webhookId: hook.id,
      event,
      statusCode: null,
      attempts: 0,
      deliveredAt: null,
      errorCode: error?.reason ?? "invalid_url",
      createdAt,
    });
    return { webhookId: hook.id, ok: false, attempts: 0, statusCode: null, errorCode: error?.reason ?? "invalid_url" };
  }

  const sealed = await store.getWithSecret(hook.id);
  const secret = sealed ? await openWebhookSecret(env, sealed.secret_enc, sealed.secret_iv) : null;
  if (!secret) {
    // Sin secreto recuperable no se firma: fail-closed, no se envia nada.
    await store.recordDelivery({
      id: deliveryId,
      webhookId: hook.id,
      event,
      statusCode: null,
      attempts: 0,
      deliveredAt: null,
      errorCode: "secret_unavailable",
      createdAt,
    });
    return { webhookId: hook.id, ok: false, attempts: 0, statusCode: null, errorCode: "secret_unavailable" };
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const signature = formatWebhookSignature(secret, timestamp, rawBody);

  while (attempts < maxAttempts) {
    attempts += 1;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json; charset=utf-8",
          "user-agent": "Portaless-Webhooks/1.0",
          [WEBHOOK_TIMESTAMP_HEADER]: String(timestamp),
          [WEBHOOK_EVENT_HEADER]: event,
          [WEBHOOK_DELIVERY_HEADER]: deliveryId,
          [WEBHOOK_SIGNATURE_HEADER]: signature,
        },
        body: rawBody,
        signal: controller?.signal,
        redirect: "manual",
      });
      statusCode = response.status;
      if (response.status >= 200 && response.status < 300) {
        await store.recordDelivery({
          id: deliveryId,
          webhookId: hook.id,
          event,
          statusCode,
          attempts,
          deliveredAt: new Date().toISOString(),
          errorCode: null,
          createdAt,
        });
        return { webhookId: hook.id, ok: true, attempts, statusCode, errorCode: null };
      }
      errorCode = `http_${response.status}`;
      if (!retryableStatus(response.status)) break;
    } catch (error) {
      errorCode = error?.name === "AbortError" ? "timeout" : "network_error";
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (attempts < maxAttempts) await sleep(retryDelayMs);
  }

  await store.recordDelivery({
    id: deliveryId,
    webhookId: hook.id,
    event,
    statusCode,
    attempts,
    deliveredAt: null,
    errorCode: errorCode ?? "delivery_failed",
    createdAt,
  });
  return { webhookId: hook.id, ok: false, attempts, statusCode, errorCode: errorCode ?? "delivery_failed" };
}

/**
 * Despacha un evento a todos los webhooks habilitados que lo suscriben.
 * Evento desconocido = fail-closed: no se envia nada y se devuelve el motivo.
 */
export async function dispatchWebhookEvent(env, { event, payload, fetchImpl, store } = {}) {
  if (!isValidWebhookEvent(event)) {
    return { ok: false, error: "unknown_event", event: typeof event === "string" ? event : null, deliveries: [] };
  }

  const webhooks = store ?? (await createWebhooksStore(env));
  if (!webhooks) {
    return { ok: false, error: "not_configured", event, deliveries: [] };
  }

  const hooks = await webhooks.listEnabledForEvent(event);
  if (hooks.length === 0) return { ok: true, event, deliveries: [] };

  const rawBody = JSON.stringify({
    event,
    createdAt: new Date().toISOString(),
    data: payload ?? null,
  });

  const results = [];
  for (const hook of hooks) {
    results.push(
      await deliverToWebhook({
        env,
        store: webhooks,
        hook,
        event,
        rawBody,
        // Un delivery id por entrega (webhook + evento), no por webhook.
        deliveryId: randomUUID(),
        fetchImpl: fetchImpl ?? env?.__webhookFetch ?? fetch,
        timeoutMs: Math.max(500, Number(env?.PORTALESS_WEBHOOK_TIMEOUT_MS) || WEBHOOK_TIMEOUT_MS),
        maxAttempts: Math.max(1, Math.min(5, Number(env?.PORTALESS_WEBHOOK_MAX_ATTEMPTS) || WEBHOOK_MAX_ATTEMPTS)),
        retryDelayMs: Math.max(0, Number(env?.PORTALESS_WEBHOOK_RETRY_DELAY_MS) || WEBHOOK_RETRY_DELAY_MS),
      })
    );
  }

  return { ok: results.every((result) => result.ok), event, deliveries: results };
}

/**
 * Variante no bloqueante: el endpoint que origino el evento responde ya y la
 * entrega sigue en waitUntil (Cloudflare) o en una promesa suelta (Node).
 * Un fallo de despacho nunca cambia la respuesta del endpoint llamador.
 */
export function dispatchWebhookEventInBackground(context, env, event, payload) {
  const task = dispatchWebhookEvent(env, { event, payload }).catch(() => null);
  if (context && typeof context.waitUntil === "function") {
    context.waitUntil(task);
    return task;
  }
  return task;
}
