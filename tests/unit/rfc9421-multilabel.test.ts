// v0.14.0 (Fase R3) — RFC 9421 multi-firma estandar en Web Bot Auth: dos
// labels en el mismo par Signature-Input + Signature (sig1 Ed25519 +
// sig2 ML-DSA-65), fail-closed si falta o falla cualquiera de las dos, y
// retrocompatibilidad con el header Signature-Pqc de v0.9.0-v0.13.0.
// Todas las claves se generan en runtime: el test no contiene material privado.

import { describe, expect, it } from "vitest";
import {
  PQC_HYBRID_ALG,
  base64UrlToBytes,
  buildSignatureBase,
  bytesToBase64Url,
  domainSeparatedMessage,
  generateHybridKeyPair,
  parseSignatureInput,
  parseSignatureInputList,
} from "@portaless/pqc-crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  projectMultiLabelRequest,
  selectMultiLabelBotAuth,
  verifyHybridBotAuth,
} from "../../functions/_shared/bot-auth-pqc.js";

const URL_TARGET = "https://node.example/trust/site";
const CREATED = 1_800_000_000;
const EXPIRES = CREATED + 300;

async function sha256B64u(bytes: Uint8Array): Promise<string> {
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource)));
}

/** Identidad hibrida + firmas estandar de los dos labels sobre la peticion. */
async function signedMultiLabelRequest(
  options: {
    components?: [string, string];
    keyIds?: [string, string];
    created?: [number, number];
    expires?: [number, number];
    nonces?: [string, string];
  } = {}
) {
  const identity = await generateHybridKeyPair();
  const keyRecordJwk = {
    kty: "OKP",
    crv: "Ed25519",
    x: String(identity.ed25519.publicKeyJwk.x),
    pub: identity.mlDsa65.publicKeyB64u,
    alg: PQC_HYBRID_ALG,
  };
  const body = JSON.stringify({ path: "/trust/site" });
  const digest = await sha256B64u(new TextEncoder().encode(body));
  const [edComponents, mlComponents] = options.components ?? [
    '("@method" "@authority" "@path" "content-digest")',
    '("@method" "@authority" "@path" "content-digest")',
  ];
  const [edKeyId, mlKeyId] = options.keyIds ?? ["did:web:agent.example", "did:web:agent.example"];
  const [edCreated, mlCreated] = options.created ?? [CREATED, CREATED];
  const [edExpires, mlExpires] = options.expires ?? [EXPIRES, EXPIRES];
  const [edNonce, mlNonce] = options.nonces ?? ["nonce-shared-1", "nonce-shared-1"];

  const signatureInput =
    `sig1=${edComponents};created=${edCreated};expires=${edExpires};keyid="${edKeyId}";alg="ed25519";nonce="${edNonce}", ` +
    `sig2=${mlComponents};created=${mlCreated};expires=${mlExpires};keyid="${mlKeyId}";alg="ml-dsa-65";nonce="${mlNonce}"`;
  const headers = new Headers({
    "content-type": "application/json",
    "content-digest": `sha-256=:${digest}:`,
    "signature-input": signatureInput,
  });

  const members = parseSignatureInputList(signatureInput);
  const baseRequest = new Request(URL_TARGET, { method: "POST", headers });
  const edBase = buildSignatureBase(baseRequest, members[0]!)!;
  const mlBase = buildSignatureBase(baseRequest, members[1]!)!;

  const edKey = await crypto.subtle.importKey(
    "jwk",
    identity.ed25519.privateKeyJwk,
    { name: "Ed25519" } as Algorithm,
    false,
    ["sign"]
  );
  // sig1 firma el signature base RFC 9421 crudo (alineado con @verared/trust-layer).
  const edSig = new Uint8Array(
    await crypto.subtle.sign(
      "Ed25519",
      edKey,
      new TextEncoder().encode(edBase) as unknown as BufferSource
    )
  );
  const mlSig = ml_dsa65.sign(
    domainSeparatedMessage("apw-bot-auth", mlBase),
    base64UrlToBytes(identity.mlDsa65.secretKeyB64u)!
  );

  const toB64 = (b64u: string) =>
    b64u.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64u.length % 4)) % 4);
  headers.set("signature", `sig1=:${toB64(bytesToBase64Url(edSig))}:, sig2=:${toB64(bytesToBase64Url(mlSig))}:`);
  const request = new Request(URL_TARGET, { method: "POST", headers, body });
  return { request, keyRecordJwk, identity, edBase, mlBase };
}

