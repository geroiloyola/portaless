// Adaptacion opt-in del perfil temporal v0.2 (verared/vera-trust-spec,
// LTP-TEMPORAL-PROFILE-v0.2-DRAFT) sobre los paquetes @verared/* 0.2.0.
//
// Portabilidad: Cloudflare Pages/Workers SIN nodejs_compat y Node. Solo
// Web-API (atob/TextEncoder), cero imports node:*. El core v0.1 de portaless
// NUNCA requiere ni ejecuta verificacion temporal si el consumidor no la
// pide: todos los helpers de aca se invocan solo con input temporal explicito.
//
// Fail-closed: `sealed` no satisface require:"anchored" (ANCHOR_REQUIRED,
// accepted:false), una ancla invalida suministrada nunca se ignora (ni bajo
// require:"sealed"), y bytesVerified solo es true si el contentHash de la
// imagen se verifico como "match" (con "not_checked" jamas se afirma
// verificacion de bytes).
//
// Formato wire de los bundles (JSON, portable):
//   temporal: {
//     sidecar,                       // sidecar temporal v0.2 (objeto)
//     gstReceiptBase64,              // recibo GST v2 (bytes, base64 estandar)
//     anchorProofBase64?,            // ancla gusroughtime-001 o null
//     trustedRoots: { issuers, witnesses },   // instantes {seconds: string, nanos}
//     tcjTable,                      // entradas con fromUnixSeconds: string
//     policy,                        // sin bindingProfile/witnessProfile (fijos)
//     evaluationTimeUtcSeconds       // string decimal
//   }

import { verifyImageTemporal, attachImageTemporalSidecar } from "@verared/cloud-images/temporal";
import { sealLedgerSnapshot, verifyLedgerSnapshotTemporal } from "@verared/trust-layer/temporal";

