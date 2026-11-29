// Admin/Editor Federation sync endpoint:
//   POST /admin/api/federation/sync -> verifies remote Ed25519 feeds fail-closed

import { fetchAndVerifyPeerFeed } from "../../../../src/lib/content-federation.ts";
import { canPublishOrSchedule } from "../../../../src/lib/rbac.ts";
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

export async function onRequestPost(context) {
  const { request, data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canPublishOrSchedule(user.role)) {
    return json(
      { error: "forbidden", message: "Se requiere rol 'editor' o 'admin' para sincronizar nodos." },
      403,
    );
  }

  let body = {};
  try {
    const raw = await readBodyLimited(request, 4096);
    if (raw) body = JSON.parse(raw);
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) return json({ error: "PAYLOAD_TOO_LARGE" }, 413);
    return json({ error: "INVALID_JSON" }, 400);
  }

  const store = await createFederationStore(env);
  if (!store) return json({ error: "NOT_CONFIGURED" }, 501);

  const fetchImpl = typeof env.__federationFetch === "function" ? env.__federationFetch : fetch;

  try {
    const targetPeerId = typeof body.peerId === "string" ? body.peerId.trim() : "";
    let peersToSync = [];
    if (targetPeerId) {
      const p = await store.getPeerById(targetPeerId);
      if (!p) return json({ error: "NOT_FOUND" }, 404);
      peersToSync = [p];
    } else {
      const all = await store.listPeers();
      peersToSync = all.filter((p) => p.status === "active");
    }

    const results = [];
    for (const peer of peersToSync) {
      const syncRes = await fetchAndVerifyPeerFeed({
        origin: peer.origin,
        expectedDid: peer.did,
        expectedPublicKeyB64: peer.publicKeyB64,
        fetchImpl,
      });
      if (syncRes.ok) {
        const updated = await store.replacePeerItems(peer, syncRes.items);
        results.push({
          peerId: peer.id,
          origin: peer.origin,
          ok: true,
          itemCount: updated?.itemCount ?? syncRes.items.length,
        });
      } else {
        await store.markPeerSyncError(peer.id, `${syncRes.code}: ${syncRes.message}`);
        results.push({
          peerId: peer.id,
          origin: peer.origin,
          ok: false,
          code: syncRes.code,
          message: syncRes.message,
        });
      }
    }

    return json({ ok: true, results }, 200);
  } finally {
    store.db?.close?.();
  }
}
