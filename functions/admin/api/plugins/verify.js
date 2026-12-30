// Admin Plugins Trust & Signature Verification API:
//   GET  /admin/api/plugins/verify -> editor | admin
//   POST /admin/api/plugins/verify -> admin only (<= 128 KiB)

import {
  buildPluginSignatureCanonical,
  getTrustBadgeMeta,
  OFFICIAL_PLUGIN_SIGNING_DIDS,
  PLUGIN_SIGNATURE_V2_SCHEMA,
  verifyApplinsIndex,
  verifyPluginSignature,
  verifyPluginTrust,
} from "../../../../src/lib/plugin-trust.ts";
import { OFFICIAL_APPLINS_ROOT } from "../../../../src/lib/trust-roots.mjs";
import { verifyMlDsa65 } from "../../../_shared/pqc-hybrid.js";
import {
  PqcKeyPinConfigError,
  resolvePinnedMlDsa65PublicKey,
} from "../../../../src/lib/pqc-key-pins.mjs";
import { canManageNodeAdmin, canPublishOrSchedule } from "../../../../src/lib/rbac.ts";
import { readBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import { withSecurityHeaders } from "../../../_shared/security-headers.js";
import { ApplinsFetchError, fetchSafeApplinsJson } from "../../../_shared/applins-fetch.js";

const MAX_VERIFY_BODY_BYTES = 128 * 1024;

function json(body, status = 200) {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    })
  );
}

// v2.3.8: tier efectivo de un sobre portaless-plugin-signature/v2 ya verificado.
// Una firma v2 válida cuyo publisherDid pertenece a las raíces oficiales
// (SSOT src/lib/trust-roots.mjs, componer OFFICIAL_PLUGIN_SIGNING_DIDS) se
// promociona a "official"; las firmas v2 válidas de terceros quedan en
// "verified" y cualquier fallo en "invalid".
export function computeEffectiveTier(v2Result) {
  if (!v2Result || v2Result.ok !== true) return "invalid";
  const publisherDid = typeof v2Result.publisherDid === "string" ? v2Result.publisherDid : "";
  if (publisherDid && OFFICIAL_PLUGIN_SIGNING_DIDS.includes(publisherDid)) return "official";
  return "verified";
}

const KNOWN_ECOSYSTEM_PLUGINS = [
  {
    id: "@portaless/posse-syndicator",
    name: "POSSE Syndicator",
    source: "Integrado en el core",
    tier: "official",
  },
  {
    id: "@portaless/newsletter-plugin",
    name: "Newsletter Soberano",
    source: "Integrado en el core",
    tier: "official",
  },
  {
    id: "@portaless/commerce-plugin",
    name: "Commerce",
    source: "Integrado en el core",
    tier: "official",
  },
  {
    id: "portaless-plugin-forms",
    name: "Bandeja de Formularios (@portaless/plugin-forms)",
    // M-11: absorbido en geroiloyola/portaless-applins (Ola 3) y firmado con la
    // raíz oficial de Applins (SSOT src/lib/trust-roots.mjs), ya no con un DID
    // copiado a mano.
    source: "Applin del catálogo oficial firmado (portaless-plugin-signature/v2)",
    tier: "official",
    publisherDid: OFFICIAL_APPLINS_ROOT.publisherDid,
  },
];

export async function onRequestGet(context) {
  const { data } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canPublishOrSchedule(user.role)) {
    return json(
      { error: "forbidden", message: "Se requiere rol 'editor' o 'admin' para consultar el registro de confianza de plugins." },
      403
    );
  }

  const tiers = ["official", "certified", "verified", "community", "invalid"].map((tier) => ({
    tier,
    ...getTrustBadgeMeta(tier),
  }));

  const plugins = KNOWN_ECOSYSTEM_PLUGINS.map((plugin) => ({
    ...plugin,
    badge: getTrustBadgeMeta(plugin.tier),
  }));

  return json(
    {
      officialDids: [...OFFICIAL_PLUGIN_SIGNING_DIDS],
      tiers,
      plugins,
      canVerifyExternal: canManageNodeAdmin(user.role),
    },
    200
  );
}

