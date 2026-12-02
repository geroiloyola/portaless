import { readNodeTrust } from "../_shared/node-certificates.js";
import { withSecurityHeaders } from "../_shared/security-headers.js";
export async function onRequestGet({ env = {} }) {
  try {
    return withSecurityHeaders(new Response(JSON.stringify({ nodeTrust: await readNodeTrust(env) }), { headers: { "content-type": "application/json", "cache-control": "no-store" } }));
  } catch {
    return withSecurityHeaders(new Response(JSON.stringify({ error: "node_trust_unavailable" }), { status: 503, headers: { "content-type": "application/json", "cache-control": "no-store" } }));
  }
}
