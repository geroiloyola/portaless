// Firmante del nodo para eventos de provenance declarada (v21).
// Deriva un did:key verificable offline desde la llave Ed25519 activa del nodo
// (site_identity_keys, descifrada por el store de identidad):
//   actor_did = did:key:<multicodec ed25519 de la llave publica>
// Reutiliza el núcleo único de @portaless/trust-storage-adapters/ed25519-signing-core.
// Devuelve null cuando no hay identidad/llave (sitio estatico, clave de
// cifrado ausente) -> el llamador degrada en silencio.
import { createSiteIdentityStore } from "./apw-stores";
import { decodeBase64Url, rawEd25519ToDidKey } from "./ed25519-signing-core.mjs";

export const PROVENANCE_SITE_ID = "default";

export interface NodeSigner {
  /** did:key derivado de la llave publica Ed25519 del nodo. */
  did: string;
  /** did:apw del sitio (identidad APW). */
  siteDid: string;
  kid: string;
  signBytes(payload: Uint8Array): Promise<Uint8Array>;
}

export async function resolveNodeSigner(
  env: Record<string, any>,
  siteId: string = PROVENANCE_SITE_ID
): Promise<NodeSigner | null> {
  try {
    const store = await createSiteIdentityStore(env);
    if (!store) return null;
    const identity = await store.get(siteId);
    if (!identity?.did) return null;
    let key: { kid: string; publicKeyJwk: JsonWebKey; privateKeyJwk: JsonWebKey } | null = null;
    try {
      key = await store.getActiveSigningKey(siteId);
    } catch {
      key = null;
    }
    const pubJwk = key?.publicKeyJwk;
    const privJwk = key?.privateKeyJwk;
    if (!pubJwk || pubJwk.kty !== "OKP" || pubJwk.crv !== "Ed25519" || typeof pubJwk.x !== "string") return null;
    if (!privJwk || privJwk.kty !== "OKP" || privJwk.crv !== "Ed25519" || typeof privJwk.d !== "string") return null;
    const rawPub = decodeBase64Url(pubJwk.x);
    if (rawPub.length !== 32) return null;
    const privateKey = await crypto.subtle.importKey("jwk", privJwk, { name: "Ed25519" }, false, ["sign"]);
    return {
      did: rawEd25519ToDidKey(rawPub),
      siteDid: identity.did,
      kid: key!.kid,
      signBytes: async (payload: Uint8Array) => new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, payload)),
    };
  } catch {
    return null;
  }
}
