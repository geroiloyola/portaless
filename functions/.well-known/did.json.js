// GET /.well-known/did.json -- documento DID publico del sitio (APW v1.2,
// seccion 5.1, cierra B1).
//
// Mismo formato que un documento did:web, con id did:apw:<dominio>. La
// clave se sirve solo con sus miembros publicos obligatorios (crv, kty, x):
// nunca `d` ni la clave cifrada. La identidad la genera el Paso 4 del
// wizard (functions/admin/api/site-identity.js); si todavia no existe,
// responde 404.
//
// Un resolver solo acepta este documento si la huella RFC 7638 de la clave
// coincide con el campo `k` del TXT _apw.<dominio> (resolveApwIdentity en
// packages/apw-resolver/src/index.ts): servir este archivo desde otro host
// no suplanta la identidad, porque el DNS es la raiz de confianza.
//
// Puente opcional con AT Protocol (v0.0.9.32): si el sitio publica
// vinculos en site_atproto_links (/admin/api/apw-atproto-links), el
// documento incluye `alsoKnownAs: ["at://<handle>", ...]` -- el mismo
// campo W3C que lee el ecosistema AT. Sin vinculos el documento sale
// IDENTICO al de siempre. Si la tabla no se puede leer, se sirve el
// documento sin el campo (nunca se rompe la identidad por el puente).
//
// Ruta publica: /.well-known/* ya pasa sin firma por isPublicBotRoute().

import { createSiteIdentityStore, createSiteAtprotoLinksStore } from "@portaless/trust-storage-adapters";
import { buildDidDocument } from "@verared/apw/did-apw";
import { publicJwkMembers } from "@verared/apw/did-apw";
import { readProvenancePolicy } from "../_shared/provenance-policy.js";
import { readNodeTrust } from "../_shared/node-certificates.js";
import { appendHybridVerificationMethod, loadActiveKeyPqc } from "../_shared/pqc-node-keys.js";
import { describeDidKeyState } from "../_shared/did-key-log.js";
import { APWC_EPOCH_SECONDS, generateApwc } from "../../src/lib/apwc.ts";

const SITE_ID = "default";

async function loadAlsoKnownAs(env) {
  try {
    const store = await createSiteAtprotoLinksStore(env);
    const links = await store.list(SITE_ID);
    return links.map((link) => `at://${link.handle}`);
  } catch (err) {
    console.warn(`[Portaless APW] Vinculos AT ilegibles, did.json sin alsoKnownAs: ${err?.message}`);
    return [];
  }
}

export async function onRequestGet(context) {
  const { env } = context;
  const store = await createSiteIdentityStore(env);
  const identity = await store.get(SITE_ID);

  if (!identity) {
    return new Response(JSON.stringify({ error: "site_identity_not_found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }

  let publicKeyJwk;
  try {
    publicKeyJwk = publicJwkMembers(identity.publicKeyJwk);
  } catch {
    return new Response(JSON.stringify({ error: "invalid_site_identity_key" }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  }

  const alsoKnownAs = await loadAlsoKnownAs(env);
  const didDocument = buildDidDocument(identity.did, publicKeyJwk, { alsoKnownAs });
  // v0.9.0 PQC: si el nodo tiene clave ML-DSA-65 (v24), el documento DID
  // publica el verificationMethod hibrido junto al Ed25519 clasico. Sin clave
  // PQC el documento sale identico al de siempre.
  appendHybridVerificationMethod(didDocument, identity.did, await loadActiveKeyPqc(env));
  const nodeTrust = await readNodeTrust(env);
  const createdSec = identity.createdAt
    ? Math.floor(Date.parse(identity.createdAt) / 1000)
    : APWC_EPOCH_SECONDS;
  const siteApwcCode = await generateApwc({
    host: env?.DB ? "cloudflare" : "node",
    entity: "site",
    scope: "GL",
    channel: "web_studio",
    version: 1,
    customTimestamp: Number.isFinite(createdSec) ? createdSec : APWC_EPOCH_SECONDS,
  });
  didDocument.apwc = {
    code: siteApwcCode,
    entity: "site",
    subjectDid: identity.did,
    version: 1,
  };
  didDocument.portalessClaims = { provenancePolicy: await readProvenancePolicy(env), nodeTrust };
  didDocument.nodeCertificates = nodeTrust.certificates;
  // v0.14.0: el DID publica los metadatos de su Key Event Log (claves activas,
  // revocadas y hash de la ultima transicion). Sin log (o con la migracion v27
  // pendiente) el documento sale exactamente como antes.
  const keyHistory = await describeDidKeyState(env, identity.did);
  if (keyHistory) didDocument.keyHistory = keyHistory;
  return new Response(JSON.stringify(didDocument), {
    status: 200,
    headers: {
      "content-type": "application/did+json",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
    },
  });
}
