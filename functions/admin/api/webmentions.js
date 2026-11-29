// Admin/Editor Webmentions inbox API:
//   GET /admin/api/webmentions?status=pending|approved|rejected|spam

import { canManageNodeAdmin, canPublishOrSchedule } from "../../../src/lib/rbac.ts";
import { withSecurityHeaders } from "../../_shared/security-headers.js";
import { createWebmentionsStore } from "../../_shared/webmentions-store.js";

const VALID_STATUSES = new Set(["pending", "approved", "rejected", "spam"]);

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
  const { request, data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canPublishOrSchedule(user.role)) {
    return json(
      { error: "forbidden", message: "Se requiere rol 'editor' o 'admin' para moderar webmentions." },
      403,
    );
  }

  const url = new URL(request.url);
  const rawStatus = (url.searchParams.get("status") || "").trim().toLowerCase();
  if (rawStatus && !VALID_STATUSES.has(rawStatus)) {
    return json({ error: "INVALID_STATUS", message: "Estado inválido." }, 400);
  }

  const store = await createWebmentionsStore(env);
  if (!store) {
    return json({ error: "NOT_CONFIGURED", message: "Almacenamiento de webmentions no configurado." }, 501);
  }

  try {
    const [items, counts] = await Promise.all([
      store.listAll(rawStatus),
      store.getCounts(),
    ]);
    return json(
      {
        items,
        counts,
        canDelete: canManageNodeAdmin(user.role),
      },
      200,
    );
  } finally {
    store.db?.close?.();
  }
}