describe("RFC 9421 multi-firma: parser de diccionario", () => {
  it("separa los miembros y no reduce el diccionario a un solo label", () => {
    const header =
      'sig1=("@method" "@authority");created=1;keyid="k1";alg="ed25519", ' +
      'sig2=("@method" "@authority");created=1;keyid="k1";alg="ml-dsa-65";nonce="n2"';
    const members = parseSignatureInputList(header);
    expect(members.map((m) => m.label)).toEqual(["sig1", "sig2"]);
    expect(members.map((m) => m.algorithm)).toEqual(["ed25519", "ml-dsa-65"]);
    expect(members[1]!.signatureParams).toContain(';alg="ml-dsa-65"');
    // Un diccionario de dos labels no es "un unico miembro".
    expect(parseSignatureInput(header)).toBeNull();
    // Un miembro malformado invalida el diccionario entero (fail-closed).
    expect(parseSignatureInputList('sig1=("@method");keyid="k1", basura')).toEqual([]);
  });
});

describe("RFC 9421 multi-firma: verificacion hibrida estandar", () => {
  it("acepta sig1 Ed25519 + sig2 ML-DSA-65 sobre los mismos componentes", async () => {
    const { request, keyRecordJwk } = await signedMultiLabelRequest();
    const selection = selectMultiLabelBotAuth(request);
    expect(selection).toMatchObject({ mode: "multi", ok: true });
    await expect(verifyHybridBotAuth({ request, keyRecordJwk, multiLabel: selection })).resolves.toEqual({
      ok: true,
      reason: "ok",
    });
  });

  it("rechaza fail-closed si falta la firma ML-DSA-65", async () => {
    const { request, keyRecordJwk } = await signedMultiLabelRequest();
    const headers = new Headers(request.headers);
    const onlyEd = headers.get("signature")!.split(",")[0]!;
    headers.set("signature", onlyEd);
    const pruned = new Request(URL_TARGET, { method: "POST", headers });
    await expect(
      verifyHybridBotAuth({ request: pruned, keyRecordJwk, multiLabel: selectMultiLabelBotAuth(pruned) })
    ).resolves.toMatchObject({ ok: false, reason: "hybrid_signature_missing" });
  });

  it("rechaza si los componentes firmados no coinciden entre labels", async () => {
    const { request, keyRecordJwk } = await signedMultiLabelRequest({
      components: ['("@method" "@authority" "@path")', '("@method" "@path")'],
    });
    const selection = selectMultiLabelBotAuth(request);
    expect(selection).toMatchObject({ mode: "multi", ok: false, reason: "multi_label_components_mismatch" });
    await expect(verifyHybridBotAuth({ request, keyRecordJwk, multiLabel: selection })).resolves.toMatchObject({
      ok: false,
      reason: "multi_label_components_mismatch",
    });
  });

  it("rechaza si los labels apuntan a keyids distintos", async () => {
    const { request, keyRecordJwk } = await signedMultiLabelRequest({
      keyIds: ["did:web:agent.example", "did:web:atacante.example"],
    });
    await expect(
      verifyHybridBotAuth({ request, keyRecordJwk, multiLabel: selectMultiLabelBotAuth(request) })
    ).resolves.toMatchObject({ ok: false, reason: "multi_label_keyid_mismatch" });
  });

  it("rechaza con rfc9421_label_parameter_mismatch si discrepan created, expires o nonce", async () => {
    for (const skew of [
      { created: [CREATED, CREATED + 1] as [number, number] },
      { expires: [EXPIRES, EXPIRES + 1] as [number, number] },
      { nonces: ["n-a", "n-b"] as [string, string] },
    ]) {
      const { request, keyRecordJwk } = await signedMultiLabelRequest(skew);
      const selection = selectMultiLabelBotAuth(request);
      expect(selection).toMatchObject({ mode: "multi", ok: false, reason: "rfc9421_label_parameter_mismatch" });
      await expect(verifyHybridBotAuth({ request, keyRecordJwk, multiLabel: selection })).resolves.toMatchObject({
        ok: false,
        reason: "rfc9421_label_parameter_mismatch",
      });
    }
  });

  it("rechaza una mitad alterada (Ed25519 o ML-DSA-65)", async () => {
    const { request, keyRecordJwk } = await signedMultiLabelRequest();
    const [ed, ml] = request.headers.get("signature")!.split(",").map((part) => part.trim());
    const corrupt = (entry: string) =>
      entry.replace(/:([^:]*):$/, (_, b64: string) => `:${b64.slice(0, -4)}AAAA:`);
    const tamperedEd = new Request(URL_TARGET, { method: "POST", headers: new Headers(request.headers) });
    tamperedEd.headers.set("signature", `${corrupt(ed!)}, ${ml}`);
    await expect(
      verifyHybridBotAuth({
        request: tamperedEd,
        keyRecordJwk,
        multiLabel: selectMultiLabelBotAuth(tamperedEd),
      })
    ).resolves.toMatchObject({ ok: false, reason: "multi_label_ed25519_invalid" });

    const tamperedMl = new Request(URL_TARGET, { method: "POST", headers: new Headers(request.headers) });
    tamperedMl.headers.set("signature", `${ed}, ${corrupt(ml!)}`);
    const mlResult = await verifyHybridBotAuth({
      request: tamperedMl,
      keyRecordJwk,
      multiLabel: selectMultiLabelBotAuth(tamperedMl),
    });
    expect(mlResult.ok).toBe(false);
    expect(["hybrid_signature_invalid", "multi_label_ed25519_invalid"]).toContain(mlResult.reason);
  });

  it("rechaza tres labels y un directorio sin clave hibrida pineada", async () => {
    const { request, keyRecordJwk } = await signedMultiLabelRequest();
    const header = request.headers.get("signature-input")!;
    const three = `${header}, sig3=("@method");created=${CREATED};keyid="did:web:agent.example";alg="ed25519"`;
    const headers = new Headers(request.headers);
    headers.set("signature-input", three);
    const triple = new Request(URL_TARGET, { method: "POST", headers });
    await expect(
      verifyHybridBotAuth({ request: triple, keyRecordJwk, multiLabel: selectMultiLabelBotAuth(triple) })
    ).resolves.toMatchObject({ ok: false, reason: "multiple_signatures_unsupported" });

    await expect(
      verifyHybridBotAuth({
        request,
        keyRecordJwk: { kty: "OKP", crv: "Ed25519", x: keyRecordJwk.x },
        multiLabel: selectMultiLabelBotAuth(request),
      })
    ).resolves.toMatchObject({ ok: false, reason: "hybrid_key_not_declared" });
  });
});

