// M-20A — Trust Layer OPCIONAL para transacciones neutrales.
//
// Cuando esta habilitado (COMMERCE_TRUST_LAYER u offer.trust_mode en
// "optional"/"required"), al otorgar o revocar un entitlement el Core construye
// un trustReceipt canonico (schema "portaless-commerce-receipt/v1") y lo firma
// con la clave Ed25519 activa del nodo si existe; si el nodo no tiene clave
// configurada marca verification: "hash-only" — NUNCA finje una firma.
//
// En lecturas de agentes (catalogo), inspecciona opcionalmente Web Bot Auth si
// la peticion la trae: en trust_mode "optional" adjunta agentTrust sin bloquear
// agentes anonimos; en "required" exige agente autenticado (401 fail-closed).

import { createHash } from "node:crypto";
import { verifyWebBotAuthRequest } from "@verared/trust-layer";
import { COMMERCE_TRUST_MODES } from "./commerce-store.js";

export const COMMERCE_RECEIPT_SCHEMA = "portaless-commerce-receipt/v1";

/**
 * Resuelve el modo de trust layer efectivo: la variable de entorno
 * COMMERCE_TRUST_LAYER (off|optional|required) gana si es valida; si no, manda
 * offer.trust_mode; default "optional". Valores desconocidos de la env fallan
 * cerrado a "required" (nunca degradan silenciosamente a "off").
 */
export function resolveCommerceTrustMode(env = {}, offer = null) {
  const raw = String(env?.COMMERCE_TRUST_LAYER ?? "").trim().toLowerCase();
  if (raw !== "") {
    if (COMMERCE_TRUST_MODES.includes(raw)) return raw;
    return "required"; // fail-closed ante configuracion desconocida
  }
  const offerMode = String(offer?.trustMode ?? "").trim().toLowerCase();
  if (COMMERCE_TRUST_MODES.includes(offerMode)) return offerMode;
  return "optional";
}

/** JSON canonico determinista (claves ordenadas) para hash/firma. */
export function canonicalJsonStable(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJsonStable).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStable(value[k])}`).join(",")}}`;
}

export function sha256HexOf(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}

/**
 * Construye el payload canonico del recibo (sin payloadSha256 ni firma).
 * expiresAt null = perpetuo / compra unica.
 */
export function buildTrustReceiptPayload({ siteDid, entitlementId, offerSlug, status, issuedAt, expiresAt }) {
  return {
    schema: COMMERCE_RECEIPT_SCHEMA,
    siteDid: siteDid ?? null,
    entitlementId,
    offerSlug,
    status,
    issuedAt,
    expiresAt: expiresAt ?? null,
  };
}

/**
 * Emite un trustReceipt para un entitlement. Si el nodo tiene clave Ed25519
 * activa (site_identity_keys via resolveNodeSigner), firma el payload canonico
 * y marca verification: "ed25519" con signature/kid/signerDid; si no, marca
 * verification: "hash-only" (el payloadSha256 sigue siendo verificable offline).
 * Devuelve el objeto receipt listo para persistir en trust_receipt_json.
 */
export async function issueTrustReceipt({ env = {}, offer, entitlement, siteDid = null, now = new Date() }) {
  const issuedAt = now.toISOString();
  const payload = buildTrustReceiptPayload({
    siteDid: siteDid ?? null,
    entitlementId: entitlement.id,
    offerSlug: offer?.slug ?? null,
    status: entitlement.status,
    issuedAt,
    expiresAt: entitlement.currentPeriodEnd ?? null,
  });
  const canonical = canonicalJsonStable(payload);
  const payloadSha256 = sha256HexOf(canonical);

  let signer = null;
  try {
    // Import perezoso: el firmante del nodo arrastra el store de identidad
    // (TS del workspace); solo se carga cuando realmente se emite un recibo.
    const { resolveNodeSigner } = await import("@portaless/trust-storage-adapters/provenance-signer");
    signer = await resolveNodeSigner(env);
  } catch {
    signer = null;
  }

  if (signer?.signBytes) {
    const signatureBytes = await signer.signBytes(new TextEncoder().encode(canonical));
    const signature = Buffer.from(signatureBytes).toString("base64url");
    return {
      ...payload,
      payloadSha256,
      verification: "ed25519",
      kid: signer.kid ?? null,
      signerDid: signer.did ?? null,
      signature,
    };
  }

  // Sin clave de nodo: recibo de solo hash. NUNCA se inventa una firma.
  return {
    ...payload,
    payloadSha256,
    verification: "hash-only",
  };
}

