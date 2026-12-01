import { createSiteIdentityStore, recordInSiteHistory } from "@portaless/trust-storage-adapters";
import { createSiteSettingsStore } from "./site-settings.js";
import { openSqlite } from "@portaless/sqlite-driver";
import { resolveNodeSigner } from "./provenance-signer.js";
import { canonicalJson, encodeBase64Url } from "../../src/lib/ed25519-signing-core.mjs";
import { verifyNodeCertificate, deriveNodeTrustTier } from "../../src/lib/node-certificate-core.mjs";
import { emitActivity } from "@portaless/dashboard/activity";

export async function readNodeCertificateConfig(env) {
  const store = await createSiteSettingsStore(env);
  if (!store) return { trustedCertifierDids: [], certificates: [] };
  try {
    const value = JSON.parse((await store.get("node_certificate_config"))?.value || "{}");
    return { trustedCertifierDids: Array.isArray(value.trustedCertifierDids) ? value.trustedCertifierDids.slice(0, 64) : [], certificates: Array.isArray(value.certificates) ? value.certificates.slice(0, 32) : [] };
  } finally { store.db?.close?.(); }
}
export async function readNodeTrust(env = {}, now = Date.now()) {
  if (!env.DB && !env.PORTALESS_SQLITE_PATH) return { ...deriveNodeTrustTier(), subjectDid: null, trustedCertifierDids: [] };
  let identityStore;
  try {
    identityStore = await createSiteIdentityStore(env);
    const identity = await identityStore.get("default");
    if (!identity) return { ...deriveNodeTrustTier(), subjectDid: null, trustedCertifierDids: [] };
    const config = await readNodeCertificateConfig(env);
    const results = await Promise.all(config.certificates.map((cert) => verifyNodeCertificate(cert, { trustedCertifierDids: config.trustedCertifierDids, subjectDid: identity.did, now })));
    let witnessCount = 0;
    const sql = "SELECT COUNT(DISTINCT witness_did) AS n FROM witness_observations WHERE subject_did = ? AND witness_did != ? AND observed_seq > 0";
    try {
      if (env.DB) witnessCount = Number((await env.DB.prepare(sql).bind(identity.did, identity.did).all()).results?.[0]?.n || 0);
      else {
        const db = await openSqlite(env.PORTALESS_SQLITE_PATH);
        try { witnessCount = Number(db.prepare(sql).get(identity.did, identity.did)?.n || 0); } finally { db.close(); }
      }
    } catch { /* No verified observations is not evidence of a verified node. */ }
    return { ...deriveNodeTrustTier({ hasDid: true, witnessCount, validCertificates: results }), subjectDid: identity.did, trustedCertifierDids: config.trustedCertifierDids };
  } catch {
    // Missing/failed identity storage cannot grant a tier or disrupt content.
    return { ...deriveNodeTrustTier(), subjectDid: null, trustedCertifierDids: [], status: "unavailable" };
  } finally { identityStore?.db?.close?.(); }
}

export async function saveNodeCertificateConfig(env, config, subjectDid) {
  // Audit the owner's accreditation policy and imported certificates under the
  // node's key before activating them. No new table or opaque unsigned claims.
  const signer = await resolveNodeSigner(env);
  if (!signer) throw new Error("node_signer_unavailable");
  const body = { iss: signer.siteDid, sub: subjectDid, kind: "node_certificate_config", ...config, iat: Math.floor(Date.now() / 1000) };
  const encoder = new TextEncoder();
  const input = `${encodeBase64Url(encoder.encode(canonicalJson({ alg: "Ed25519", typ: "JWS", kid: signer.did })))}.${encodeBase64Url(encoder.encode(canonicalJson(body)))}`;
  const jws = `${input}.${encodeBase64Url(await signer.signBytes(encoder.encode(input)))}`;
  const history = await recordInSiteHistory(env, subjectDid, jws);
  if (!history?.logged) throw new Error("certificate_audit_log_unavailable");
  const store = await createSiteSettingsStore(env);
  if (!store) throw new Error("storage_not_configured");
  try { await store.set("node_certificate_config", JSON.stringify(config)); }
  finally { store.db?.close?.(); }
  try { await emitActivity(env, { kind: "node_certificate_config", actor: "node", subject: subjectDid, detail: `${config.certificates.length} certificates; ${config.trustedCertifierDids.length} accredited issuer DIDs` }); }
  catch { /* The authoritative signed history was already persisted. */ }
}
