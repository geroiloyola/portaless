// Admin Plugins Trust & Signature Verification API:
//   GET  /admin/api/plugins/verify -> editor | admin
//   POST /admin/api/plugins/verify -> admin only (<= 128 KiB)

import {
  getTrustBadgeMeta,
  OFFICIAL_PLUGIN_SIGNING_DIDS,
  verifyPluginTrust,
} from "../../../../src/lib/plugin-trust.ts";
import { canManageNodeAdmin, canPublishOrSchedule } from "../../../../src/lib/rbac.ts";
import { readBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";

const MAX_VERIFY_BODY_BYTES = 128 * 1024;

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    })
  );
}

const KNOWN_ECOSYSTEM_PLUGINS = [
  {
    id: "@portaless/posse-syndicator",
    name: "POSSE Syndicator",
    source: "Integrado en el core",
    tier: "official",
  },
  {
    id: "@portaless/newsletter-plugin",
    name: "Newsletter Soberano",
    source: "Integrado en el core",
    tier: "official",
  },
  {
    id: "@portaless/commerce-plugin",
    name: "Commerce",
    source: "Integrado en el core",
    tier: "official",
  },
  {
    id: "portaless-plugin-forms",
    name: "Bandeja de Formularios (@portaless/plugin-forms)",
    source: "Plugin externo firmado (portaless-plugin-signature/v1)",
    tier: "official",
    publisherDid: "did:key:z6MkoLCsLN3TxQNZwP9jqJbws4fmnt93RNDqiCy22Vn93jtW", // gitleaks:allow
  },
];

export async function onRequestGet(context) {
  const { data } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canPublishOrSchedule(user.role)) {
    return json(
      { error: "forbidden", message: "Se requiere rol 'editor' o 'admin' para consultar el registro de confianza de plugins." },
      403
    );
  }

  const tiers = ["official", "certified", "verified", "community", "invalid"].map((tier) => ({
    tier,
    ...getTrustBadgeMeta(tier),
  }));

  const plugins = KNOWN_ECOSYSTEM_PLUGINS.map((plugin) => ({
    ...plugin,
    badge: getTrustBadgeMeta(plugin.tier),
  }));

  return json(
    {
      officialDids: [...OFFICIAL_PLUGIN_SIGNING_DIDS],
      tiers,
      plugins,
      canVerifyExternal: canManageNodeAdmin(user.role),
    },
    200
  );
}

export async function onRequestPost(context) {
  const { request, data } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) {
    return json(
      { error: "forbidden", message: "Solo 'admin' puede verificar bundles o firmas externas." },
      403
    );
  }

  let rawBody;
  try {
    rawBody = await readBodyLimited(request, MAX_VERIFY_BODY_BYTES);
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) {
      return json({ error: "payload_too_large", message: "El payload supera el límite de 128 KiB." }, 413);
    }
    return json({ error: "bad_request" }, 400);
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return json({ error: "invalid_json", message: "El cuerpo debe ser JSON válido." }, 400);
  }

  if (!payload || typeof payload !== "object" || !payload.manifest || typeof payload.manifest !== "object") {
    return json({ error: "missing_manifest", message: "Se requiere un objeto 'manifest' válido." }, 400);
  }

  const result = await verifyPluginTrust({
    manifest: payload.manifest,
    signatureEnvelope: payload.signatureEnvelope ?? null,
    fileContents:
      payload.fileContents && typeof payload.fileContents === "object"
        ? payload.fileContents
        : undefined,
  });

  const badge = getTrustBadgeMeta(result.effectiveTier);
  return json({ ok: result.valid, result, badge }, 200);
}
