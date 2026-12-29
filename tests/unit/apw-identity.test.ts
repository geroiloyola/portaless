// APW v1.2 (B1 y B2): huella RFC 7638, manifiesto v2, did.json publico y
// verificacion cruzada TXT + did.json.
import { afterEach, describe, expect, it, vi } from "vitest";
import { jwkThumbprint, publicJwkMembers } from "@verared/apw/did-apw";
import { buildApwManifest, parseApwManifest, serializeApwManifest } from "@verared/apw/resolver";
import { resolveApwIdentity } from "@verared/apw/resolver";
import { buildDidDocument } from "@verared/apw/did-apw";

const state = vi.hoisted(() => ({
  identity: null as unknown,
  links: [] as Array<{ siteId: string; handle: string; addedAt: string }>,
}));
vi.mock("@portaless/trust-storage-adapters", () => ({
  createSiteIdentityStore: async () => ({ get: async () => state.identity }),
  // Puente AT: did.json lista los vinculos como alsoKnownAs (opcional).
  createSiteAtprotoLinksStore: async () => ({
    list: async () => state.links,
    add: async (_siteId: string, handle: string) => {
      const link = { siteId: "default", handle, addedAt: new Date().toISOString() };
      state.links.push(link);
      return link;
    },
    remove: async () => false,
  }),
}));

const RFC8037_X = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo";
const RFC8037_THUMB = "kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k";
const RFC9421_X = "JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs";
const RFC9421_THUMB = "poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U";

afterEach(() => {
  vi.restoreAllMocks();
  state.identity = null;
  state.links = [];
});

describe("jwkThumbprint (RFC 7638)", () => {
  it("coincide con los vectores de RFC 8037 y RFC 9421", async () => {
    expect(await jwkThumbprint({ kty: "OKP", crv: "Ed25519", x: RFC8037_X })).toBe(RFC8037_THUMB);
    expect(await jwkThumbprint({ kty: "OKP", crv: "Ed25519", x: RFC9421_X })).toBe(RFC9421_THUMB);
  });

  it("ignora miembros opcionales y privados", async () => {
    const jwk = { kty: "OKP", crv: "Ed25519", x: RFC8037_X, d: "secreto", key_ops: ["verify"], ext: true, kid: "k1" } as JsonWebKey;
    expect(await jwkThumbprint(jwk)).toBe(RFC8037_THUMB);
    expect(publicJwkMembers(jwk)).toEqual({ crv: "Ed25519", kty: "OKP", x: RFC8037_X });
  });

  it("rechaza claves sin tipo soportado o incompletas", async () => {
    await expect(jwkThumbprint({ kty: "oct" } as JsonWebKey)).rejects.toThrow("unsupported_key_type");
    await expect(jwkThumbprint({ kty: "OKP", crv: "Ed25519" } as JsonWebKey)).rejects.toThrow("missing_jwk_member:x");
  });
});

describe("manifiesto v2", () => {
  it("con k genera v2; sin k sigue siendo v1", () => {
    expect(buildApwManifest({ siteId: "s", contentKinds: ["mixed"] }).v).toBe(1);
    const v2 = buildApwManifest({ siteId: "s", contentKinds: ["mixed"], k: RFC8037_THUMB });
    expect(v2).toMatchObject({ v: 2, k: RFC8037_THUMB });
    expect(parseApwManifest(serializeApwManifest(v2))).toEqual({ valid: true, manifest: v2 });
  });

  it("valida k, h y rg en v2 e ignora esos campos en v1", () => {
    const base = { siteId: "s", trustUrl: "/trust/s", contentKinds: ["mixed"] };
    expect(parseApwManifest(JSON.stringify({ ...base, v: 2, k: "corta" })).error).toBe("invalid_key_fingerprint");
    expect(parseApwManifest(JSON.stringify({ ...base, v: 2, h: 5 })).error).toBe("invalid_history_head");
    expect(parseApwManifest(JSON.stringify({ ...base, v: 2, rg: "si" })).error).toBe("invalid_read_governance");
    const v1 = parseApwManifest(JSON.stringify({ ...base, v: 1, k: RFC8037_THUMB }));
    expect(v1.valid).toBe(true);
    expect(v1.manifest?.k).toBeUndefined();
  });
});

