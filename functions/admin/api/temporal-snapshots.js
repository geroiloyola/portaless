// Endpoint admin opt-in del perfil temporal v0.2 sobre snapshots
// FINALIZADOS del ledger de uso (UsageLogPeriod). Fuera del hot-path de
// requests: solo se invoca explicitamente desde admin; el middleware, el
// nonce store de Web Bot Auth y los campos created/expires no se tocan.
//
// POST /admin/api/temporal-snapshots
//   { period?: "YYYY-MM", temporal: {
//       gstReceiptBase64,            // recibo GST v2 emitido por el emisor autorizado
//       policyRequire?: "sealed" | "anchored" (default anchored),
//       issuedAt?: ISO,
//       anchorProofBase64?,          // si viene, TAMBIEN verifica (fail-closed)
//   } }
//
// Respuesta 200: { ok: true, temporalSidecar, temporal? } donde temporal
// (verificacion) solo aparece si se suministro ancla. El sellado compone el
// sidecar temporal EXTERNO del snapshot (sha256 de sus bytes canonicos
// JCS); la firma del recibo la hace el emisor autorizado, nunca este
// endpoint. 400 ante input temporal invalido; 401/403 como el resto de
// admin (sesion + rol editor/admin).
//
// Seguridad: sesion (context.data.user) server-side + canManagePagesAndProposals,
// igual que admin/api/cloud-images.js (DELETE).

import { createUsageLedgerStore } from "@portaless/trust-storage-adapters";
import { canManagePagesAndProposals } from "../../../src/lib/rbac.ts";
import { readBodyLimited, RequestBodyTooLargeError } from "../../_shared/read-body-limited.js";
import { sealUsageLogSnapshotFromWire, verifyUsageLogSnapshotTemporal } from "../../_shared/temporal.js";
import { withSecurityHeaders } from "../../_shared/security-headers.js";

const MAX_BODY_BYTES = 512 * 1024;
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  );
}

function currentPeriod() {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

function isRecordLike(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function onRequestPost(context) {
  const { request, data, env } = context;

  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManagePagesAndProposals(user.role)) {
    return json({ error: "forbidden", message: `El rol '${user.role}' no tiene permiso para sellar snapshots temporales. Se requiere rol 'editor' o 'admin'.` }, 403);
  }

  let body;
  try {
    body = JSON.parse(await readBodyLimited(request, MAX_BODY_BYTES));
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return json({ error: "request_too_large", message: "La solicitud excede el límite permitido." }, 413);
    }
    return json({ error: "invalid_json_body", message: "El cuerpo debe ser JSON valido." }, 400);
  }

  const period = typeof body?.period === "string" && body.period ? body.period : currentPeriod();
  if (!PERIOD_RE.test(period)) {
    return json({ error: "invalid_period", message: "period debe tener el formato YYYY-MM." }, 400);
  }
  if (typeof body?.temporal !== "object" || body.temporal === null) {
    return json({ error: "invalid_temporal_input", message: "temporal es obligatorio y debe ser un objeto." }, 400);
  }

  const store = await createUsageLedgerStore(env);
  const log = await store.get(period);
  if (!log) {
    return json({ error: "period_not_found", message: `No hay ledger para el periodo ${period}.` }, 404);
  }

  const siteDid = typeof body.siteDid === "string" && body.siteDid.startsWith("did:apw:") ? body.siteDid : null;
  if (!siteDid) {
    return json({ error: "invalid_site_did", message: "siteDid es obligatorio (did:apw:...) para subject del sidecar temporal." }, 400);
  }

  let temporalSidecar;
  try {
    temporalSidecar = await sealUsageLogSnapshotFromWire(log, siteDid, body.temporal);
  } catch (error) {
    return json({ error: "invalid_temporal_input", message: error instanceof Error ? error.message : "temporal invalido." }, 400);
  }

  // Verificacion opt-in: corre siempre que el bundle traiga el contexto
  // completo (trustedRoots); sin ancla devuelve el veredicto fail-closed
  // (ANCHOR_REQUIRED bajo require:"anchored"), nunca un resultado inventado.
  let temporal = undefined;
  if (isRecordLike(body.temporal.trustedRoots)) {
    const verified = await verifyUsageLogSnapshotTemporal(log, {
      sidecar: temporalSidecar,
      gstReceiptBase64: body.temporal.gstReceiptBase64,
      anchorProofBase64: typeof body.temporal.anchorProofBase64 === "string" && body.temporal.anchorProofBase64.length > 0 ? body.temporal.anchorProofBase64 : null,
      trustedRoots: body.temporal.trustedRoots,
      tcjTable: body.temporal.tcjTable,
      policy: body.temporal.policy,
      evaluationTimeUtcSeconds: body.temporal.evaluationTimeUtcSeconds,
    });
    temporal = verified.ok
      ? {
          verdict: verified.result.verdict,
          code: verified.result.code,
          reason: verified.result.reason,
          accepted: verified.result.accepted,
          overall_trusted: verified.result.overall_trusted,
          clock_state: verified.result.clock_state,
        }
      : { error: verified.error };
  }

  return json({ ok: true, period, temporalSidecar, ...(temporal !== undefined ? { temporal } : {}) }, 200);
}
