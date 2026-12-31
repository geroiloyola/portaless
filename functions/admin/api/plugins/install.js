// POST /admin/api/plugins/install -- instalador HTTP de plugins (Fase 11.2).
//
// DETRAS DE UN FLAG, APAGADO POR DEFECTO. Instalar por HTTP trae codigo
// ejecutable, y la revision externa del sandbox (ROADMAP Phase 3 item 5) sigue
// pendiente: con `PORTALESS_PLUGIN_INSTALLER` sin activar, este endpoint responde
// 404 (no revela que existe). No se anuncia.
//
// Principios (decididos en el plan de Fase 11.2):
//   - INSTALAR NO CONCEDE NADA. El registro guarda el plugin, pero el grant
//     efectivo sigue siendo `concedido ∩ manifiesto`: las capacidades se
//     aprueban en el Centro de Permisos, aparte.
//   - Step-up obligatorio (password + TOTP): es la accion mas sensible.
//   - El manifiesto va FIRMADO por el publicador (did:apw); se verifica contra
//     su identidad RESUELTA (5.1), no contra un hash servido por el mismo.
//     La firma cubre `requestedCapabilities` (ERRATA E-15): si no, un
//     "manifiesto firmado" no impediria cambiar lo que el plugin pide.
//   - INMUTABILIDAD: reinstalar la MISMA (publisher, name, version) con bytes
//     distintos falla (409). Si no, el hash guardado no protege nada.
//   - Al ACTUALIZAR: las capacidades REMOVIDAS se podan (revocan) y las
//     AMPLIADAS NO se auto-conceden; vuelven a revision (reconcileGrants).
//   - El codigo se guarda troceado (BLOB), con tope declarado. Nunca base64.
//   - §14.1: el manifiesto verificado viaja con el artefacto en
//     `plugin_artifacts` y el registro conserva la `version` activa, de modo
//     que `POST /admin/api/plugins/run` lo ejecuta desde la base sin depender
//     del filesystem (cierra el 503 de workerd).

import { resolveApwIdentity } from "@verared/apw/resolver";
import { verifyPluginManifest } from "@verared/apw/did-apw";
import { validateManifest, isEngineCompatible, CORE_VERSION } from "@portaless/plugin-sandbox/manifest-schema";
import { createPluginArtifactStore, sha256Hex, MAX_ARTIFACT_BYTES } from "@portaless/plugin-sandbox/plugin-artifacts";
import { createPluginRegistryStore } from "@portaless/plugin-sandbox/store-factory";
import { reconcileGrants } from "@portaless/plugin-sandbox/install-reconcile";
import { createPermissionStore } from "@portaless/permissions/store-factory";
import { AuthService } from "@portaless/auth/service";
import { createUsersStore, createSessionStore } from "@portaless/auth/store-factory";
import { emitActivity } from "@portaless/dashboard/activity";
import { createRateLimitStore } from "@portaless/auth/store-factory";
import { allowActionRequest } from "@portaless/auth/rate-limit";
import { clientIpFromHeaders } from "@portaless/auth/password-reset-rate-limit";
import { readBodyLimited, RequestBodyTooLargeError } from "../../../_shared/read-body-limited.js";
import { verifyPluginSignature, PLUGIN_SIGNATURE_V2_SCHEMA } from "../../../../src/lib/plugin-trust.ts";
import { verifyMlDsa65 } from "../../../_shared/pqc-hybrid.js";

const APW_DID_PREFIX = "did:apw:";
const DID_KEY_PREFIX = "did:key:z";
// Mismo patrón que run.js (PLUGIN_ID_RE) e isSafeUiIdentifier de
// @portaless/plugin-sdk/ui: identificador canónico seguro para pluginId.
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]*$/i;

/**
 * v2.4.1 — Identificador canónico del plugin: `manifest.id ?? manifest.name`.
 *
 * `manifest.name` puede ser un título humano ("Portaless Reading Badge",
 * "@portaless/plugin-forms"); el pluginId canónico DEBE ser un identificador
 * seguro. Fail-closed: si el candidato no pasa PLUGIN_ID_RE, la instalación
 * se rechaza 422 antes de persistir nada (antes se persistía con el título
 * como id y run.js lo rechazaba después, o peor, lo ejecutaba con un id roto).
 *
 * Devuelve { ok, pluginId, explicitId } — explicitId es el `id` declarado
 * (null cuando el canónico es `name`, retrocompat legacy total).
 */
