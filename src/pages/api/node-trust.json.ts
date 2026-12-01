import { deriveNodeTrustTier } from "../../lib/node-certificate-core.mjs";
export function GET() {
  return new Response(JSON.stringify({ nodeTrust: { ...deriveNodeTrustTier(), subjectDid: null, trustedCertifierDids: [] } }), { headers: { "content-type": "application/json" } });
}