function decodeBase64(value) {
  const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
  return bytes;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function wireInstant(value) {
  if (value === null || value === undefined) return null;
  if (!isRecord(value) || typeof value.seconds !== "string" || !/^\d+$/.test(value.seconds)) return undefined;
  return { seconds: BigInt(value.seconds), nanos: value.nanos };
}

/** Normaliza un bundle temporal wire. null si falta algo esencial. */
export function normalizeTemporalBundle(temporal) {
  if (!isRecord(temporal)) return null;
  if (!isRecord(temporal.trustedRoots) || !Array.isArray(temporal.trustedRoots.issuers) || !Array.isArray(temporal.trustedRoots.witnesses)) return null;
  if (!isRecord(temporal.tcjTable) || !Array.isArray(temporal.tcjTable.entries)) return null;
  if (!isRecord(temporal.policy)) return null;
  if (typeof temporal.evaluationTimeUtcSeconds !== "string" || !/^\d+$/.test(temporal.evaluationTimeUtcSeconds)) return null;
  return temporal;
}

/**
 * Verifica el sidecar temporal de un JWS de imagen ya verificado
 * (contentHashStatus: "match" | "mismatch" | "not_checked"). Nunca lanza:
 * todo fallo vuelve como resultado temporal fail-closed.
 */
export async function verifyImageTemporalBundle(temporal, jws, contentHashStatus) {
  const bundle = normalizeTemporalBundle(temporal);
  if (bundle === null) {
    return { ok: false, error: "invalid_temporal_bundle" };
  }
  try {
    const result = await verifyImageTemporal({
      jws,
      temporalSidecar: bundle.sidecar,
      gstReceipt: decodeBase64(bundle.gstReceiptBase64),
      anchorProof: typeof bundle.anchorProofBase64 === "string" && bundle.anchorProofBase64.length > 0 ? decodeBase64(bundle.anchorProofBase64) : null,
      trustedRoots: {
        issuers: bundle.trustedRoots.issuers.map((r) => ({
          issuer: r.issuer, kid: r.kid, ed25519: r.ed25519, mldsa: r.mldsa,
          ...(Array.isArray(r.allowedMlDsaLevels) ? { allowedMlDsaLevels: r.allowedMlDsaLevels } : {}),
          validFrom: wireInstant(r.validFrom) ?? null, validUntil: wireInstant(r.validUntil) ?? null, revokedAt: wireInstant(r.revokedAt) ?? null,
        })),
        witnesses: bundle.trustedRoots.witnesses.map((w) => ({
          id: w.id, ed25519PublicKey: decodeBase64(w.ed25519PublicKeyBase64),
          validFrom: wireInstant(w.validFrom) ?? null, validUntil: wireInstant(w.validUntil) ?? null, revokedAt: wireInstant(w.revokedAt) ?? null,
        })),
      },
      tcjTable: {
        id: bundle.tcjTable.id,
        digest: bundle.tcjTable.digest,
        validUntilUnixSeconds: BigInt(bundle.tcjTable.validUntilUnixSeconds),
        ...(bundle.tcjTable.smearPolicy ? { smearPolicy: bundle.tcjTable.smearPolicy } : {}),
        entries: bundle.tcjTable.entries.map((e) => ({ fromUnixSeconds: BigInt(e.fromUnixSeconds), taiMinusUtcSeconds: e.taiMinusUtcSeconds })),
      },
      policy: bundle.policy,
      evaluationTimeUtc: { unixSeconds: BigInt(bundle.evaluationTimeUtcSeconds), nanos: 0 },
      ...(contentHashStatus ? { contentHashStatus } : {}),
    });
    // verifyImageTemporal devuelve { temporal, bytesVerified }: se aplana para
    // exponer el veredicto temporal y el estado de bytes por separado.
    return { ok: true, result: result.temporal, bytesVerified: result.bytesVerified };
  } catch {
    return { ok: false, error: "invalid_temporal_bundle" };
  }
}

/**
 * Sella (compone) el sidecar temporal de un sidecar de imagen ya firmado.
 * El recibo GST v2 lo emite el emisor autorizado; el sidecar temporal es
 * EXTERNO: nunca muta el payload firmado. Lanza solo con input invalido
 * (el caller mapea a 400).
 */
export async function attachImageTemporalSidecarFromWire(imageSidecar, temporalInput) {
  if (!isRecord(temporalInput) || typeof temporalInput.gstReceiptBase64 !== "string" || !temporalInput.gstReceiptBase64) {
    throw new Error("temporal requiere gstReceiptBase64");
  }
  return attachImageTemporalSidecar({
    imageSidecar,
    gstReceipt: decodeBase64(temporalInput.gstReceiptBase64),
    policyRequire: temporalInput.policyRequire === "sealed" ? "sealed" : "anchored",
    issuedAt: typeof temporalInput.issuedAt === "string" ? temporalInput.issuedAt : new Date().toISOString(),
  });
}

/**
 * Sella un snapshot finalizado del ledger (UsageLogPeriod). Fuera del hot-path
 * de requests: lo invoca unicamente el endpoint admin opt-in.
 */
export async function sealUsageLogSnapshotFromWire(log, siteDid, temporalInput) {
  if (!isRecord(temporalInput) || typeof temporalInput.gstReceiptBase64 !== "string" || !temporalInput.gstReceiptBase64) {
    throw new Error("temporal requiere gstReceiptBase64");
  }
  return sealLedgerSnapshot({
    siteDid,
    log,
    gstReceipt: decodeBase64(temporalInput.gstReceiptBase64),
    policyRequire: temporalInput.policyRequire === "sealed" ? "sealed" : "anchored",
    issuedAt: typeof temporalInput.issuedAt === "string" ? temporalInput.issuedAt : new Date().toISOString(),
  });
}

/** Verifica un snapshot finalizado del ledger contra un bundle temporal wire. */
export async function verifyUsageLogSnapshotTemporal(log, temporal) {
  const bundle = normalizeTemporalBundle(temporal);
  if (bundle === null) {
    return { ok: false, error: "invalid_temporal_bundle" };
  }
  try {
    const result = await verifyLedgerSnapshotTemporal({
      sidecar: bundle.sidecar,
      log,
      gstReceipt: decodeBase64(bundle.gstReceiptBase64),
      anchorProof: typeof bundle.anchorProofBase64 === "string" && bundle.anchorProofBase64.length > 0 ? decodeBase64(bundle.anchorProofBase64) : null,
      trustedRoots: {
        issuers: bundle.trustedRoots.issuers.map((r) => ({
          issuer: r.issuer, kid: r.kid, ed25519: r.ed25519, mldsa: r.mldsa,
          ...(Array.isArray(r.allowedMlDsaLevels) ? { allowedMlDsaLevels: r.allowedMlDsaLevels } : {}),
          validFrom: wireInstant(r.validFrom) ?? null, validUntil: wireInstant(r.validUntil) ?? null, revokedAt: wireInstant(r.revokedAt) ?? null,
        })),
        witnesses: bundle.trustedRoots.witnesses.map((w) => ({
          id: w.id, ed25519PublicKey: decodeBase64(w.ed25519PublicKeyBase64),
          validFrom: wireInstant(w.validFrom) ?? null, validUntil: wireInstant(w.validUntil) ?? null, revokedAt: wireInstant(w.revokedAt) ?? null,
        })),
      },
      tcjTable: {
        id: bundle.tcjTable.id,
        digest: bundle.tcjTable.digest,
        validUntilUnixSeconds: BigInt(bundle.tcjTable.validUntilUnixSeconds),
        ...(bundle.tcjTable.smearPolicy ? { smearPolicy: bundle.tcjTable.smearPolicy } : {}),
        entries: bundle.tcjTable.entries.map((e) => ({ fromUnixSeconds: BigInt(e.fromUnixSeconds), taiMinusUtcSeconds: e.taiMinusUtcSeconds })),
      },
      policy: bundle.policy,
      evaluationTimeUtc: { unixSeconds: BigInt(bundle.evaluationTimeUtcSeconds), nanos: 0 },
    });
    return { ok: true, result };
  } catch {
    return { ok: false, error: "invalid_temporal_bundle" };
  }
}
