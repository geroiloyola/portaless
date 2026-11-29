// Admin Federation peers API:
//   GET  /admin/api/federation/peers -> editor | admin
//   POST /admin/api/federation/peers -> admin only

import {
  discoverPeerIdentity,
  fetchAndVerifyPeerFeed,
  sanitizePlainText,
} from "../../../../src/lib/content-federation.ts";
import { canManageNodeAdmin, canPublishOrSchedule } from "../../../../src/lib/rbac.ts";
import { validatePublicHttpsUrl } from "../../../../src/lib/webmentions.ts";
import { createFederationStore } from "../../../_shared/federation-store.js";
import { readBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    }),
  );
}

export async function onRequestGet(context) {
  const { data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canPublishOrSchedule(user.role)) {
    return json(
      { error: "forbidden", message: "Se requiere rol 'editor' o 'admin' para ver nodos federados." },
      403,
    );
  }

  const store = await createFederationStore(env);
  if (!store) {
    return json({ error: "NOT_CONFIGURED", message: "Federación no configurada." }, 501);
  }

  try {
    const peers = await store.listPeers();
    return json(
      {
        peers,
        canManagePeers: canManageNodeAdmin(user.role),
      },
      200,
    );
  } finally {
    store.db?.close?.();
  }
}

export async function onRequestPost(context) {
  const { request, data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) {
    return json(
      { error: "forbidden", message: "Solo 'admin' puede añadir nodos federados." },
      403,
    );
  }

  let body;
  try {
    const raw = await readBodyLimited(request, 8192);
    body = raw ? JSON.parse(raw) : {};
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) return json({ error: "PAYLOAD_TOO_LARGE" }, 413);
    return json({ error: "INVALID_JSON" }, 400);
  }

  const parsedOrigin = validatePublicHttpsUrl(String(body.origin || ""));
  if (!parsedOrigin) {
    return json(
      { error: "INVALID_ORIGIN", message: "origin debe ser una URL https:// pública válida." },
      400,
    );
  }
  const origin = parsedOrigin.origin;
  const displayName = sanitizePlainText(body.displayName || parsedOrigin.hostname, 80);

  const store = await createFederationStore(env);
  if (!store) {
    return json({ error: "NOT_CONFIGURED", message: "Federación no configurada." }, 501);
  }

  const fetchImpl = typeof env.__federationFetch === "function" ? env.__federationFetch : fetch;

  try {
    const existing = await store.getPeerByOrigin(origin);
    if (existing) {
      return json({ error: "PEER_ALREADY_EXISTS", message: "Este nodo ya está en la lista." }, 409);
    }

    let did = typeof body.did === "string" ? body.did.trim() : "";
    let publicKeyB64 = typeof body.publicKey === "string" ? body.publicKey.trim() : "";

    if (!did || !publicKeyB64) {
      const discovered = await discoverPeerIdentity({ origin, fetchImpl });
      if (!discovered.ok) {
        return json({ error: discovered.code, message: discovered.message }, 422);
      }
      did = discovered.did;
      publicKeyB64 = discovered.publicKeyB64;
    }

    let peer = await store.createPeer({
      origin,
      did,
      publicKeyB64,
      displayName,
    });

    // Primera sincronización no bloqueante
    try {
      const syncRes = await fetchAndVerifyPeerFeed({
        origin: peer.origin,
        expectedDid: peer.did,
        expectedPublicKeyB64: peer.publicKeyB64,
        fetchImpl,
      });
      if (syncRes.ok) {
        peer = await store.replacePeerItems(peer, syncRes.items);
      } else {
        peer = await store.markPeerSyncError(peer.id, `${syncRes.code}: ${syncRes.message}`);
      }
    } catch (err) {
      peer = await store.markPeerSyncError(peer.id, err?.message || "SYNC_FAILED");
    }

    return json({ ok: true, peer }, 201);
  } finally {
    store.db?.close?.();
  }
}
