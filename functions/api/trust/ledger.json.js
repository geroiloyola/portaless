// Public trust ledger (v22, Fase 5): GET /api/trust/ledger.json
//   ?scope=catalog|reputation|all&limit=&offset=
//
// Devuelve el catalogo publico de publicaciones (provenance_head,
// provenanceStatus, certification) y la tabla publica de actors +
// voter_reputation. Fail-closed: solo publicaciones live (nunca drafts,
// privados o programados) y NUNCA author_id. Sin DB -> 200 con ledger vacio
// (degradacion silenciosa en sitios estaticos puros).
//
// Paywall configurable (site_settings "trust_ledger_paywall", default OFF):
//   - OFF (default) -> 200 OK con el ledger firmado/verificable.
//   - ON -> exige X-Payment "<scheme> <receipt>" o un bearer token MCP autorizado
//     (sha256 en mcp_agent_tokens); si falta/invalido -> 402 Payment Required
//     con WWW-Authenticate / X-Payment-Required e instrucciones JSON, y se
//     registra la auditoria (sin filtrar contenido restringido).

import { withSecurityHeaders } from "../../_shared/security-headers.js";
import { sha256Hex } from "../../../src/lib/ed25519-signing-core.mjs";
import { emitActivity } from "@portaless/dashboard/activity";
import { readNodeTrust } from "../../_shared/node-certificates.js";
import { readProvenancePolicy } from "../../_shared/provenance-policy.js";
import {
  readTrustLedger,
  parseBearerToken,
  LEDGER_PAYMENT_HEADER,
  LEDGER_PAYMENT_REQUIRED_HEADER,
} from "@portaless/trust-storage-adapters/trust-ledger";

function json(body, status = 200, extraHeaders = {}) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        ...extraHeaders,
      },
    })
  );
}

export async function onRequestGet(context) {
  const { env = {}, request } = context;
  const url = new URL(request.url);
  const scope = url.searchParams.get("scope") || "all";
  if (!["catalog", "reputation", "all"].includes(scope)) {
    return json({ error: "invalid_scope", message: "scope debe ser catalog|reputation|all" }, 400);
  }
  const limitParam = url.searchParams.get("limit");
  const offsetParam = url.searchParams.get("offset");
  const limit = limitParam === null ? undefined : Number(limitParam);
  const offset = offsetParam === null ? undefined : Number(offsetParam);

  const bearer = parseBearerToken(request.headers.get("authorization"));
  const bearerTokenHash = bearer ? await sha256Hex(new TextEncoder().encode(bearer)) : null;
  const paymentHeader = request.headers.get(LEDGER_PAYMENT_HEADER);

  const { access, payload, store, error } = await readTrustLedger(env, {
    scope,
    limit: Number.isFinite(limit) ? limit : undefined,
    offset: Number.isFinite(offset) ? offset : undefined,
    bearerTokenHash,
    paymentHeader,
    paymentContext: { method: request.method, url: request.url },
  });
  try {
    store?.db?.close?.();
  } catch {
    // ignore
  }

  if (error) {
    return json({ error: "ledger_unavailable", message: "No se pudo leer el ledger de confianza." }, 503);
  }

  if (!access.allow) {
    // Auditoria del 402 (no se filtra contenido restringido: solo metadatos).
    try {
      await emitActivity(env, {
        kind: "trust.ledger.paywall",
        actor: access.via ?? "anonymous",
        subject: "api/trust/ledger.json",
        detail: `402 ${access.reason ?? "payment_required"} scheme=${access.scheme ?? ""}`,
      });
    } catch {
      // la auditoria nunca rompe la respuesta
    }
    const scheme = access.scheme ?? "portaless-pay-per-crawl/v1";
    return json(
      {
        error: "payment_required",
        message:
          "Este ledger de confianza es de pago. Envia X-Payment: <scheme> <receipt> con un comprobante valido, " +
          "o un bearer token MCP autorizado (Authorization: Bearer <token>).",
        scheme,
        priceSats: access.priceSats ?? 0,
        unit: "per_request",
        settlement: "required",
        instructions: {
          header: LEDGER_PAYMENT_HEADER,
          format: `${scheme} <receipt-base64url>`,
          alternative: "Authorization: Bearer <mcp-agent-token>",
        },
        policy_url: "/.well-known/portaless-content-policy.json",
      },
      402,
      {
        "www-authenticate": `Payment realm="portaless-trust-ledger", scheme="${scheme}"`,
        [LEDGER_PAYMENT_REQUIRED_HEADER]: "true",
      }
    );
  }

// Paid/token-authorized responses must never be shared with unauthenticated clients.
  return json(
    { ...payload, nodeTrust: await readNodeTrust(env), provenancePolicy: await readProvenancePolicy(env) },
    200,
    { "cache-control": access.via === "open" ? "public, max-age=60" : "private, no-store" }
  );
}
