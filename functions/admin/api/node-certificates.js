import { readNodeTrust, readNodeCertificateConfig, saveNodeCertificateConfig } from "../../_shared/node-certificates.js";
import { readBodyLimited } from "../../_shared/read-body-limited.js";
import { verifyNodeCertificate } from "../../../src/lib/node-certificate-core.mjs";
import { didKeyToRawEd25519 } from "../../../src/lib/ed25519-signing-core.mjs";
import { withSecurityHeaders } from "../../_shared/security-headers.js";
const json = (body, status = 200) => withSecurityHeaders(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } }));
function denied(data) { return !data?.user ? json({ error: "unauthenticated" }, 401) : data.user.role !== "admin" ? json({ error: "forbidden" }, 403) : null; }
export async function onRequestGet({ env, data }) {
  const refusal = denied(data); if (refusal) return refusal;
  return json({ config: await readNodeCertificateConfig(env), nodeTrust: await readNodeTrust(env) });
}
export async function onRequestPut({ env, data, request }) {
  const refusal = denied(data); if (refusal) return refusal;
  let config;
  try { config = JSON.parse(await readBodyLimited(request, 128 * 1024)); } catch { return json({ error: "invalid_body" }, 400); }
  if (!Array.isArray(config?.trustedCertifierDids) || config.trustedCertifierDids.length > 64 || !Array.isArray(config?.certificates) || config.certificates.length > 32) return json({ error: "invalid_config" }, 400);
  try { for (const did of config.trustedCertifierDids) didKeyToRawEd25519(did); } catch { return json({ error: "invalid_certifier_did" }, 400); }
  const nodeTrust = await readNodeTrust(env);
  if (!nodeTrust.subjectDid) return json({ error: "node_identity_required" }, 409);
  for (const certificate of config.certificates) {
    const result = await verifyNodeCertificate(certificate, { trustedCertifierDids: config.trustedCertifierDids, subjectDid: nodeTrust.subjectDid });
    if (!result.valid) return json({ error: "invalid_certificate", reason: result.reason }, 400);
  }
  const clean = { trustedCertifierDids: [...new Set(config.trustedCertifierDids)], certificates: config.certificates };
  try { await saveNodeCertificateConfig(env, clean, nodeTrust.subjectDid); }
  catch { return json({ error: "certificate_configuration_not_applied" }, 503); }
  return json({ nodeTrust: await readNodeTrust(env) });
}