describe("RFC 9421 multi-firma: proyeccion y retrocompatibilidad", () => {
  it("proyecta el label Ed25519 sin alterar su signature base", async () => {
    const { request, edBase } = await signedMultiLabelRequest();
    const selection = selectMultiLabelBotAuth(request);
    const projected = projectMultiLabelRequest(request, selection.ed25519)!;
    expect(projected).toBeTruthy();
    const members = parseSignatureInputList(projected.headers.get("signature-input")!);
    expect(members).toHaveLength(1);
    expect(members[0]!.label).toBe("sig1");
    expect(buildSignatureBase(projected, members[0]!)).toBe(edBase);
    // Sin la firma del label no hay proyeccion posible (fail-closed).
    const headers = new Headers(request.headers);
    headers.set("signature", "otro=:AAAA:");
    expect(
      projectMultiLabelRequest(new Request(URL_TARGET, { method: "POST", headers }), selection.ed25519)
    ).toBeNull();
  });

  it("sigue aceptando el modo Signature-Pqc de v0.9.0-v0.13.0", async () => {
    const identity = await generateHybridKeyPair();
    const keyRecordJwk = {
      kty: "OKP",
      crv: "Ed25519",
      x: String(identity.ed25519.publicKeyJwk.x),
      pub: identity.mlDsa65.publicKeyB64u,
      alg: PQC_HYBRID_ALG,
    };
    const signatureInput = `sig1=("@method" "@authority" "@path");created=${CREATED};keyid="did:web:agent.example";alg="${PQC_HYBRID_ALG}"`;
    const baseRequest = new Request(URL_TARGET, { headers: { "signature-input": signatureInput } });
    const base = buildSignatureBase(baseRequest, parseSignatureInput(signatureInput)!)!;
    const sig = ml_dsa65.sign(
      domainSeparatedMessage("apw-bot-auth", base),
      base64UrlToBytes(identity.mlDsa65.secretKeyB64u)!
    );
    const b64 = Buffer.from(sig).toString("base64");
    const request = new Request(URL_TARGET, {
      headers: { "signature-input": signatureInput, "signature-pqc": `sig1=:${b64}:` },
    });
    expect(selectMultiLabelBotAuth(request)).toEqual({ mode: "single" });
    await expect(verifyHybridBotAuth({ request, keyRecordJwk })).resolves.toEqual({ ok: true, reason: "ok" });
    // Sin la mitad PQC el agente hibrido se rechaza.
    const missing = new Request(URL_TARGET, { headers: { "signature-input": signatureInput } });
    await expect(verifyHybridBotAuth({ request: missing, keyRecordJwk })).resolves.toEqual({
      ok: false,
      reason: "hybrid_signature_missing",
    });
  });
});
