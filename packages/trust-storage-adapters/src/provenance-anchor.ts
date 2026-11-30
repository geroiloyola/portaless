// Anclaje v21: cuando el nodo registra un evento de provenance, incluye el
// provenance_head en el resumen atestiguado (site_attestation_log) si la tabla
// está disponible en el entorno. Best-effort: nunca rompe el flujo principal.
import { encodeBase64Url } from "./ed25519-signing-core.mjs";
import { resolveNodeSigner } from "./provenance-signer";
import { recordInSiteHistory } from "./apw-stores";

async function signProvenanceAttestation(signer: { siteDid: string; did: string; signBytes(payload: Uint8Array): Promise<Uint8Array> }, body: Record<string, unknown>): Promise<string> {
  const header = { alg: "Ed25519", typ: "JWS", kid: signer.did };
  const enc = new TextEncoder();
  const signingInput = `${encodeBase64Url(enc.encode(JSON.stringify(header)))}.${encodeBase64Url(enc.encode(JSON.stringify(body)))}`;
  const sig = await signer.signBytes(enc.encode(signingInput));
  return `${signingInput}.${encodeBase64Url(sig)}`;
}

/**
 * Ancla el head de la cadena de provenance de un target en site_attestation_log.
 * Devuelve { logged: true } o null si no hay llave/DB (degradación silenciosa).
 */
export async function anchorProvenanceHead(
  env: Record<string, any>,
  targetType: string,
  targetKey: string,
  head: string
): Promise<{ logged: boolean } | null> {
  try {
    const signer = await resolveNodeSigner(env);
    if (!signer) return null;
    const jws = await signProvenanceAttestation(signer, {
      iss: signer.siteDid,
      sub: signer.siteDid,
      kind: "provenance_head",
      target: `${targetType}:${targetKey}`,
      head,
      iat: Math.floor(Date.now() / 1000),
    });
    const result = await recordInSiteHistory(env, signer.siteDid, jws);
    return { logged: Boolean(result?.logged) };
  } catch {
    return null;
  }
}
