// Gate (d) — Test de integracion cross-repo SIN MOCKS:
// Contrato real RFC 9421 multi-label (sig1 Ed25519 + sig2 ML-DSA-65) entre
// node_modules/@verared/trust-layer (`verifyWebBotAuthRequest`) y
// `functions/_shared/bot-auth-pqc.js` + `functions/_middleware.js`.
//
// CERO vi.mock / CERO stubs criptograficos: claves reales generadas en runtime,
// firmas reales Ed25519 (Web Crypto) y ML-DSA-65 (@noble/post-quantum), y
// verificacion end-to-end contra el codigo compilado de @verared/trust-layer.

import { describe, expect, it } from "vitest";
import { verifyWebBotAuthRequest } from "@verared/trust-layer";
import {
  PQC_HYBRID_ALG,
  base64UrlToBytes,
  buildSignatureBase,
  bytesToBase64Url,
  domainSeparatedMessage,
  generateHybridKeyPair,
  parseSignatureInputList,
} from "@portaless/pqc-crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  BOT_AUTH_PQC_DOMAIN,
  projectMultiLabelRequest,
  selectMultiLabelBotAuth,
  verifyHybridBotAuth,
} from "../../functions/_shared/bot-auth-pqc.js";
import { onRequest as middlewareOnRequest } from "../../functions/_middleware.js";

const TARGET_URL = "https://portaless.example/blog/post-1";
const KEY_ID = "hybrid-agent-2026#k1";

function toStdBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function corruptSigEntry(entry: string): string {
  return entry.replace(/:([^:]+):$/, (_, b64: string) => {
    const mid = Math.floor(b64.length / 2);
    const flipped = b64[mid] === "A" ? "B" : "A";
    return `:${b64.slice(0, mid)}${flipped}${b64.slice(mid + 1)}:`;
  });
}

async function buildSignedCrossRepoFixture(overrides: {
  created?: [number, number];
  expires?: [number, number];
  nonces?: [string, string];
  tamper?: "ed25519" | "ml-dsa-65";
} = {}) {
  const identity = await generateHybridKeyPair();
  const agentOrigin = `https://hybrid-agent-${crypto.randomUUID().slice(0, 8)}.example`;
  const nowSec = Math.floor(Date.now() / 1000);
  const defaultNonce = `n-${crypto.randomUUID()}`;
  const [edCreated, mlCreated] = overrides.created ?? [nowSec - 5, nowSec - 5];
  const [edExpires, mlExpires] = overrides.expires ?? [nowSec + 300, nowSec + 300];
  const [edNonce, mlNonce] = overrides.nonces ?? [defaultNonce, defaultNonce];

  const keyRecordJwk = {
    kid: KEY_ID,
    kty: "OKP",
    crv: "Ed25519",
    x: String(identity.ed25519.publicKeyJwk.x),
    pub: identity.mlDsa65.publicKeyB64u,
    alg: PQC_HYBRID_ALG,
  };

  const components = '("@authority" "signature-agent")';
  const signatureInput =
    `sig1=${components};created=${edCreated};expires=${edExpires};keyid="${KEY_ID}";alg="ed25519";nonce="${edNonce}";tag="web-bot-auth", ` +
    `sig2=${components};created=${mlCreated};expires=${mlExpires};keyid="${KEY_ID}";alg="ml-dsa-65";nonce="${mlNonce}";tag="web-bot-auth"`;

  const headers = new Headers({
    "signature-agent": `"${agentOrigin}"`,
    "signature-input": signatureInput,
  });

  const members = parseSignatureInputList(signatureInput);
  const baseReq = new Request(TARGET_URL, { method: "GET", headers });
  const edBase = buildSignatureBase(baseReq, members[0]!)!;
  const mlBase = buildSignatureBase(baseReq, members[1]!)!;

  const edPriv = await crypto.subtle.importKey(
    "jwk",
    identity.ed25519.privateKeyJwk,
    { name: "Ed25519" } as Algorithm,
    false,
    ["sign"]
  );
  // sig1: preimagen RFC 9421 cruda (verificada por @verared/trust-layer y bot-auth-pqc.js)
  const edSig = new Uint8Array(
    await crypto.subtle.sign("Ed25519", edPriv, new TextEncoder().encode(edBase) as unknown as BufferSource)
  );
  // sig2: mitad ML-DSA-65 con separacion de dominio apw-bot-auth
  const mlSig = ml_dsa65.sign(
    domainSeparatedMessage(BOT_AUTH_PQC_DOMAIN, mlBase),
    base64UrlToBytes(identity.mlDsa65.secretKeyB64u)!
  );

  let sig1Entry = `sig1=:${toStdBase64(edSig)}:`;
  let sig2Entry = `sig2=:${toStdBase64(mlSig)}:`;
  if (overrides.tamper === "ed25519") sig1Entry = corruptSigEntry(sig1Entry);
  if (overrides.tamper === "ml-dsa-65") sig2Entry = corruptSigEntry(sig2Entry);

  headers.set("signature", `${sig1Entry}, ${sig2Entry}`);
  const request = new Request(TARGET_URL, { method: "GET", headers });

  const directoryJson = JSON.stringify({
    version: "0.1",
    generator: "vera-trust-layer",
    keys: [keyRecordJwk],
  });
  const directoryFetcher = async () => ({
    ok: true,
    status: 200,
    text: directoryJson,
  });

  return { request, keyRecordJwk, directoryFetcher };
}

