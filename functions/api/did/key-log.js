// GET /api/did/key-log -- Key Event Log publico de did:apw (v0.14.0, Fase R3).
//
// Devuelve el log append-only del nodo (inception / rotation / revocation) y
// el estado efectivo verificado. Solo se sirve el DID de ESTE nodo: un `?did=`
// distinto responde 404 (el nodo no es un indexador de logs ajenos).
//
// Publico y sin firma: es material de verificacion (claves publicas, hashes y
// firmas), nunca material privado. Sin identidad o sin log responde 404 para
// que un resolver no confunda "no hay historial" con "historial vacio valido".

import { createSiteIdentityStore } from "@portaless/trust-storage-adapters";
import { loadDidKeyLog, readDidKeyState } from "../../_shared/did-key-log.js";
import { withSecurityHeaders } from "../../_shared/security-headers.js";

const SITE_ID = "default";

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "access-control-allow-origin": "*",
      },
    })
  );
}

export async function onRequestGet(context) {
  const { request, env = {} } = context;
  const requested = new URL(request.url).searchParams.get("did");

  let identity = null;
  try {
    const store = await createSiteIdentityStore(env);
    identity = await store.get(SITE_ID);
  } catch {
    identity = null;
  }
  if (!identity?.did) return json({ error: "site_identity_not_found" }, 404);
  if (requested && requested !== identity.did) return json({ error: "did_not_found" }, 404);

  const events = await loadDidKeyLog(env, identity.did);
  if (!events || events.length === 0) return json({ error: "key_log_not_found" }, 404);
  const state = await readDidKeyState(env, identity.did);
  if (!state || !state.valid) {
    return json({ error: "key_log_invalid", reason: state?.reason ?? "unverifiable" }, 409);
  }

  return json({
    schema: "apw-did-key-log/v1",
    did: identity.did,
    historyLength: state.historyLength,
    lastEventHash: state.lastEventHash,
    activeKeys: state.activeKeys,
    revokedKeys: state.revokedKeys,
    events,
  });
}