describe("resolveApwIdentity: TXT + did.json deben coincidir", () => {
  const DOMAIN = "ejemplo.com";
  const jwk = { kty: "OKP", crv: "Ed25519", x: RFC8037_X } as JsonWebKey;

  function doh(txt: string) {
    return { ok: true, json: async () => ({ Status: 0, Answer: [{ name: `_apw.${DOMAIN}.`, type: 16, TTL: 300, data: `"${txt.replace(/"/g, '\\"')}"` }] }) };
  }
  function didResponse(doc: unknown, ok = true) {
    return { ok, json: async () => doc };
  }
  const manifestWith = (k?: string) => serializeApwManifest(buildApwManifest({ siteId: DOMAIN, contentKinds: ["mixed"], ...(k ? { k } : {}) }));

  it("verifica cuando la huella del did.json es igual a k", async () => {
    const f = vi.fn().mockResolvedValueOnce(doh(manifestWith(RFC8037_THUMB))).mockResolvedValueOnce(didResponse(buildDidDocument(`did:apw:${DOMAIN}`, jwk)));
    const result = await resolveApwIdentity(DOMAIN, f as unknown as typeof fetch);
    expect(result).toMatchObject({ verified: true, reason: "ok", did: `did:apw:${DOMAIN}`, keyThumbprint: RFC8037_THUMB });
    expect(String(f.mock.calls[1][0])).toBe(`https://${DOMAIN}/.well-known/did.json`);
  });

  it("rechaza si la clave del did.json no corresponde a k", async () => {
    const otra = { kty: "OKP", crv: "Ed25519", x: RFC9421_X } as JsonWebKey;
    const f = vi.fn().mockResolvedValueOnce(doh(manifestWith(RFC8037_THUMB))).mockResolvedValueOnce(didResponse(buildDidDocument(`did:apw:${DOMAIN}`, otra)));
    expect((await resolveApwIdentity(DOMAIN, f as unknown as typeof fetch)).reason).toBe("key_mismatch");
  });

  it("rechaza un did.json de otro dominio", async () => {
    const f = vi.fn().mockResolvedValueOnce(doh(manifestWith(RFC8037_THUMB))).mockResolvedValueOnce(didResponse(buildDidDocument("did:apw:otro.com", jwk)));
    expect((await resolveApwIdentity(DOMAIN, f as unknown as typeof fetch)).reason).toBe("did_mismatch");
  });

  it("informa manifiesto sin k, did.json caido y documento invalido", async () => {
    const sinK = vi.fn().mockResolvedValueOnce(doh(manifestWith()));
    expect((await resolveApwIdentity(DOMAIN, sinK as unknown as typeof fetch)).reason).toBe("manifest_without_key");
    expect(sinK).toHaveBeenCalledTimes(1);

    const caido = vi.fn().mockResolvedValueOnce(doh(manifestWith(RFC8037_THUMB))).mockResolvedValueOnce(didResponse(null, false));
    expect((await resolveApwIdentity(DOMAIN, caido as unknown as typeof fetch)).reason).toBe("did_document_unreachable");

    const invalido = vi.fn().mockResolvedValueOnce(doh(manifestWith(RFC8037_THUMB))).mockResolvedValueOnce(didResponse({ id: "x" }));
    expect((await resolveApwIdentity(DOMAIN, invalido as unknown as typeof fetch)).reason).toBe("invalid_did_document");
  });
});

