// Admin-only Users API:
//   GET  /admin/api/users -> list users (safe fields only, ordered by created_at ASC)
//   POST /admin/api/users -> create user with scrypt hash and validated role

import { canManageNodeAdmin, isValidRole, resolveUserId } from "../../../src/lib/rbac.ts";
import { withSecurityHeaders } from "../../_shared/security-headers.js";
import { readBodyLimited, RequestBodyTooLargeError } from "../../_shared/read-body-limited.js";
import { createAdminUsersStore, USER_ALREADY_EXISTS } from "../../_shared/users-store.js";

const USERNAME_RE = /^[a-z0-9][a-z0-9._@+-]{1,95}$/;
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

export function normalizeUsername(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  return USERNAME_RE.test(trimmed) ? trimmed : null;
}

export async function onRequestGet(context) {
  const { data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) {
    return json({ error: "forbidden", message: "Se requiere rol 'admin' para listar usuarios." }, 403);
  }

  const store = await createAdminUsersStore(env);
  if (!store) {
    return json({ error: "NOT_CONFIGURED", message: "El almacenamiento de usuarios no está configurado." }, 501);
  }

  try {
    const actorId = resolveUserId(user);
    const list = await store.listUsers();
    const users = list.map((u) => ({
      ...u,
      isSelf: Boolean(actorId && u.username === actorId),
    }));
    return json({ users }, 200);
  } finally {
    store.db?.close?.();
  }
}

export async function onRequestPost(context) {
  const { request, data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) {
    return json({ error: "forbidden", message: "Se requiere rol 'admin' para crear usuarios." }, 403);
  }

  let body;
  try {
    body = JSON.parse(await readBodyLimited(request, 8 * 1024));
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) return json({ error: "request_too_large" }, 413);
    return json({ error: "invalid_json_body" }, 400);
  }

  const username = normalizeUsername(body?.username ?? body?.email);
  if (!username) {
    return json(
      {
        error: "invalid_username",
        message: "El identificador/email debe tener entre 2 y 96 caracteres válidos (a-z, 0-9, . _ @ + -).",
      },
      400
    );
  }

  const role = body?.role;
  if (!isValidRole(role)) {
    return json(
      { error: "invalid_role", message: "role debe ser 'viewer', 'author', 'editor' o 'admin'." },
      400
    );
  }

  const password = typeof body?.password === "string" ? body.password : "";
  if (password.length < MIN_PASSWORD_LEN || password.length > MAX_PASSWORD_LEN) {
    return json(
      {
        error: "weak_password",
        message: `La contraseña debe tener entre ${MIN_PASSWORD_LEN} y ${MAX_PASSWORD_LEN} caracteres.`,
      },
      400
    );
  }

  const email =
    typeof body?.email === "string" && body.email.includes("@")
      ? body.email.trim().toLowerCase()
      : username.includes("@")
        ? username
        : null;

  const store = await createAdminUsersStore(env);
  if (!store) {
    return json({ error: "NOT_CONFIGURED", message: "El almacenamiento de usuarios no está configurado." }, 501);
  }

  try {
    const created = await store.createUser({ username, password, role, email });
    return json({ ok: true, user: created }, 201);
  } catch (err) {
    if (err?.message === USER_ALREADY_EXISTS) {
      return json(
        { error: "user_already_exists", message: `El usuario '${username}' ya existe.` },
        409
      );
    }
    throw err;
  } finally {
    store.db?.close?.();
  }
}
