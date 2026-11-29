// Admin/Editor Newsletter subscribers API:
//   GET /admin/api/newsletter/subscribers -> counts + deliveries + subscribers
//   (admin sees full emails; editor sees counts & masked emails)

import { canManageNodeAdmin, canPublishOrSchedule } from "../../../../src/lib/rbac.ts";
import { createNewsletterStore } from "../../../_shared/newsletter-store.js";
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

function maskEmail(email) {
  const [local, domain] = String(email || "").split("@");
  if (!domain) return "***";
  const prefix = local.slice(0, 2);
  return `${prefix}***@${domain}`;
}

export async function onRequestGet(context) {
  const { data, env = {} } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canPublishOrSchedule(user.role)) {
    return json(
      { error: "forbidden", message: "Se requiere rol 'editor' o 'admin' para consultar el newsletter." },
      403,
    );
  }

  const isAdmin = canManageNodeAdmin(user.role);
  const store = createNewsletterStore(env);
  const [counts, rawSubscribers, deliveries] = await Promise.all([
    store.getCounts(),
    store.listSubscribers(),
    store.listDeliveries(30),
  ]);

  const subscribers = rawSubscribers.map((sub) => ({
    id: sub.id,
    email: isAdmin ? sub.email : maskEmail(sub.email),
    masked: !isAdmin,
    status: sub.status,
    createdAt: sub.createdAt,
    confirmedAt: sub.confirmedAt,
    unsubscribedAt: sub.unsubscribedAt,
  }));

  return json(
    {
      counts,
      subscribers,
      deliveries,
      canManageConfig: isAdmin,
      canDeleteSubscribers: isAdmin,
    },
    200,
  );
}
