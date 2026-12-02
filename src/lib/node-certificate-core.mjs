// Offline, isomorphic node certificates. No workspace/npm imports or network.
import { canonicalJson, encodeBase64Url, verifyEd25519Signature, didKeyToRawEd25519, OFFICIAL_PLUGIN_SIGNING_DIDS } from "./ed25519-signing-core.mjs";

export const NODE_CERTIFICATE_SCHEMA = "portaless.node-certificate.v1";
export const NODE_CERTIFICATE_DISCLAIMER = "Certifies process and key custody at the audit date, not every future event. Not a truth guarantee.";
export const NODE_WITNESS_THRESHOLD = 3;
const FIELDS = ["schema", "certId", "subjectDid", "issuerDid", "issuerName", "tier", "scope", "issuedAt", "expiresAt", "auditScopeDisclaimer"];
const DID = /^did:(?:key|web|apw):[A-Za-z0-9._:%-]+$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const utc = (s) => typeof s === "string" && UTC.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 19) === s.slice(0, 19);

export function nodeCertificatePayload(cert) {
  return Object.fromEntries(FIELDS.map((field) => [field, cert[field]]));
}
export function validateNodeCertificate(cert) {
  if (!cert || typeof cert !== "object" || Array.isArray(cert)) return "invalid_certificate";
  if (Object.keys(cert).some((key) => ![...FIELDS, "signature"].includes(key))) return "unexpected_field";
  if (cert.schema !== NODE_CERTIFICATE_SCHEMA) return "invalid_schema";
  if (typeof cert.certId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(cert.certId)) return "invalid_cert_id";
  if (typeof cert.subjectDid !== "string" || cert.subjectDid.length > 512 || !DID.test(cert.subjectDid)) return "invalid_subject_did";
  try { didKeyToRawEd25519(cert.issuerDid); } catch { return "invalid_issuer_did"; }
  if (typeof cert.issuerName !== "string" || !cert.issuerName.trim() || cert.issuerName.length > 160 || /[\u0000-\u001f<>]/.test(cert.issuerName)) return "invalid_issuer_name";
  if (!["certified", "official"].includes(cert.tier)) return "invalid_tier";
  if (!Array.isArray(cert.scope) || !cert.scope.length || cert.scope.length > 16 || cert.scope.some((s) => typeof s !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(s)) || new Set(cert.scope).size !== cert.scope.length) return "invalid_scope";
  if (!utc(cert.issuedAt) || !utc(cert.expiresAt) || Date.parse(cert.expiresAt) <= Date.parse(cert.issuedAt)) return "invalid_dates";
  // Fixed honest disclaimer: an accredited issuer cannot sign a stronger claim.
  if (cert.auditScopeDisclaimer !== NODE_CERTIFICATE_DISCLAIMER) return "invalid_audit_disclaimer";
  return null;
}

export async function signNodeCertificate(certPayload, issuerPrivateKey) {
  const cert = nodeCertificatePayload(certPayload);
  const reason = validateNodeCertificate(cert);
  if (reason) throw new Error(reason);
  const bytes = new TextEncoder().encode(canonicalJson(cert));
  const key = issuerPrivateKey?.kty
    ? await crypto.subtle.importKey("jwk", issuerPrivateKey, { name: "Ed25519" }, false, ["sign"])
    : issuerPrivateKey;
  const signature = encodeBase64Url(await (typeof key?.signBytes === "function" ? key.signBytes(bytes) : crypto.subtle.sign("Ed25519", key, bytes)));
  if (!(await verifyEd25519Signature(cert.issuerDid, bytes, signature))) throw new Error("issuer_key_mismatch");
  return { ...cert, signature };
}

export async function verifyNodeCertificate(cert, { trustedCertifierDids = [], subjectDid, expectedSubjectDid, now = Date.now() } = {}) {
  const fail = (reason) => ({ valid: false, reason });
  const reason = validateNodeCertificate(cert);
  if (reason) return fail(reason);
  const expected = subjectDid ?? expectedSubjectDid;
  if (expected && cert.subjectDid !== expected) return fail("subject_mismatch");
  const time = now instanceof Date ? now.getTime() : typeof now === "string" ? Date.parse(now) : now;
  if (!Number.isFinite(time)) return fail("invalid_now");
  if (Date.parse(cert.issuedAt) > time) return fail("not_yet_valid");
  if (Date.parse(cert.expiresAt) <= time) return fail("expired");
  const official = OFFICIAL_PLUGIN_SIGNING_DIDS.includes(cert.issuerDid);
  if (cert.tier === "official" && !official) return fail("unofficial_issuer");
  if (!official && !trustedCertifierDids.includes(cert.issuerDid)) return fail("unaccredited_issuer");
  if (typeof cert.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(cert.signature)) return fail("invalid_signature");
  try {
    if (!(await verifyEd25519Signature(cert.issuerDid, new TextEncoder().encode(canonicalJson(nodeCertificatePayload(cert))), cert.signature))) return fail("invalid_signature");
  } catch { return fail("invalid_signature"); }
  return { valid: true, certificate: cert };
}

// Only verification results from verifyNodeCertificate belong in validCertificates.
export function deriveNodeTrustTier({ hasDid = false, witnessCount = 0, validCertificates = [] } = {}) {
  const count = Number.isSafeInteger(witnessCount) && witnessCount > 0 ? witnessCount : 0;
  const certificates = hasDid ? validCertificates.filter((result) => result?.valid === true).map((result) => result.certificate).filter(Boolean) : [];
  const tier = certificates.some((cert) => cert.tier === "official" && OFFICIAL_PLUGIN_SIGNING_DIDS.includes(cert.issuerDid)) ? "official"
    : certificates.length ? "certified" : hasDid && count >= NODE_WITNESS_THRESHOLD ? "verified" : "community";
  return { tier, hasDid: Boolean(hasDid), certificates, witnessCount: count, disclaimer: NODE_CERTIFICATE_DISCLAIMER };
}
