// Authenticated current-user identity endpoint: GET /admin/api/me
// Returns only { id, role } (never secrets or password hashes).

import { isValidRole, resolveUserId } from "../../../src/lib/rbac.ts";
import { withSecurityHeaders } from "../../_shared/security-headers.js";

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

export async function onRequestGet(context) {
  const user = context?.data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!isValidRole(user.role)) return json({ error: "forbidden" }, 403);
  return json(
    {
      id: resolveUserId(user),
      role: user.role,
    },
    200
  );
}