/**
 * Inspecciona la autenticacion Web Bot Auth de una peticion de agente, si viene
 * presente. Devuelve siempre un objeto (nunca lanza):
 *   { presented, authenticated, agentDid?, agentKeyId?, verifiedPqc?, reason? }
 *
 * `verifyAgent` es inyectable para tests; por defecto usa
 * verifyWebBotAuthRequest de @verared/trust-layer con env.JWKS_CACHE como cache
 * KV del directorio del agente (si el operador la configuro).
 *
 * Nota honesta: la identidad Web Bot Auth es una URI https (Signature-Agent),
 * no un did:; agentDid lleva esa URI cuando la firma verifica.
 */
export async function inspectAgentAuth(request, env = {}, { verifyAgent = null } = {}) {
  const signatureAgent = request?.headers?.get?.("Signature-Agent") ?? null;
  const hasSignatureHeaders =
    Boolean(request?.headers?.get?.("Signature")) && Boolean(request?.headers?.get?.("Signature-Input"));
  if (!signatureAgent && !hasSignatureHeaders) {
    return { presented: false, authenticated: false };
  }

  const verify =
    verifyAgent ??
    (async (req) => {
      const kv = env?.JWKS_CACHE && typeof env.JWKS_CACHE.get === "function" ? env.JWKS_CACHE : undefined;
      return verifyWebBotAuthRequest(req, kv);
    });

  let result;
  try {
    result = await verify(request);
  } catch (err) {
    return { presented: true, authenticated: false, reason: String(err?.message ?? "verify_error") };
  }

  const verified = Boolean(result?.verified);
  const keyAlgorithm = typeof result?.keyAlgorithm === "string" ? result.keyAlgorithm : null;
  return {
    presented: true,
    authenticated: verified,
    ...(verified && signatureAgent ? { agentDid: signatureAgent } : {}),
    ...(result?.agentKeyId ? { agentKeyId: result.agentKeyId } : {}),
    verifiedPqc: keyAlgorithm ? keyAlgorithm.startsWith("ml-dsa") : false,
    ...(!verified && result?.reason ? { reason: result.reason } : {}),
  };
}

/**
 * Aplica la politica de trust layer a una lectura de agente (catalogo u oferta).
 * `mode" ya viene resuelto por el caller (resolveCommerceTrustMode /
 * resolveCatalogTrustMode). Devuelve { ok:true, mode, agentTrust } si la
 * lectura puede seguir, o { ok:false, response } fail-closed cuando
 * mode = "required" y el agente no verifica (401).
 */
export async function enforceAgentTrustForRead({ request, env = {}, mode = "optional", verifyAgent = null }) {
  if (mode === "off") return { ok: true, mode, agentTrust: null };

  const auth = await inspectAgentAuth(request, env, { verifyAgent });
  const agentTrust = {
    authenticated: auth.authenticated,
    ...(auth.agentDid ? { agentDid: auth.agentDid } : {}),
    ...(auth.agentKeyId ? { agentKeyId: auth.agentKeyId } : {}),
    verifiedPqc: Boolean(auth.verifiedPqc),
  };

  if (mode === "required" && !auth.authenticated) {
    return {
      ok: false,
      mode,
      response: new Response(
        JSON.stringify({ error: "agent_auth_required", message: "Este catalogo exige un agente autenticado via Web Bot Auth." }),
        {
          status: 401,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "www-authenticate": "Signature realm=\"portaless-commerce\"",
          },
        }
      ),
    };
  }
  return { ok: true, mode, agentTrust };
}
