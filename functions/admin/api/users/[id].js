// Admin-only User item API:
//   PATCH / PUT /admin/api/users/:id -> update role and/or password, revoke sessions, protect last admin
//   DELETE      /admin/api/users/:id -> revoke sessions and delete user, protect self & last admin

import { canManageNodeAdmin, isValidRole, resolveUserId } from "../../../../src/lib/rbac.ts";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";
import { readBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import { createAdminUsersStore } from "../../../_shared/users-store.js";
import { normalizeUsername } from "../users.js";

const MIN_PASSWORD_LEN = 12;
const MAX_PASSWORD_LEN = 256;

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

function parseTargetId(params) {
  const raw = typeof params?.id === "string" ? decodeURIComponent(params.id) : "";
  return normalizeUsername(raw);
}

async function handleUpdate(context) {
  const { request, data, env = {}, params } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) {
    return json({ error: "forbidden", message: "Se requiere rol 'admin' para modificar usuarios." }, 403);
  }

  const targetId = parseTargetId(params);
  if (!targetId) return json({ error: "invalid_user_id" }, 400);

  let body;
  try {
    body = JSON.parse(await readBodyLimited(request, 8 * 1024));
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) return json({ error: "request_too_large" }, 413);
    return json({ error: "invalid_json_body" }, 400);
  }

  const hasRole = body?.role !== undefined;
  const hasPassword = body?.password !== undefined && body.password !== "";
  if (!hasRole && !hasPassword) {
    return json({ error: "validation_error", message: "Debes indicar role y/o password." }, 400);
  }

  if (hasRole && !isValidRole(body.role)) {
    return json(
      { error: "invalid_role", message: "role debe ser 'viewer', 'author', 'editor' o 'admin'." },
      400
    );
  }

  if (hasPassword) {
    const pw = typeof body.password === "string" ? body.password : "";
    if (pw.length < MIN_PASSWORD_LEN || pw.length > MAX_PASSWORD_LEN) {
      return json(
        {
          error: "weak_password",
          message: `La contraseña debe tener entre ${MIN_PASSWORD_LEN} y ${MAX_PASSWORD_LEN} caracteres.`,
        },
        400
      );
    }
  }

  const store = await createAdminUsersStore(env);
  if (!store) {
    return json({ error: "NOT_CONFIGURED", message: "El almacenamiento de usuarios no está configurado." }, 501);
  }

  try {
    const res = await store.updateUser(targetId, {
      ...(hasRole ? { role: body.role } : {}),
      ...(hasPassword ? { password: body.password } : {}),
    });
    if (!res.ok) {
      return json({ error: res.error, message: res.message }, res.status);
    }
    return json({ ok: true, user: res.user }, 200);
  } finally {
    store.db?.close?.();
  }
}

export async function onRequestPatch(context) {
  return handleUpdate(context);
}

export async function onRequestPut(context) {
  return handleUpdate(context);
}

export async function onRequestDelete(context) {
  const { data, env = {}, params } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) {
    return json({ error: "forbidden", message: "Se requiere rol 'admin' para eliminar usuarios." }, 403);
  }

  const targetId = parseTargetId(params);
  if (!targetId) return json({ error: "invalid_user_id" }, 400);

  const store = await createAdminUsersStore(env);
  if (!store) {
    return json({ error: "NOT_CONFIGURED", message: "El almacenamiento de usuarios no está configurado." }, 501);
  }

  try {
    const actorId = resolveUserId(user);
    const res = await store.deleteUser(targetId, actorId);
    if (!res.ok) {
      return json({ error: res.error, message: res.message }, res.status);
    }
    return json({ ok: true, removed: true }, 200);
  } finally {
    store.db?.close?.();
  }
}
