// Admin API (v22): registro y verificacion de actores de grupo.
//   GET  /admin/api/actors/verify -> lista actores con su estado de verificacion
//                                    y peso F4 persistido (voter_reputation).
//   POST /admin/api/actors/verify { did, orgHandle?, communityDid? }
//        -> verifica un actor `organizacion` (GitHub org, fail-closed) o la
//           membresia `comunidad` (members[] del did.json), persiste el
//           estado en `actors` y recalcula su peso F4 en `voter_reputation`.
//
// Fail-closed: si la red falla, verification queda 'pending' (nunca 'verified').
// Requiere rol admin (canManageNodeAdmin). Sin DB -> 501 NOT_CONFIGURED.

import { canManageNodeAdmin } from "../../../../src/lib/rbac.ts";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";
import { readJsonBodyLimited } from "../../../_shared/public-body.js";
import { allowPublicEgress, createBoundedPublicFetch } from "../../../_shared/public-egress.js";
import { createVoterReputationStore } from "../../../_shared/voter-reputation-store.js";
import { createOrgVerifier, createCommunityVerifier, didWebDocumentUrl } from "../../../../src/lib/actor-verification-core.mjs";

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    })
  );
}

function publicActorView(actor, reputation) {
  return {
    did: actor.did,
    type: actor.type,
    displayName: actor.displayName,
    verification: actor.verification ?? null,
    orgHandle: actor.org_handle ?? null,
    didDocUrl: actor.did_doc_url ?? null,
    verifiedAt: actor.verified_at ?? null,
    hasProof: Boolean(actor.verification_proof_json),
    reputationWeight: reputation?.reputationWeight ?? null,
    witnessCount: reputation?.witnessCount ?? null,
  };
}

export async function onRequestGet(context) {
  const { data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) return json({ error: "forbidden" }, 403);

  const store = await createVoterReputationStore(env);
  if (!store) return json({ error: "NOT_CONFIGURED", message: "Sin base de datos configurada." }, 501);
  try {
    const actors = await store.all("SELECT * FROM actors ORDER BY created_at DESC LIMIT 500", []);
    const reps = await store.listReputations(500);
    const repByDid = new Map(reps.map((r) => [r.did, r]));
    return json({ actors: actors.map((a) => publicActorView(a, repByDid.get(a.did))) });
  } catch (err) {
    return json({ error: "store_error", message: String(err?.message ?? err) }, 500);
  }
}

export async function onRequestPost(context) {
  const { request, data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) return json({ error: "forbidden" }, 403);

  const store = await createVoterReputationStore(env);
  if (!store) return json({ error: "NOT_CONFIGURED", message: "Sin base de datos configurada." }, 501);

  const body = await readJsonBodyLimited(request, 8 * 1024).catch(() => null);
  const did = typeof body?.did === "string" ? body.did.trim() : "";
  if (!did) return json({ error: "invalid_body", message: "Se requiere { did }." }, 400);

  const actor = await store.getActorRow(did);
  if (!actor) return json({ error: "actor_not_found", message: "El did no esta registrado en actors." }, 404);

  if (!(await allowPublicEgress(env, request, { action: "actor-verification" }))) {
    return json({ error: "egress_blocked", message: "La verificacion externa esta deshabilitada en este nodo." }, 403);
  }
  const fetchImpl = createBoundedPublicFetch(env, { timeoutMs: 5000 });

  let result;
  const orgHandle = typeof body?.orgHandle === "string" ? body.orgHandle : actor.org_handle;
  if (actor.type === "org" || (actor.type === "human" && orgHandle)) {
    if (!orgHandle) return json({ error: "invalid_body", message: "Falta orgHandle para verificar una organizacion." }, 400);
    result = await createOrgVerifier({ fetchImpl }).verifyOrgActor({ did, orgHandle });
  } else if (actor.type === "community" || body?.communityDid) {
    const communityDid = typeof body?.communityDid === "string" ? body.communityDid : did;
    result = await createCommunityVerifier({ fetchImpl }).verifyCommunityMember({
      communityDid,
      actorDid: did,
      membersJson: actor.members_json,
    });
  } else {
    return json({ error: "invalid_body", message: "Solo se verifican actores de tipo 'org' o 'community'." }, 400);
  }

  const verifiedAt = result.status === "verified" ? new Date().toISOString() : null;
  const didDocUrl = didWebDocumentUrl(did) ?? actor.did_doc_url ?? null;
  await store.setActorVerification(did, {
    verification: result.status,
    orgHandle: result.org ?? orgHandle ?? null,
    didDocUrl,
    verifiedAt,
    proof: result.proof ?? { reason: result.reason ?? null },
  });

  const nodeDid = await store.getNodeDid();
  const reputation = await store.recomputeForDid(did, { hasNodeKey: nodeDid === did });

  const updated = await store.getActorRow(did);
  return json({
    did,
    verification: result.status,
    reason: result.reason ?? null,
    org: result.org ?? null,
    actor: publicActorView(updated, reputation),
  });
}
