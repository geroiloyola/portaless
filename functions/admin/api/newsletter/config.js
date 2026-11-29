// Admin-only Newsletter provider configuration API:
//   GET /admin/api/newsletter/config -> safe config summary (never returns apiKey)
//   PUT /admin/api/newsletter/config -> validate + encrypt apiKey + save config

import { validateNewsletterConfigInput } from "../../../../src/lib/newsletter.ts";
import { canManageNodeAdmin, resolveUserId } from "../../../../src/lib/rbac.ts";
import {
  getNewsletterProviderConfig,
  saveNewsletterProviderConfig,
} from "../../../_shared/newsletter-store.js";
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

function toSafeConfig(cfg) {
  if (!cfg) {
    return {
      configured: false,
      provider: "",
      fromEmail: "",
      fromName: "",
      endpointUrl: "",
      hasApiKey: false,
      updatedAt: null,
    };
  }
  return {
    configured: Boolean(cfg.provider && cfg.fromEmail && (cfg.provider === "webhook" || cfg.hasApiKey)),
    provider: cfg.provider || "",
    fromEmail: cfg.fromEmail || "",
    fromName: cfg.fromName || "",
    endpointUrl: cfg.endpointUrl || "",
    hasApiKey: Boolean(cfg.hasApiKey),
    updatedAt: cfg.updatedAt || null,
  };
}

export async function onRequestGet(context) {
  const { data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) {
    return json(
      { error: "forbidden", message: "Se requiere rol 'admin' para ver la configuración del newsletter." },
      403,
    );
  }

  try {
    const cfg = await getNewsletterProviderConfig(env);
    return json(toSafeConfig(cfg), 200);
  } catch (err) {
    return json({ error: "CONFIG_ERROR", message: err?.message || "Error leyendo configuración." }, 500);
  }
}

export async function onRequestPut(context) {
  const { request, data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) {
    return json(
      { error: "forbidden", message: "Se requiere rol 'admin' para configurar el proveedor de newsletter." },
      403,
    );
  }

  let body;
  try {
    const raw = await readBodyLimited(request, 16384);
    body = raw ? JSON.parse(raw) : {};
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) {
      return json({ error: "PAYLOAD_TOO_LARGE" }, 413);
    }
    return json({ error: "INVALID_JSON", message: "JSON inválido." }, 400);
  }

  let existing = null;
  try {
    existing = await getNewsletterProviderConfig(env);
  } catch {
    existing = null;
  }

  const sameProvider = existing && existing.provider === body.provider;
  const hasExistingKey = Boolean(sameProvider && existing?.hasApiKey);
  const validation = validateNewsletterConfigInput(body, {
    requireApiKey: !hasExistingKey,
  });

  if (!validation.ok) {
    return json({ error: "INVALID_INPUT", message: validation.error }, 400);
  }

  try {
    const actor = resolveUserId(user) || "admin";
    await saveNewsletterProviderConfig(
      env,
      {
        ...validation.config,
        preserveExistingApiKey: sameProvider,
      },
      actor,
    );
    const saved = await getNewsletterProviderConfig(env);
    return json({ ok: true, config: toSafeConfig(saved) }, 200);
  } catch (err) {
    return json({ error: "SAVE_FAILED", message: err?.message || "No se pudo guardar la configuración." }, 500);
  }
}