function resolveCanonicalPluginId(manifest) {
  const explicitId =
    manifest && typeof manifest.id === "string" && manifest.id.trim().length > 0
      ? manifest.id.trim()
      : null;
  const candidate =
    explicitId ?? (manifest && typeof manifest.name === "string" ? manifest.name : "");
  if (!PLUGIN_ID_RE.test(candidate)) {
    return { ok: false, pluginId: null, explicitId: null };
  }
  return { ok: true, pluginId: candidate, explicitId };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function installerEnabled(env) {
  const v = env?.PORTALESS_PLUGIN_INSTALLER;
  return v === true || v === "1" || v === "true";
}

/**
 * DID de publicador válido para el instalador: did:apw:<dominio> (legacy) o
 * did:key:z... (sobres v2 híbridos). Rechaza cadenas vacías, con espacios
 * (leading/trailing/interiores) o esquemas desconocidos -- fail-closed.
 */
function isValidPublisherDid(publisher) {
  if (typeof publisher !== "string" || publisher.length === 0) return false;
  if (/\s/.test(publisher)) return false;
  if (publisher.startsWith(APW_DID_PREFIX)) return publisher.length > APW_DID_PREFIX.length;
  if (publisher.startsWith(DID_KEY_PREFIX)) return publisher.length > DID_KEY_PREFIX.length;
  return false;
}

/**
 * Comparación en tiempo constante de dos digests hex SHA-256 (mismo tamaño).
 * En Node usa crypto.timingSafeEqual; en workerd cae a la comparación estricta
 * de strings de igual longitud. Mismo helper que functions/admin/api/plugins/run.js.
 */
async function sha256HexEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  try {
    const { timingSafeEqual } = await import("node:crypto");
    const { Buffer } = await import("node:buffer");
    return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
  } catch {
    return a === b;
  }
}

/**
 * Rango de engines efectivo de una instalación: el manifiesto manda si declara
 * `engines.portaless`; si no, cae al `coreMinVersion` firmado del sobre v2.
 * Devuelve "" cuando ninguno declara rango (el caller fail-closed a 422).
 */
function effectiveEngineRange(manifest, envelope) {
  const fromManifest =
    manifest && typeof manifest.engines === "object" && manifest.engines !== null &&
    typeof manifest.engines.portaless === "string"
      ? manifest.engines.portaless.trim()
      : "";
  if (fromManifest) return fromManifest;
  const fromEnvelope =
    envelope && typeof envelope.plugin === "object" && envelope.plugin !== null &&
    typeof envelope.plugin.coreMinVersion === "string"
      ? envelope.plugin.coreMinVersion.trim()
      : "";
  return fromEnvelope;
}

// ---------------------------------------------------------------------------
// F-02: binding estricto de manifestJson.
// ---------------------------------------------------------------------------