describe("GET /.well-known/did.json", () => {
  it("devuelve el documento con solo la clave publica", async () => {
    state.identity = {
      did: "did:apw:ejemplo.com",
      domain: "ejemplo.com",
      publicKeyJwk: { kty: "OKP", crv: "Ed25519", x: RFC8037_X, key_ops: ["verify"], ext: true, d: "NUNCA" },
    };
    const { onRequestGet } = await import("../../functions/.well-known/did.json.js");
    const res = await onRequestGet({ env: {} });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/did+json");
    const text = await res.text();
    expect(text).not.toContain("NUNCA");
    const doc = JSON.parse(text);
    expect(doc.id).toBe("did:apw:ejemplo.com");
    expect(doc.verificationMethod[0].publicKeyJwk).toEqual({ crv: "Ed25519", kty: "OKP", x: RFC8037_X });
    expect(await jwkThumbprint(doc.verificationMethod[0].publicKeyJwk)).toBe(RFC8037_THUMB);
  });

  it("responde 404 si el sitio no tiene identidad", async () => {
    const { onRequestGet } = await import("../../functions/.well-known/did.json.js");
    const res = await onRequestGet({ env: {} });
    expect(res.status).toBe(404);
  });

  it("incluye tambienKnownAs con los vinculos AT del sitio (puente opcional)", async () => {
    state.identity = {
      did: "did:apw:ejemplo.com",
      domain: "ejemplo.com",
      publicKeyJwk: { kty: "OKP", crv: "Ed25519", x: RFC8037_X, key_ops: ["verify"], ext: true, d: "NUNCA" },
    };
    state.links = [
      { siteId: "default", handle: "username.wikipedia.org", addedAt: "2026-10-12T00:00:00.000Z" },
      { siteId: "default", handle: "jay.bsky.social", addedAt: "2026-10-12T00:00:01.000Z" },
    ];
    const { onRequestGet } = await import("../../functions/.well-known/did.json.js");
    const doc = JSON.parse(await (await onRequestGet({ env: {} })).text());
    expect(doc.alsoKnownAs).toEqual(["at://username.wikipedia.org", "at://jay.bsky.social"]);

    // sin vinculos el campo desaparece por completo (retrocompatible)
    state.links = [];
    const sinVinculos = JSON.parse(await (await onRequestGet({ env: {} })).text());
    expect("alsoKnownAs" in sinVinculos).toBe(false);
  });

  it("VERAPQC: refleja la clave rotada y oculta claves revocadas segun el KEL", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const {
      computeKeyCommitment,
      createEd25519DidKeySigner,
      signDidKeyEvent,
    } = await import("@portaless/pqc-crypto");
    const { ml_dsa65 } = await import("@noble/post-quantum/ml-dsa.js");
    const { appendDidKeyEvent } = await import("../../functions/_shared/did-key-log.js");
    const { onRequestGet } = await import("../../functions/.well-known/did.json.js");

    const dir = mkdtempSync(join(tmpdir(), "portaless-did-kel-"));
    const env = { PORTALESS_SQLITE_PATH: join(dir, "did-kel.db") };
    const did = "did:apw:ejemplo.com";
    const occurredAt = "2026-12-05T00:00:00.000Z";
    const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
    const makeEd = async () => {
      const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
      return {
        pub: b64u(new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey))),
        jwk: (await crypto.subtle.exportKey("jwk", kp.privateKey)) as JsonWebKey,
      };
    };

    try {
      const k1 = await makeEd();
      const k2 = await makeEd();
      const ml2 = ml_dsa65.keygen(new Uint8Array(32).fill(42));
      const ml2Pub = b64u(ml2.publicKey);
      const ml2Signer = {
        keyId: `${did}#key-2-mldsa65`,
        alg: "ml-dsa-65" as const,
        signBytes: (bytes: Uint8Array) => ml_dsa65.sign(bytes, ml2.secretKey),
      };

      state.identity = {
        did,
        domain: "ejemplo.com",
        publicKeyJwk: { kty: "OKP", crv: "Ed25519", x: k1.pub },
      };

      const inception = await signDidKeyEvent(
        {
          seq: 0,
          did,
          eventType: "inception",
          prevEventHash: null,
          ed25519PublicKey: k1.pub,
          nextKeyCommitment: await computeKeyCommitment({
            ed25519PublicKey: k2.pub,
            mlDsa65PublicKey: ml2Pub,
          }),
          occurredAt,
        },
        [createEd25519DidKeySigner(`${did}#key-1`, k1.jwk)]
      );
      expect((await appendDidKeyEvent(env, inception)).ok).toBe(true);

      const rotation = await signDidKeyEvent(
        {
          seq: 1,
          did,
          eventType: "rotation",
          prevEventHash: inception.eventHash,
          ed25519PublicKey: k2.pub,
          mlDsa65PublicKey: ml2Pub,
          nextKeyCommitment: null,
          occurredAt,
        },
        [
          createEd25519DidKeySigner(`${did}#key-1`, k1.jwk),
          createEd25519DidKeySigner(`${did}#key-2`, k2.jwk),
          ml2Signer,
        ]
      );
      expect((await appendDidKeyEvent(env, rotation)).ok).toBe(true);

      // Tras rotar, did.json publica la clave rotada k2 + metodo ML-DSA-65
      const rotatedDoc = await (await onRequestGet({ env })).json();
      expect(rotatedDoc.verificationMethod[0].publicKeyJwk.x).toBe(k2.pub);
      expect(rotatedDoc.verificationMethod.some((vm: any) => vm.type === "ML-DSA-65" && vm.publicKeyBase64url === ml2Pub)).toBe(true);

      // Revocacion de k2 + ml2 => sin verificationMethod activos y revoked: true
      const revocation = await signDidKeyEvent(
        {
          seq: 2,
          did,
          eventType: "revocation",
          prevEventHash: rotation.eventHash,
          ed25519PublicKey: k2.pub,
          mlDsa65PublicKey: ml2Pub,
          nextKeyCommitment: null,
          reason: "compromised",
          occurredAt,
        },
        [createEd25519DidKeySigner(`${did}#key-2`, k2.jwk), ml2Signer]
      );
      expect((await appendDidKeyEvent(env, revocation)).ok).toBe(true);

      const revokedDoc = await (await onRequestGet({ env })).json();
      expect(revokedDoc.revoked).toBe(true);
      expect(revokedDoc.verificationMethod).toEqual([]);
      expect(revokedDoc.assertionMethod).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
