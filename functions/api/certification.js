// Public read-only certification API (v22): GET /api/certification?target=<type:key>
//   ej. /api/certification?target=publication:mi-post
//
// Eje ortogonal a /api/provenance: atestaciones comunitarias de veracidad
// (community_attestations, categoria content_accuracy) ponderadas por el peso
// anti-Sybil F4 (voter_reputation) + testigos (witness_observations).
//
// Fail-closed absoluto:
//   - target desconocido, draft, privado o programado a futuro -> 404.
//   - author_id interno NUNCA se expone aqui.
//   - sin DB (sitio estatico puro) -> 404 (degradacion silenciosa).
// Regla honesta: si certified === false NUNCA se etiqueta "Certificada"; solo
// se expone el conteo crudo (attestationCount) cuando es > 0.

import { withSecurityHeaders } from "../_shared/security-headers.js";
import { parseProvenanceTarget } from "../../src/lib/provenance-core.mjs";
import { isProvenanceTargetLive } from "../_shared/target-liveness.js";
import { computeCertificationForTarget } from "../_shared/certification-runtime.js";

function json(body, status = 200, extraHeaders = {}) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "public, max-age=60",
        ...extraHeaders,
      },
    })
  );
}

function notFound() {
  return withSecurityHeaders(
    new Response(JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    })
  );
}

export async function onRequestGet(context) {
  const { env = {}, request } = context;
  const url = new URL(request.url);
  const parsed = parseProvenanceTarget(url.searchParams.get("target") ?? "");
  if (!parsed) {
    return json({ error: "invalid_target", message: "target debe ser <type:key>, ej. publication:mi-post" }, 400, { "cache-control": "no-store" });
  }

  // Fail-closed: el target debe existir y ser publico/visible AHORA.
  if (!(await isProvenanceTargetLive(env, parsed))) return notFound();

  const cert = await computeCertificationForTarget(env, parsed.type, parsed.key);
  if (!cert) return notFound();

  const body = {
    target: { type: parsed.type, key: parsed.key },
    certified: cert.certified === true,
    scoreOutOf10: cert.scoreOutOf10,
    meanVal: cert.meanVal,
    wilsonScore: cert.wilsonScore,
    distinctIssuers: cert.distinctIssuers,
    attestationCount: cert.distinctIssuers,
    witnessCount: cert.witnessCount,
    totalReputationWeight: cert.totalReputationWeight,
    // Detalle de emisores solo cuando el badge aplica; si no, solo el conteo.
    attestations: cert.certified
      ? cert.attestations.map((a) => ({
          iss: a.iss,
          val: a.val,
          scoreOutOf10: a.scoreOutOf10,
          iat: a.iat,
          reputationWeight: a.weight,
          actorType: a.actorType,
          displayName: a.displayName,
        }))
      : [],
  };
  return json(body);
}