function makeMiddlewareEnv(directoryFetcher: () => Promise<{ ok: boolean; status: number; text: string }>) {
  const allowPolicy = JSON.stringify({
    version: "0.1",
    site: "https://portaless.example",
    policies: {
      search: { access: "allow", price_usd: 0 },
      ai_input: { access: "allow", price_usd: 0 },
      ai_train: { access: "block" },
    },
    free_for: [],
    contact: "",
  });
  return {
    ENABLE_TRUST_LAYER: "true",
    __PORTALESS_DIRECTORY_FETCHER: directoryFetcher,
    ASSETS: {
      fetch: async (req: Request | string) => {
        const url = typeof req === "string" ? req : req.url;
        if (url.includes("content-policy") || url.includes("portaless-policy")) {
          return new Response(allowPolicy, { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response("not found", { status: 404 });
      },
    },
  };
}

describe("Gate (d): RFC 9421 multi-label cross-repo (@verared/trust-layer + bot-auth-pqc.js, CERO mocks)", () => {
  it("acepta una peticion RFC 9421 multi-label valida en @verared/trust-layer, bot-auth-pqc.js y _middleware.js", async () => {
    const { request, directoryFetcher } = await buildSignedCrossRepoFixture();

    const multiLabel = selectMultiLabelBotAuth(request);
    expect(multiLabel).toMatchObject({ mode: "multi", ok: true });
    if (!("ed25519" in multiLabel) || !multiLabel.ed25519) throw new Error("expected multi-label ed25519");

    const projected = projectMultiLabelRequest(request, multiLabel.ed25519);
    expect(projected).not.toBeNull();

    // 1) Verificacion real en node_modules/@verared/trust-layer
    const wba = await verifyWebBotAuthRequest(projected!, { directoryFetcher });
    expect(wba.verified).toBe(true);
    expect(wba.agentKeyId).toBe(KEY_ID);

    // 2) Verificacion real de ambas mitades en bot-auth-pqc.js
    const hybrid = await verifyHybridBotAuth({
      request,
      keyRecordJwk: wba.keyRecord!.publicKeyJwk,
      multiLabel,
    });
    expect(hybrid).toEqual({ ok: true, reason: "ok" });

    // 3) Pipeline completo en functions/_middleware.js (nonce fresco)
    const fresh = await buildSignedCrossRepoFixture();
    const data: Record<string, unknown> = {};
    const res = await middlewareOnRequest({
      request: fresh.request,
      env: makeMiddlewareEnv(fresh.directoryFetcher),
      data,
      next: async () => new Response("ok", { status: 200 }),
    });
    expect(res.status).toBe(200);
    expect((data.webBotAuth as { verified?: boolean; hybridPqcVerified?: boolean })?.verified).toBe(true);
    expect((data.webBotAuth as { hybridPqcVerified?: boolean })?.hybridPqcVerified).toBe(true);
  });

  it("rechaza con 401 cuando la firma Ed25519 (sig1) esta alterada", async () => {
    const { request, directoryFetcher } = await buildSignedCrossRepoFixture({ tamper: "ed25519" });

    const multiLabel = selectMultiLabelBotAuth(request);
    expect(multiLabel).toMatchObject({ mode: "multi", ok: true });
    const projected = projectMultiLabelRequest(request, (multiLabel as any).ed25519)!;

    const wba = await verifyWebBotAuthRequest(projected, { directoryFetcher });
    expect(wba.verified).toBe(false);

    const res = await middlewareOnRequest({
      request,
      env: makeMiddlewareEnv(directoryFetcher),
      data: {},
      next: async () => new Response("ok", { status: 200 }),
    });
    expect(res.status).toBe(401);
  });

  it("rechaza con 401 cuando la firma ML-DSA-65 (sig2) esta alterada aunque Ed25519 sea valida", async () => {
    const { request, directoryFetcher } = await buildSignedCrossRepoFixture({ tamper: "ml-dsa-65" });

    const multiLabel = selectMultiLabelBotAuth(request);
    expect(multiLabel).toMatchObject({ mode: "multi", ok: true });
    const projected = projectMultiLabelRequest(request, (multiLabel as any).ed25519)!;

    // @verared/trust-layer solo valida sig1 (Ed25519) -> true
    const wba = await verifyWebBotAuthRequest(projected, { directoryFetcher });
    expect(wba.verified).toBe(true);

    // bot-auth-pqc.js rechaza sig2 alterada
    const hybrid = await verifyHybridBotAuth({
      request,
      keyRecordJwk: wba.keyRecord!.publicKeyJwk,
      multiLabel,
    });
    expect(hybrid).toEqual({ ok: false, reason: "hybrid_signature_invalid" });

    // Middleware devuelve 401 hybrid_bot_auth_failed (nonce fresco)
    const fresh = await buildSignedCrossRepoFixture({ tamper: "ml-dsa-65" });
    const res = await middlewareOnRequest({
      request: fresh.request,
      env: makeMiddlewareEnv(fresh.directoryFetcher),
      data: {},
      next: async () => new Response("ok", { status: 200 }),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({
      error: "hybrid_bot_auth_failed",
      reason: "hybrid_signature_invalid",
    });
  });

  it("rechaza con 401 (rfc9421_label_parameter_mismatch) ante skew en created, expires o nonce", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const cases = [
      { name: "created skew", overrides: { created: [nowSec - 5, nowSec - 4] as [number, number] } },
      { name: "expires skew", overrides: { expires: [nowSec + 300, nowSec + 301] as [number, number] } },
      { name: "nonce skew", overrides: { nonces: [`n-a-${crypto.randomUUID()}`, `n-b-${crypto.randomUUID()}`] as [string, string] } },
    ];

    for (const c of cases) {
      const { request, directoryFetcher } = await buildSignedCrossRepoFixture(c.overrides);
      const selection = selectMultiLabelBotAuth(request);
      expect(selection, c.name).toEqual({
        mode: "multi",
        ok: false,
        reason: "rfc9421_label_parameter_mismatch",
      });

      const res = await middlewareOnRequest({
        request,
        env: makeMiddlewareEnv(directoryFetcher),
        data: {},
        next: async () => new Response("ok", { status: 200 }),
      });
      expect(res.status, c.name).toBe(401);
      expect(await res.json(), c.name).toMatchObject({
        error: "hybrid_bot_auth_failed",
        reason: "rfc9421_label_parameter_mismatch",
      });
    }
  });
});