/** Stringify estable (claves ordenadas recursivamente) para comparar JSON canónico. */
function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
    .join(",")}}`;
}

/**
 * Campos canónicos que DEBEN coincidir entre body.manifest y el manifiesto
 * verificado (manifestJson firmado): engines, requestedCapabilities (con
 * allowedHosts), entry, id, name y version. Devuelve la lista de campos que
 * difieren (vacía = igualdad canónica estricta).
 */
function manifestCanonicalMismatch(bodyManifest, parsedManifestJson) {
  const fields = ["id", "name", "version", "entry", "engines", "requestedCapabilities"];
  const diffs = [];
  for (const field of fields) {
    const a = bodyManifest?.[field];
    const b = parsedManifestJson?.[field];
    if (stableStringify(a ?? null) !== stableStringify(b ?? null)) diffs.push(field);
  }
  return diffs;
}

function peekJwsPayload(jws) {
  const part = String(jws).split(".")[1];
  if (!part) return null;
  const base64 = part.split("-").join("+").split("_").join("/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  return JSON.parse(atob(padded));
}

function peekJwsKid(jws) {
  try {
    const part = String(jws).split(".")[0];
    const base64 = part.split("-").join("+").split("_").join("/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const header = JSON.parse(atob(padded));
    return typeof header?.kid === "string" ? header.kid : null;
  } catch {
    return null;
  }
}

/**
 * Instalación con sobre portaless-plugin-signature/v2 (híbrido Ed25519 +
 * ML-DSA-65, publisher did:key:z...). Cierra los 3 bloqueadores del
 * instalador, todo fail-closed antes de persistir NADA:
 *
 *   1. engines: el rango efectivo (manifiesto ?? coreMinVersion firmado)
 *      debe existir y ser compatible con CORE_VERSION -> 422
 *      incompatible_core_engine. (Chequeo reject-only sobre datos crudos:
 *      solo puede RECHAZAR, nunca aceptar sin la verificación de firma.)
 *   2. files[].sha256: el SHA-256 de los bytes exactos recibidos (entry
 *      obligatorio; manifest.json cuando se proveen sus bytes) debe coincidir
 *      en tiempo constante con lo firmado -> 422 signed_entry_missing /
 *      artifact_hash_mismatch.
 *   3. Firma v2 obligatoria con requirePqc: true (sin downgrade a
 *      Ed25519-only) y verificador ML-DSA-65 real; coherencia estricta
 *      manifiesto <-> signature.plugin (id, version, capabilities exactas).
 *
 * El flag PORTALESS_PLUGIN_INSTALLER, el rol admin, el rate-limit y el
 * step-up ya se aplicaron en onRequestPost antes de llegar aquí.
 */
async function installV2({ env, body, user, code, envelope }) {
  const manifest = body.manifest;

  // (0) Identificador canónico (v2.4.1): manifest.id ?? manifest.name,
  // validado fail-closed contra PLUGIN_ID_RE antes de persistir nada.
  const resolved = resolveCanonicalPluginId(manifest);
  if (!resolved.ok) {
    return json(
      {
        error: "invalid_plugin_id",
        message: "El identificador canónico del plugin (manifest.id ?? manifest.name) debe cumplir /^[a-z0-9][a-z0-9._-]*$/i (sin espacios, sin '@' inicial de scope npm). Declara `manifest.id` con un id seguro.",
      },
      422
    );
  }
  const pluginId = resolved.pluginId;

  // (1) engines — reject-only sobre datos crudos (nunca acepta sin firma).
  const engineRange = effectiveEngineRange(manifest, envelope);
  if (!engineRange || !isEngineCompatible(engineRange, CORE_VERSION)) {
    return json(
      {
        error: "incompatible_core_engine",
        message: `El plugin declara Portaless '${engineRange || "(sin rango de engines)"}' y este core es ${CORE_VERSION}.`,
      },
      422
    );
  }

  // (3a) Firma híbrida v2 obligatoria: requirePqc true (rechaza downgrade a
  // Ed25519-only y key_did_mismatch) + verificador ML-DSA-65 real.
  const verified = await verifyPluginSignature(envelope, {
    requirePqc: true,
    verifyMlDsa65: async (bytes, sig, pub) => verifyMlDsa65(bytes, sig, pub),
  });
  if (!verified.ok) {
    return json({ error: "invalid_plugin_signature", reason: verified.reason }, 422);
  }

  // (3b) Publisher: did:key:z válido (el sobre v2 se verifica contra did:key).
  const publisher = typeof verified.publisherDid === "string" && verified.publisherDid ? verified.publisherDid : envelope.publisherDid;
  if (!isValidPublisherDid(publisher) || !publisher.startsWith(DID_KEY_PREFIX)) {
    return json(
      { error: "invalid_publisher", message: "En sobres v2, `publisherDid` debe ser un did:key:z... válido (sin espacios)." },
      422
    );
  }

  // (3c) Coherencia estricta manifiesto <-> signature.plugin.
  const pluginMeta = envelope.plugin;
  const manifestCaps = Array.isArray(manifest.requestedCapabilities)
    ? manifest.requestedCapabilities.map((c) => (c && typeof c === "object" ? c.id : undefined))
    : [];
  const signedCaps = pluginMeta && Array.isArray(pluginMeta.capabilities) ? pluginMeta.capabilities : null;
  const coherenceErrors = [];
  if (!pluginMeta || typeof pluginMeta !== "object" || Array.isArray(pluginMeta)) {
    coherenceErrors.push("signature.plugin ausente o inválido");
  } else {
    if (pluginMeta.id !== pluginId) {
      coherenceErrors.push(`id: firmado '${String(pluginMeta.id)}' != canónico '${String(pluginId)}' (manifest.id ?? manifest.name)`);
    }
    if (pluginMeta.version !== manifest.version) {
      coherenceErrors.push(`version: firmada '${String(pluginMeta.version)}' != manifiesto '${String(manifest.version)}'`);
    }
    if (!signedCaps || JSON.stringify([...signedCaps].sort()) !== JSON.stringify([...manifestCaps].sort())) {
      coherenceErrors.push("capabilities: las firmadas no coinciden exactamente con requestedCapabilities del manifiesto");
    }
  }
  if (coherenceErrors.length > 0) {
    return json({ error: "manifest_signature_mismatch", details: coherenceErrors }, 422);
  }

  // Manifiesto persistido: preserva engines (bloqueador 1), el `id` canónico
  // (v2.4.1) y pasa validateManifest.
  const manifestPayload = {
    ...(resolved.explicitId ? { id: resolved.explicitId } : {}),
    name: manifest.name,
    version: manifest.version,
    entry: manifest.entry,
    runtime: manifest.runtime,
    requestedCapabilities: manifest.requestedCapabilities,
    ...(manifest.engines && typeof manifest.engines === "object" && !Array.isArray(manifest.engines)
      ? { engines: { ...manifest.engines } }
      : {}),
    ...(typeof manifest.description === "string" && manifest.description.length > 0
      ? { description: manifest.description }
      : {}),
  };
  const validation = validateManifest(manifestPayload);
  if (!validation.valid) {
    return json({ error: "invalid_manifest", details: validation.errors }, 400);
  }

  // Bytes del artefacto + tope declarado.
  const codeBytes = new TextEncoder().encode(code);
  if (codeBytes.byteLength > MAX_ARTIFACT_BYTES) {
    return json({ error: "artifact_too_large", message: `El codigo supera el tope de ${MAX_ARTIFACT_BYTES} bytes.` }, 413);
  }
  const codeHash = await sha256Hex(codeBytes);

  // (2) Binding files[].sha256 contra los bytes reales recibidos.
  const files = Array.isArray(envelope.files) ? envelope.files : [];
  const entryPath = typeof manifest.entry === "string" ? manifest.entry : "";
  const signedEntry = files.find((f) => f && typeof f === "object" && !Array.isArray(f) && f.path === entryPath);
  if (!signedEntry || typeof signedEntry.sha256 !== "string") {
    return json(
      {
        error: "signed_entry_missing",
        message: `El sobre firmado no cubre el archivo entry '${entryPath}' en files[].sha256.`,
      },
      422
    );
  }
  if (!(await sha256HexEqual(codeHash, signedEntry.sha256))) {
    return json(
      {
        error: "artifact_hash_mismatch",
        message: `El SHA-256 del código recibido no coincide con el digest firmado para '${entryPath}'.`,
      },
      422
    );
  }
  // F-02: binding estricto de manifest.json. Si el sobre firmado cubre
  // 'manifest.json' en files[], los bytes del manifiesto (body.manifestJson)
  // son OBLIGATORIOS. Si se proveen, deben estar cubiertos por files[] y
  // coincidir en tiempo constante, y body.manifest debe ser canónicamente
  // IGUAL al manifiesto verificado (engines, requestedCapabilities con
  // allowedHosts, entry, id, name y version) -- si no, 422 manifest_body_mismatch.
  const signedManifestFile = files.find(
    (f) => f && typeof f === "object" && !Array.isArray(f) && f.path === "manifest.json"
  );
  if (signedManifestFile && typeof body.manifestJson !== "string") {
    return json(
      {
        error: "manifest_json_required",
        message: "El sobre firmado cubre 'manifest.json' en files[]: se requiere body.manifestJson con los bytes exactos firmados.",
      },
      422
    );
  }
  if (typeof body.manifestJson === "string") {
    if (!signedManifestFile || typeof signedManifestFile.sha256 !== "string") {
      return json(
        {
          error: "signed_entry_missing",
          message: "Se proveyó `manifestJson` pero el sobre no cubre 'manifest.json' en files[].sha256.",
        },
        422
      );
    }
    const manifestJsonHash = await sha256Hex(new TextEncoder().encode(body.manifestJson));
    if (!(await sha256HexEqual(manifestJsonHash, signedManifestFile.sha256))) {
      return json(
        {
          error: "artifact_hash_mismatch",
          message: "El SHA-256 de `manifestJson` no coincide con el digest firmado para 'manifest.json'.",
        },
        422
      );
    }
    let parsedManifestJson;
    try {
      parsedManifestJson = JSON.parse(body.manifestJson);
    } catch {
      return json({ error: "invalid_manifest_json", message: "body.manifestJson no es JSON válido." }, 422);
    }
    const mismatchFields = manifestCanonicalMismatch(manifest, parsedManifestJson);
    if (mismatchFields.length > 0) {
      return json(
        {
          error: "manifest_body_mismatch",
          message: `body.manifest difiere del manifiesto firmado (manifestJson) en: ${mismatchFields.join(", ")}.`,
          details: mismatchFields,
        },
        422
      );
    }
  }

  // Inmutabilidad (409) e identidad (publisher, pluginId canónico, version) —
  // mismo contrato que la ruta legacy did:apw. El artefacto se clavea por el
  // pluginId canónico (v2.4.1), no por el título humano de manifest.name.
  const artifacts = await createPluginArtifactStore(env);
  const existing = await artifacts.getMeta(publisher, pluginId, manifest.version);
  if (existing && existing.codeHash !== codeHash) {
    return json(
      {
        error: "immutable_version_conflict",
        message: "Esa (publisher, pluginId, version) ya existe con otro hash de codigo. Publica una version nueva.",
      },
      409
    );
  }
  if (existing?.manifest && JSON.stringify(existing.manifest) !== JSON.stringify(manifestPayload)) {
    return json(
      {
        error: "immutable_version_conflict",
        message: "Esa (publisher, pluginId, version) ya existe con otro manifiesto. Publica una version nueva.",
      },
      409
    );
  }

  // F-04: cambio de publisher — se evalúa ANTES de persistir nada. Si el
  // plugin ya existía con otro author, los grants previos NUNCA se heredan:
  // sin confirmación explícita se rechaza 409 publisher_changed; con
  // allowPublisherTransfer === true se instala pero TODO lo previo se revoca.
  const registry = await createPluginRegistryStore(env);
  const previous = await registry.get(pluginId);
  const publisherChanged = Boolean(previous?.author && previous.author !== publisher);
  if (publisherChanged && body?.allowPublisherTransfer !== true) {
    return json(
      {
        error: "publisher_changed",
        message: `El plugin '${pluginId}' ya está registrado por '${previous.author}'. La transferencia de publisher requiere body.allowPublisherTransfer === true explícito (y aun así los grants previos se revocan para exigir re-aprobación).`,
      },
      409
    );
  }

  await artifacts.put({
    publisher,
    name: pluginId,
    version: manifest.version,
    code: codeBytes,
    codeHash,
    manifest: manifestPayload,
  });

  const nowIso = new Date().toISOString();
  await registry.register({
    pluginId,
    displayName: manifest.name,
    author: publisher,
    version: manifest.version,
    // SEC-05: el hash del artefacto queda registrado para que el fallback a
    // disco de plugins/run.js pueda verificarlo fail-closed.
    codeHash,
    sourceType: body?.sourceType === "open" ? "open" : "closed",
    requestedCapabilities: manifest.requestedCapabilities,
    registeredAt: previous?.registeredAt ?? nowIso,
    installedAt: nowIso,
    active: true,
  });

  // Reconciliacion: podar capacidades removidas, marcar las ampliadas para
  // revision. NUNCA auto-conceder.
  const permStore = await createPermissionStore(env);
  const subject = { type: "plugin", id: pluginId, displayName: manifest.name };
  const currentGrants = (await permStore.getGrantsFor(subject)).filter((g) => g.granted).map((g) => g.capabilityId);
  const reconcile = publisherChanged
    ? {
        // F-04: transferencia confirmada — keep vacío, todo lo previo podado y
        // todas las capacidades solicitadas vuelven a revisión humana.
        keep: [],
        prune: [...currentGrants],
        needsReview: [
          ...new Set(
            (Array.isArray(manifest.requestedCapabilities) ? manifest.requestedCapabilities : [])
              .map((c) => (c && typeof c === "object" ? c.id : c))
              .filter((id) => typeof id === "string")
          ),
        ].sort(),
      }
    : reconcileGrants(previous?.requestedCapabilities ?? [], manifest.requestedCapabilities, currentGrants);
  for (const capabilityId of reconcile.prune) {
    await permStore.setGrant({ subject, capabilityId, granted: false, grantedBy: user.username });
  }

  await emitActivity(env, {
    kind: "plugin.installed",
    actor: user.username,
    subject: pluginId,
    detail: `${publisher}@${manifest.version}`,
  });

  return json(
    {
      ok: true,
      plugin: { pluginId, publisher, name: manifest.name, version: manifest.version, codeHash },
      grants: { keep: reconcile.keep, pruned: reconcile.prune, needsReview: reconcile.needsReview },
    },
    200
  );
}

export async function onRequestPost(context) {
  const { request, data, env } = context;

  if (!installerEnabled(env)) {
    // Fail-closed y sin filtrar informacion: sin el flag, la ruta no existe.
    return json({ error: "not_found" }, 404);
  }

  const user = data?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);
  if (user.role !== "admin") {
    return json({ error: "forbidden", message: `El rol '${user.role}' no puede instalar plugins. Se requiere rol 'admin'.` }, 403);
  }

  const rateLimits = await createRateLimitStore(env);
  const allowed = await allowActionRequest(rateLimits, {
    action: "plugin-install",
    ip: clientIpFromHeaders(request.headers, env),
    actor: user.username ?? user.email ?? "admin",
    ipLimit: 10,
    actorLimit: 5,
    windowMs: 60 * 60 * 1000,
  });
  if (!allowed) return json({ error: "rate_limited" }, 429);

  let body;
  try {
    body = JSON.parse(await readBodyLimited(request, MAX_ARTIFACT_BYTES + 128 * 1024));
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return json({ error: "request_too_large" }, 413);
    return json({ error: "invalid_json_body" }, 400);
  }

  const jws = typeof body?.manifest === "string" ? body.manifest : null;
  const v2Envelope =
    body?.signature && typeof body.signature === "object" && !Array.isArray(body.signature) &&
    body.signature.schema === PLUGIN_SIGNATURE_V2_SCHEMA
      ? body.signature
      : null;
  const code = body?.code;
  const password = typeof body?.password === "string" ? body.password : undefined;
  const totpCode = typeof body?.totpCode === "string" ? body.totpCode : undefined;

  if (!v2Envelope && (typeof jws !== "string" || !jws.trim())) {
    return json({ error: "missing_manifest", message: "Se requiere `manifest`: el JWS firmado por el publicador (did:apw) o, para sobres v2, el objeto JSON del manifiesto junto a `signature` (portaless-plugin-signature/v2)." }, 400);
  }
  if (v2Envelope && (!body?.manifest || typeof body.manifest !== "object" || Array.isArray(body.manifest))) {
    return json({ error: "invalid_manifest", message: "En instalaciones v2, `manifest` debe ser el objeto JSON del manifiesto (junto a `signature` con el sobre portaless-plugin-signature/v2)." }, 400);
  }
  if (typeof code !== "string" || code.length === 0) {
    return json({ error: "missing_code", message: "Se requiere `code` (el codigo del plugin)." }, 400);
  }

  // Step-up: una sesion robada sola no instala codigo ejecutable.
  const auth = new AuthService(await createUsersStore(env), await createSessionStore(env));
  const check = await auth.verifyStepUp(user.username, { password, totpCode });
  if (!check.ok) {
    return json({ error: "step_up_failed", reason: check.reason }, 401);
  }

  // Ruta v2 (sobre portaless-plugin-signature/v2 + did:key:z...).
  if (v2Envelope) {
    return installV2({ env, body, user, code, envelope: v2Envelope });
  }

  // Publicador: se lee del payload SIN verificar solo para saber a quien
  // resolver; la verificacion real es contra esa identidad resuelta.
  let publisher;
  try {
    publisher = peekJwsPayload(jws.trim())?.publisher;
  } catch {
    return json({ error: "malformed_manifest" }, 400);
  }
  if (typeof publisher !== "string" || !publisher.startsWith(APW_DID_PREFIX)) {
    return json({ error: "invalid_publisher", message: "`publisher` debe ser un did:apw:<dominio>." }, 400);
  }
  const publisherDomain = publisher.slice(APW_DID_PREFIX.length);

  const identity = await resolveApwIdentity(publisherDomain, fetch);
  if (!identity.verified || !identity.didDocument) {
    return json({ error: "publisher_unresolvable", reason: identity.reason }, 403);
  }
  const publicKeyJwk = identity.didDocument.verificationMethod?.[0]?.publicKeyJwk;
  const kid = peekJwsKid(jws.trim());
  if (!kid) return json({ error: "malformed_manifest" }, 400);

  const verified = await verifyPluginManifest(jws.trim(), { publicKeyJwk, kid, publisher: identity.did });
  if (!verified.ok) {
    return json({ error: "invalid_manifest_signature", reason: verified.reason }, 400);
  }

  const manifest = verified.document.manifest;
  // v2.4.1: identificador canónico también en la ruta legacy did:apw
  // (manifest.id ?? manifest.name, fail-closed contra PLUGIN_ID_RE).
  const resolved = resolveCanonicalPluginId(manifest);
  if (!resolved.ok) {
    return json(
      {
        error: "invalid_plugin_id",
        message: "El identificador canónico del plugin (manifest.id ?? manifest.name) debe cumplir /^[a-z0-9][a-z0-9._-]*$/i. Declara `manifest.id` con un id seguro.",
      },
      422
    );
  }
  const pluginId = resolved.pluginId;
  // Bloqueador 1: preserva engines en el manifiesto persistido (antes se
  // descartaba) y valida la compatibilidad con este core cuando se declara.
  // Los manifiestos legacy sin engines siguen instalando (retrocompatibilidad
  // de callers did:apw); los que declaran un rango incompatible fallan 422.
  const legacyEngineRange =
    manifest.engines && typeof manifest.engines === "object" && typeof manifest.engines.portaless === "string"
      ? manifest.engines.portaless.trim()
      : "";
  if (legacyEngineRange && !isEngineCompatible(legacyEngineRange, CORE_VERSION)) {
    return json(
      {
        error: "incompatible_core_engine",
        message: `El plugin declara Portaless '${legacyEngineRange}' y este core es ${CORE_VERSION}.`,
      },
      422
    );
  }
  const manifestPayload = {
    ...(resolved.explicitId ? { id: resolved.explicitId } : {}),
    name: manifest.name,
    version: manifest.version,
    entry: manifest.entry,
    runtime: manifest.runtime,
    requestedCapabilities: manifest.requestedCapabilities,
    ...(manifest.engines && typeof manifest.engines === "object" && !Array.isArray(manifest.engines)
      ? { engines: { ...manifest.engines } }
      : {}),
    ...(typeof manifest.description === "string" && manifest.description.length > 0
      ? { description: manifest.description }
      : {}),
  };
  const validation = validateManifest(manifestPayload);
  if (!validation.valid) {
    return json({ error: "invalid_manifest", details: validation.errors }, 400);
  }

  const codeBytes = new TextEncoder().encode(code);
  if (codeBytes.byteLength > MAX_ARTIFACT_BYTES) {
    return json({ error: "artifact_too_large", message: `El codigo supera el tope de ${MAX_ARTIFACT_BYTES} bytes.` }, 413);
  }
  const codeHash = await sha256Hex(codeBytes);

  const artifacts = await createPluginArtifactStore(env);
  const existing = await artifacts.getMeta(identity.did, pluginId, manifest.version);
  if (existing && existing.codeHash !== codeHash) {
    return json(
      {
        error: "immutable_version_conflict",
        message: "Esa (publisher, pluginId, version) ya existe con otro hash de codigo. Publica una version nueva.",
      },
      409
    );
  }
  if (existing?.manifest && JSON.stringify(existing.manifest) !== JSON.stringify(manifestPayload)) {
    return json(
      {
        error: "immutable_version_conflict",
        message: "Esa (publisher, pluginId, version) ya existe con otro manifiesto. Publica una version nueva.",
      },
      409
    );
  }

  // F-04: cambio de publisher (misma regla que la ruta v2), antes de persistir.
  const registry = await createPluginRegistryStore(env);
  const previous = await registry.get(pluginId);
  const publisherChanged = Boolean(previous?.author && previous.author !== identity.did);
  if (publisherChanged && body?.allowPublisherTransfer !== true) {
    return json(
      {
        error: "publisher_changed",
        message: `El plugin '${pluginId}' ya está registrado por '${previous.author}'. La transferencia de publisher requiere body.allowPublisherTransfer === true explícito (y aun así los grants previos se revocan para exigir re-aprobación).`,
      },
      409
    );
  }

  await artifacts.put({
    publisher: identity.did,
    name: pluginId,
    version: manifest.version,
    code: codeBytes,
    codeHash,
    manifest: manifestPayload,
  });

  const nowIso = new Date().toISOString();
  await registry.register({
    pluginId,
    displayName: manifest.name,
    author: identity.did,
    version: manifest.version,
    // SEC-05: el hash del artefacto queda registrado para que el fallback a
    // disco de plugins/run.js pueda verificarlo fail-closed.
    codeHash,
    sourceType: body?.sourceType === "open" ? "open" : "closed",
    requestedCapabilities: manifest.requestedCapabilities,
    registeredAt: previous?.registeredAt ?? nowIso,
    installedAt: nowIso,
    active: true,
  });

  // Reconciliacion: podar capacidades removidas, marcar las ampliadas para
  // revision. NUNCA auto-conceder.
  const permStore = await createPermissionStore(env);
  const subject = { type: "plugin", id: pluginId, displayName: manifest.name };
  const currentGrants = (await permStore.getGrantsFor(subject)).filter((g) => g.granted).map((g) => g.capabilityId);
  const reconcile = publisherChanged
    ? {
        // F-04: transferencia confirmada — keep vacío, todo lo previo podado y
        // todas las capacidades solicitadas vuelven a revisión humana.
        keep: [],
        prune: [...currentGrants],
        needsReview: [
          ...new Set(
            (Array.isArray(manifest.requestedCapabilities) ? manifest.requestedCapabilities : [])
              .map((c) => (c && typeof c === "object" ? c.id : c))
              .filter((id) => typeof id === "string")
          ),
        ].sort(),
      }
    : reconcileGrants(previous?.requestedCapabilities ?? [], manifest.requestedCapabilities, currentGrants);
  for (const capabilityId of reconcile.prune) {
    await permStore.setGrant({ subject, capabilityId, granted: false, grantedBy: user.username });
  }

  await emitActivity(env, {
    kind: "plugin.installed",
    actor: user.username,
    subject: pluginId,
    detail: `${identity.did}@${manifest.version}`,
  });

  return json(
    {
      ok: true,
      plugin: { pluginId, publisher: identity.did, name: manifest.name, version: manifest.version, codeHash },
      grants: { keep: reconcile.keep, pruned: reconcile.prune, needsReview: reconcile.needsReview },
    },
    200
  );
}