export async function onRequestPost(context) {
  const { request, data } = context;
  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (!canManageNodeAdmin(user.role)) {
    return json(
      { error: "forbidden", message: "Solo 'admin' puede verificar bundles o firmas externas." },
      403
    );
  }

  let rawBody;
  try {
    rawBody = await readBodyLimited(request, MAX_VERIFY_BODY_BYTES);
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) {
      return json({ error: "payload_too_large", message: "El payload supera el límite de 128 KiB." }, 413);
    }
    return json({ error: "bad_request" }, 400);
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return json({ error: "invalid_json", message: "El cuerpo debe ser JSON válido." }, 400);
  }

  if (!payload || typeof payload !== "object") {
    return json({ error: "missing_manifest", message: "Se requiere un objeto 'manifest' válido." }, 400);
  }

  // v1.3.0: Verify an Applins repository index (inline JSON or remote HTTPS URL via anti-SSRF)
  if (payload.index || payload.repositoryUrl) {
    let indexDoc = payload.index;
    let fetchedUrl = null;
    if (!indexDoc && typeof payload.repositoryUrl === "string") {
      try {
        // SEC-06 (v1.3.2): en self-host se inyecta env.__PORTALESS_DIRECTORY_FETCHER
        // (DNS pinning del runtime Node); en workerd cae al fetch global.
        const fetched = await fetchSafeApplinsJson(payload.repositoryUrl, {
          env: context.env,
          fetchImpl: context.env?.__PORTALESS_DIRECTORY_FETCHER,
        });
        indexDoc = fetched.data;
        fetchedUrl = fetched.url;
      } catch (err) {
        if (err instanceof ApplinsFetchError) {
          return json({ ok: false, error: err.code, message: err.message }, err.status);
        }
        return json({ ok: false, error: "fetch_failed", message: "Could not fetch remote catalog." }, 502);
      }
    }
    // SEC-07a: verifyApplinsIndex exige `alg: "ed25519+ml-dsa-65"` de forma
    // intrinseca (`index_requires_hybrid_pqc`) y no acepta ningun flag del
    // cliente: `payload.requirePqc` no tiene efecto en esta rama.
    const indexResult = await verifyApplinsIndex(indexDoc, {
      expectedPublisherDid: typeof payload.expectedPublisherDid === "string" ? payload.expectedPublisherDid : null,
      expectedFingerprint: typeof payload.expectedFingerprint === "string" ? payload.expectedFingerprint : null,
      verifyMlDsa65: async (bytes, sig, pub) => verifyMlDsa65(bytes, sig, pub),
    });
    return json({ ok: indexResult.ok, url: fetchedUrl, index: indexResult }, 200);
  }

  // v1.3.0: Strict portaless-plugin-signature/v2 envelope verification.
  //
  // SEC-07a (v1.3.1): el requisito PQC NO es negociable por el cliente.
  // Antes, `payload.requirePqc === false` bajaba el requisito y un sobre v2
  // `alg: "ed25519"` (sin mitad ML-DSA-65) correctamente firmado se aceptaba
  // como `legacy_v1`. Ahora se fuerza `requirePqc: true` SIEMPRE: cualquier
  // sobre v2 degradado se rechaza fail-closed con `pqc_downgrade_rejected`.
  // La retrocompatibilidad de lectura para sobres v1 (p.ej.
  // portaless-plugin-forms) vive en la rama legacy de abajo, que no pasa
  // por este flag.
  if (payload.signatureEnvelope && payload.signatureEnvelope.schema === PLUGIN_SIGNATURE_V2_SCHEMA) {
    const v2Result = await verifyPluginSignature(payload.signatureEnvelope, {
      requirePqc: true,
      expectedMlDsa65PublicKey:
        typeof payload.expectedMlDsa65PublicKey === "string" ? payload.expectedMlDsa65PublicKey : null,
      verifyMlDsa65: async (bytes, sig, pub) => verifyMlDsa65(bytes, sig, pub),
    });
    const tier = computeEffectiveTier(v2Result);
    return json(
      {
        ok: v2Result.ok,
        result: {
          valid: v2Result.ok,
          effectiveTier: tier,
          trustTier: v2Result.trustTier,
          schema: v2Result.schema,
          alg: v2Result.alg,
          kid: v2Result.kid,
          publisherDid: v2Result.publisherDid,
          pluginId: v2Result.pluginId,
          version: v2Result.version,
          reasons: [v2Result.ok ? "verified_v2_hybrid_signature" : v2Result.reason],
        },
        badge: getTrustBadgeMeta(tier),
      },
      200
    );
  }

  if (!payload.manifest || typeof payload.manifest !== "object") {
    return json({ error: "missing_manifest", message: "Se requiere un objeto 'manifest' válido." }, 400);
  }

  // v0.9.0 PQC: sobre hibrido ed25519+ml-dsa-65 — fail-closed completo en el
  // nodo. El nucleo satelite solo valida Ed25519; aqui se verifican AMBAS
  // mitades sobre el mismo canonico v1 (la ML-DSA-65 exige @noble, que no
  // vive en sitios satelites estaticos). Sin mitad PQC valida: rechazado.
  //
  // v0.13.0 pinning: si el DID publicador tiene una clave ML-DSA-65 pineada
  // (PORTALESS_PQC_KEY_PINS), un sobre Ed25519-only se rechaza y la mitad PQC
  // se verifica contra la clave pineada, nunca contra la que el manifest
  // declare. Asi un CRQC no puede sustituir la clave del publicador.
  const envelope = payload.signatureEnvelope ?? null;
  const envelopeDid =
    typeof envelope?.publisherDid === "string" && envelope.publisherDid.trim()
      ? envelope.publisherDid.trim()
      : typeof payload.manifest?.publisher?.did === "string" && payload.manifest.publisher.did.trim()
        ? payload.manifest.publisher.did.trim()
        : null;
  let pinnedMlDsa65 = null;
  try {
    pinnedMlDsa65 = resolvePinnedMlDsa65PublicKey(context.env ?? {}, envelopeDid);
  } catch (error) {
    if (error instanceof PqcKeyPinConfigError) {
      return json({ error: "pqc_key_pins_misconfigured" }, 503);
    }
    throw error;
  }
  const hybridEnvelope =
    envelope && typeof envelope === "object" && envelope.algorithm === "ed25519+ml-dsa-65";

  if (pinnedMlDsa65 && !hybridEnvelope) {
    const edOnly = await verifyPluginTrust({
      manifest: payload.manifest,
      signatureEnvelope: envelope,
      fileContents:
        payload.fileContents && typeof payload.fileContents === "object"
          ? payload.fileContents
          : undefined,
    });
    return json(
      {
        ok: false,
        result: {
          ...edOnly,
          valid: false,
          effectiveTier: "invalid",
          reasons: [...edOnly.reasons, "pqc_required_for_pinned_did"],
        },
        badge: getTrustBadgeMeta("invalid"),
      },
      200
    );
  }

  if (hybridEnvelope) {
    if (typeof envelope.mlDsa65 !== "string" || !envelope.mlDsa65 || typeof envelope.mlDsa65PublicKey !== "string" || !envelope.mlDsa65PublicKey) {
      return json(
        {
          ok: false,
          result: { valid: false, effectiveTier: "invalid", reasons: ["pqc_hybrid_signature_incomplete"] },
          badge: getTrustBadgeMeta("invalid"),
        },
        200
      );
    }
    // 1) Mitad Ed25519 + logica de tiers/hashes del nucleo satelite.
    const edResult = await verifyPluginTrust({
      manifest: payload.manifest,
      signatureEnvelope: { ...envelope, algorithm: "Ed25519" },
      fileContents:
        payload.fileContents && typeof payload.fileContents === "object"
          ? payload.fileContents
          : undefined,
    });
    if (!edResult.valid) {
      return json({ ok: false, result: edResult, badge: getTrustBadgeMeta(edResult.effectiveTier) }, 200);
    }
    // 2) Mitad ML-DSA-65 sobre el MISMO canonico v1 (fail-closed).
    //    Con pin: la clave declarada debe ser la pineada y se verifica contra
    //    la pineada; sin pin se mantiene el comportamiento auto-afirmado.
    if (pinnedMlDsa65 && envelope.mlDsa65PublicKey !== pinnedMlDsa65) {
      return json(
        {
          ok: false,
          result: {
            ...edResult,
            valid: false,
            effectiveTier: "invalid",
            reasons: [...edResult.reasons, "pqc_pinned_key_mismatch"],
          },
          badge: getTrustBadgeMeta("invalid"),
        },
        200
      );
    }
    const mlOk = await verifyMlDsa65(
      buildPluginSignatureCanonical(envelope),
      envelope.mlDsa65,
      pinnedMlDsa65 ?? envelope.mlDsa65PublicKey
    );
    if (mlOk !== true) {
      const reason = mlOk === null ? "pqc_unavailable" : "pqc_ml_dsa65_invalid";
      return json(
        {
          ok: false,
          result: { ...edResult, valid: false, effectiveTier: "invalid", reasons: [reason] },
          badge: getTrustBadgeMeta("invalid"),
        },
        200
      );
    }
    const hybridResult = { ...edResult, reasons: [...edResult.reasons, "verified_hybrid_pqc_signature"] };
    return json({ ok: true, result: hybridResult, badge: getTrustBadgeMeta(hybridResult.effectiveTier) }, 200);
  }

  const result = await verifyPluginTrust({
    manifest: payload.manifest,
    signatureEnvelope: payload.signatureEnvelope ?? null,
    fileContents:
      payload.fileContents && typeof payload.fileContents === "object"
        ? payload.fileContents
        : undefined,
  });

  const badge = getTrustBadgeMeta(result.effectiveTier);
  return json({ ok: result.valid, result, badge }, 200);
}
