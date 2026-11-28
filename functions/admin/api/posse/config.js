// Admin POSSE config endpoint:
//   GET /admin/api/posse/config -> public metadata only (never secrets!)
//   PUT /admin/api/posse/config -> admin-only encrypted credential update/clear with SSRF guard

import { canManageNodeAdmin, canReadAdmin } from "../../../../src/lib/rbac.ts";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";
import { readBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import { validatePublicHttpsOrigin } from "../../../_shared/posse-client.js";
import { getPublicPosseConfig, savePosseProviderConfig } from "../../../_shared/posse-store.js";

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    })
  );
}

export async function onRequestGet(context) {
  const { data, env } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canReadAdmin(user.role)) {
    return json({ error: "forbidden" }, 403);
  }

  const config = await getPublicPosseConfig(env);
  return json(config, 200);
}

export async function onRequestPut(context) {
  const { request, data, env } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) {
    return json({ error: "forbidden", message: "Se requiere rol 'admin' para configurar POSSE." }, 403);
  }

  let body;
  try {
    body = JSON.parse(await readBodyLimited(request, 16 * 1024));
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) return json({ error: "request_too_large" }, 413);
    return json({ error: "invalid_json_body" }, 400);
  }

  const actor = user.username ?? user.email ?? "admin";

  try {
    if (body?.atproto !== undefined) {
      if (body.atproto === null || body.atproto.clear === true) {
        await savePosseProviderConfig(env, "atproto", null, actor);
      } else {
        const pdsOrigin = validatePublicHttpsOrigin(body.atproto.pdsUrl || "https://bsky.social");
        if (!pdsOrigin) {
          return json({ error: "invalid_origin", message: "URL de PDS AT Protocol inválida (requiere https:// público)." }, 400);
        }
        const identifier = typeof body.atproto.identifier === "string" ? body.atproto.identifier.trim() : "";
        const appPassword = typeof body.atproto.appPassword === "string" ? body.atproto.appPassword.trim() : "";
        if (!identifier || !appPassword) {
          return json({ error: "validation_error", message: "identifier y appPassword son obligatorios para Bluesky." }, 400);
        }
        await savePosseProviderConfig(env, "atproto", { pdsUrl: pdsOrigin, identifier, appPassword }, actor);
      }
    }

    if (body?.mastodon !== undefined) {
      if (body.mastodon === null || body.mastodon.clear === true) {
        await savePosseProviderConfig(env, "mastodon", null, actor);
      } else {
        const instanceOrigin = validatePublicHttpsOrigin(body.mastodon.instanceUrl);
        if (!instanceOrigin) {
          return json({ error: "invalid_origin", message: "URL de instancia Mastodon inválida (requiere https:// público)." }, 400);
        }
        const accessToken = typeof body.mastodon.accessToken === "string" ? body.mastodon.accessToken.trim() : "";
        if (!accessToken) {
          return json({ error: "validation_error", message: "accessToken es obligatorio para Mastodon." }, 400);
        }
        await savePosseProviderConfig(env, "mastodon", { instanceUrl: instanceOrigin, accessToken }, actor);
      }
    }
  } catch (err) {
    if (err?.code === "encryption_key_missing") {
      return json({ error: "encryption_key_missing", message: err.message }, 501);
    }
    throw err;
  }

  const config = await getPublicPosseConfig(env);
  return json({ ok: true, ...config }, 200);
}
