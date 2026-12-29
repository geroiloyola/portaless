// v0.14.0 (Fase R3) — Key Event Log de did:apw: log append-only del ciclo de
// vida de claves (inception / rotation / revocation), al estilo KERI y
// did:webvh pero con la criptografia hibrida del Core.
//
// Invariantes (todas fail-closed):
//   - El primer evento es `inception` con seq 0 y sin `prevEventHash`.
//   - Cada evento enlaza el hash del anterior (`prevEventHash` -> `eventHash`)
//     y su `seq` es contiguo: falta un evento o sobra uno => rechazo.
//   - `nextKeyCommitment` compromete ANTES de rotar la huella del bundle
//     publico siguiente (SHA-256). Una rotacion que revele otra clave no
//     coincide con el compromiso y se rechaza: no se puede sustituir la clave
//     "prometida" por la del atacante.
//   - Las transiciones van firmadas: inception por la clave entrante; rotation
//     por la saliente Y la entrante; revocation por una clave activa.
//   - Una clave revocada no puede firmar transiciones posteriores, pero el
//     historial previo sigue siendo auditable (no se reescribe).
//
// Modulo puro salvo Web Crypto y @noble (carga perezosa): lo consumen los tests,
// functions/_shared/did-key-log.js y scripts/ (vectores cross-language).

import {
  base64UrlToBytes,
  bytesToBase64Url,
  domainSeparatedMessage,
  verifyMlDsa65,
} from "./hybrid.js";

export const DID_KEY_LOG_VERSION = "apw-did-key-log/v1";
export const DID_KEY_LOG_DOMAIN = "apw-did-key-log";
export const DID_KEY_EVENT_TYPES = Object.freeze(["inception", "rotation", "revocation"] as const);

export type DidKeyEventType = (typeof DID_KEY_EVENT_TYPES)[number];
export type DidKeyAlg = "ed25519" | "ml-dsa-65";

export interface DidKeyBundle {
  ed25519PublicKey?: string | null;
  mlDsa65PublicKey?: string | null;
}

export interface DidKeySignature {
  keyId: string;
  alg: DidKeyAlg;
  signature: string;
}

export interface DidKeySignatureEnvelope {
  version: typeof DID_KEY_LOG_VERSION;
  signatures: DidKeySignature[];
}

export interface DidKeyEvent extends DidKeyBundle {
  seq: number;
  did: string;
  eventType: DidKeyEventType;
  prevEventHash: string | null;
  nextKeyCommitment: string | null;
  reason: string | null;
  signatureJson: string;
  occurredAt: string;
  eventHash: string;
}

export interface DidKeySigner {
  keyId: string;
  alg: DidKeyAlg;
  signBytes: (bytes: Uint8Array) => Promise<Uint8Array> | Uint8Array;
}

export interface DidKeyActiveKey extends DidKeyBundle {
  keyId: string;
  seq: number;
}

export type DidKeyLogReason =
  | "ok"
  | "empty_log"
  | "invalid_event_shape"
  | "unexpected_event_type"
  | "seq_not_contiguous"
  | "prev_hash_mismatch"
  | "event_hash_mismatch"
  | "missing_inception"
  | "did_mismatch"
  | "next_key_commitment_mismatch"
  | "missing_next_key_commitment"
  | "signature_envelope_invalid"
  | "signature_missing"
  | "hybrid_signature_incomplete"
  | "signature_invalid"
  | "signature_key_not_allowed"
  | "pqc_unavailable"
  | "key_revoked"
  | "no_active_keys";

export interface DidKeyLogResult {
  valid: boolean;
  reason: DidKeyLogReason;
  detail?: string;
  activeKeys: DidKeyActiveKey[];
  revokedKeys: DidKeyActiveKey[];
  historyLength: number;
  lastEventHash: string | null;
}

const HEX_RE = /^[0-9a-f]{64}$/;
const textEncoder = new TextEncoder();

function fail(reason: DidKeyLogReason, detail?: string, historyLength = 0): DidKeyLogResult {
  return {
    valid: false,
    reason,
    detail,
    activeKeys: [],
    revokedKeys: [],
    historyLength,
    lastEventHash: null,
  };
}

/** JSON canonico determinista (claves ordenadas, sin espacios). */
export function canonicalJsonStable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJsonStable(item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJsonStable(item)}`).join(",")}}`;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", textEncoder.encode(text)));
  let out = "";
  for (const byte of digest) out += byte.toString(16).padStart(2, "0");
  return out;
}

/** Campos semanticos de la transicion: lo que firman las claves. */
export function didKeyEventPayload(event: DidKeyBundle & {
  seq: number;
  did: string;
  eventType: DidKeyEventType;
  prevEventHash: string | null;
  nextKeyCommitment: string | null;
  reason: string | null;
  occurredAt: string;
}): string {
  return canonicalJsonStable({
    seq: event.seq,
    did: event.did,
    eventType: event.eventType,
    prevEventHash: event.prevEventHash ?? null,
    ed25519PublicKey: event.ed25519PublicKey ?? null,
    mlDsa65PublicKey: event.mlDsa65PublicKey ?? null,
    nextKeyCommitment: event.nextKeyCommitment ?? null,
    reason: event.reason ?? null,
    occurredAt: event.occurredAt,
  });
}

/** Hash del evento: cubre el payload Y el sobre de firmas (sin circularidad). */
export async function didKeyEventHash(
  event: DidKeyBundle & {
    seq: number;
    did: string;
    eventType: DidKeyEventType;
    prevEventHash: string | null;
    nextKeyCommitment: string | null;
    reason: string | null;
    occurredAt: string;
    signatureJson: string;
  }
): Promise<string> {
  return sha256Hex(
    canonicalJsonStable({
      payload: didKeyEventPayload(event),
      signatureJson: event.signatureJson,
    })
  );
}

/** Huella del bundle publico siguiente (lo que se compromete antes de rotar). */
export async function computeKeyCommitment(bundle: DidKeyBundle): Promise<string> {
  return sha256Hex(
    canonicalJsonStable({
      ed25519PublicKey: bundle.ed25519PublicKey ?? null,
      mlDsa65PublicKey: bundle.mlDsa65PublicKey ?? null,
    })
  );
}

/**
 * Firma una transicion con las claves indicadas y devuelve el evento completo
 * (con `signatureJson` y `eventHash`). El `eventHash` se calcula DESPUES de
 * firmar, porque el sobre de firmas forma parte de la huella.
 */
export async function signDidKeyEvent(
  event: DidKeyBundle & {
    seq: number;
    did: string;
    eventType: DidKeyEventType;
    prevEventHash: string | null;
    nextKeyCommitment: string | null;
    reason?: string | null;
    occurredAt: string;
  },
  signers: DidKeySigner[]
): Promise<DidKeyEvent> {
  if (!Array.isArray(signers) || signers.length === 0) {
    throw new Error("signDidKeyEvent: at least one signer is required");
  }
  const payload = didKeyEventPayload({ ...event, reason: event.reason ?? null });
  const message = domainSeparatedMessage(DID_KEY_LOG_DOMAIN, payload);
  const signatures: DidKeySignature[] = [];
  for (const signer of signers) {
    const raw = new Uint8Array(await signer.signBytes(message));
    signatures.push({ keyId: signer.keyId, alg: signer.alg, signature: bytesToBase64Url(raw) });
  }
  const envelope: DidKeySignatureEnvelope = { version: DID_KEY_LOG_VERSION, signatures };
  const withSignature = {
    ...event,
    reason: event.reason ?? null,
    signatureJson: JSON.stringify(envelope),
  };
  return { ...withSignature, eventHash: await didKeyEventHash(withSignature) };
}

/** Firma Ed25519 (Web Crypto) con una clave privada en JWK. */
export function createEd25519DidKeySigner(keyId: string, privateKeyJwk: JsonWebKey): DidKeySigner {
  return {
    keyId,
    alg: "ed25519",
    async signBytes(bytes) {
      const key = await crypto.subtle.importKey("jwk", privateKeyJwk, { name: "Ed25519" } as Algorithm, false, ["sign"]);
      const sig = await crypto.subtle.sign("Ed25519", key, bytes as unknown as BufferSource);
      return new Uint8Array(sig);
    },
  };
}

async function importEd25519Public(publicKeyB64u: string): Promise<CryptoKey | null> {
  const raw = base64UrlToBytes(publicKeyB64u);
  if (!raw || raw.length !== 32) return null;
  try {
    return await crypto.subtle.importKey("raw", raw as unknown as BufferSource, { name: "Ed25519" } as Algorithm, false, ["verify"]);
  } catch {
    return null;
  }
}

function parseSignatureEnvelope(signatureJson: string): DidKeySignatureEnvelope | null {
  try {
    const parsed = JSON.parse(signatureJson);
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.version !== DID_KEY_LOG_VERSION) return null;
    if (!Array.isArray(parsed.signatures) || parsed.signatures.length === 0) return null;
    for (const entry of parsed.signatures) {
      if (!entry || typeof entry !== "object") return null;
      if (typeof entry.keyId !== "string" || !entry.keyId) return null;
      if (entry.alg !== "ed25519" && entry.alg !== "ml-dsa-65") return null;
      if (typeof entry.signature !== "string" || !entry.signature) return null;
    }
    return parsed as DidKeySignatureEnvelope;
  } catch {
    return null;
  }
}

interface KeyCandidate {
  keyId: string;
  alg: DidKeyAlg;
  publicKey: string;
}

function candidatesFromBundle(bundle: DidKeyBundle, did: string, seq: number): KeyCandidate[] {
  const out: KeyCandidate[] = [];
  if (typeof bundle.ed25519PublicKey === "string" && bundle.ed25519PublicKey) {
    out.push({ keyId: `${did}#key-${seq + 1}`, alg: "ed25519", publicKey: bundle.ed25519PublicKey });
  }
  if (typeof bundle.mlDsa65PublicKey === "string" && bundle.mlDsa65PublicKey) {
    out.push({ keyId: `${did}#key-${seq + 1}-mldsa65`, alg: "ml-dsa-65", publicKey: bundle.mlDsa65PublicKey });
  }
  return out;
}

async function verifySignature(
  payload: string,
  entry: DidKeySignature,
  candidate: KeyCandidate
): Promise<boolean | null> {
  const message = domainSeparatedMessage(DID_KEY_LOG_DOMAIN, payload);
  if (candidate.alg === "ed25519") {
    const key = await importEd25519Public(candidate.publicKey);
    const sig = base64UrlToBytes(entry.signature);
    if (!key || !sig) return false;
    try {
      return await crypto.subtle.verify("Ed25519", key, sig as unknown as BufferSource, message as unknown as BufferSource);
    } catch {
      return false;
    }
  }
  return verifyMlDsa65(message, entry.signature, candidate.publicKey);
}

function isBundleKey(bundle: DidKeyBundle, publicKey: string): boolean {
  return bundle.ed25519PublicKey === publicKey || bundle.mlDsa65PublicKey === publicKey;
}

function requiredAlgsForBundle(bundle: DidKeyBundle): DidKeyAlg[] {
  const algs: DidKeyAlg[] = [];
  if (typeof bundle.ed25519PublicKey === "string" && bundle.ed25519PublicKey) algs.push("ed25519");
  if (typeof bundle.mlDsa65PublicKey === "string" && bundle.mlDsa65PublicKey) algs.push("ml-dsa-65");
  return algs;
}

function verifyBundleSigned(
  required: DidKeyAlg[],
  verified: Set<DidKeyAlg>
): "ok" | "signature_missing" | "hybrid_signature_incomplete" {
  if (required.length === 0 || verified.size === 0) return "signature_missing";
  const allPresent = required.every((alg) => verified.has(alg));
  if (!allPresent) {
    return required.length > 1 ? "hybrid_signature_incomplete" : "signature_missing";
  }
  return "ok";
}

/**
 * Verifica un Key Event Log completo y calcula el estado efectivo.
 * Falla cerrado ante cualquier hueco, alteracion o violacion de compromiso.
 */
export async function verifyDidKeyLog(events: unknown): Promise<DidKeyLogResult> {
  if (!Array.isArray(events) || events.length === 0) return fail("empty_log");

  const sorted = [...events] as DidKeyEvent[];
  const did = typeof sorted[0]?.did === "string" ? sorted[0].did : "";
  if (!did) return fail("invalid_event_shape", "missing did");

  let prevHash: string | null = null;
  let previousBundle: DidKeyBundle = {};
  let previousNextCommitment: string | null = null;
  let activeBundle: DidKeyBundle = {};
  const revokedKeys: DidKeyActiveKey[] = [];
  const revokedPublicKeys = new Set<string>();

  for (let index = 0; index < sorted.length; index += 1) {
    const event = sorted[index];
    if (
      !event ||
      typeof event !== "object" ||
      typeof event.did !== "string" ||
      typeof event.eventHash !== "string" ||
      typeof event.signatureJson !== "string" ||
      typeof event.occurredAt !== "string" ||
      !Number.isInteger(event.seq)
    ) {
      return fail("invalid_event_shape", `event #${index}`, index);
    }
    if (event.did !== did) return fail("did_mismatch", `event #${index}`, index);
    // El primer evento DEBE ser la incepcion: sin ella no hay raiz de confianza.
    if (index === 0 && event.eventType !== "inception") return fail("missing_inception", undefined, 0);
    if (event.seq !== index) return fail("seq_not_contiguous", `expected ${index}, got ${event.seq}`, index);
    if (index === 0) {
      if (event.prevEventHash !== null) return fail("prev_hash_mismatch", "inception with prevEventHash", 0);
    } else {
      if (event.eventType === "inception") return fail("unexpected_event_type", "duplicate inception", index);
      if ((event.prevEventHash ?? null) !== prevHash) return fail("prev_hash_mismatch", `event #${index}`, index);
    }
    if (!DID_KEY_EVENT_TYPES.includes(event.eventType)) {
      return fail("unexpected_event_type", String(event.eventType), index);
    }

    // Huella recalculada: 1 byte alterado invalida el evento y la cadena.
    const recomputed = await didKeyEventHash(event);
    if (!HEX_RE.test(event.eventHash) || recomputed !== event.eventHash) {
      return fail("event_hash_mismatch", `event #${index}`, index);
    }

    const envelope = parseSignatureEnvelope(event.signatureJson);
    if (!envelope) return fail("signature_envelope_invalid", `event #${index}`, index);

    // Claves que pueden firmar esta transicion.
    const incoming = candidatesFromBundle(event, did, event.seq);
    const outgoing = index === 0 ? [] : candidatesFromBundle(previousBundle, did, event.seq - 1);
    const allowed = [...incoming, ...outgoing];
    if (allowed.length === 0) return fail("signature_key_not_allowed", `event #${index}`, index);

    const payload = didKeyEventPayload(event);
    const outgoingVerifiedAlgs = new Set<DidKeyAlg>();
    const incomingVerifiedAlgs = new Set<DidKeyAlg>();
    for (const entry of envelope.signatures) {
      // La firma no lleva la clave publica: se empareja por keyId y, si el
      // productor uso otro fragmento, por algoritmo. Solo valen claves de esta
      // transicion (entrante o saliente).
      const byKeyId = allowed.filter((item) => item.alg === entry.alg && item.keyId === entry.keyId);
      const candidates = byKeyId.length > 0 ? byKeyId : allowed.filter((item) => item.alg === entry.alg);
      if (candidates.length === 0) return fail("signature_key_not_allowed", `${entry.keyId} @ #${index}`, index);
      let matched: KeyCandidate | null = null;
      for (const candidate of candidates) {
        const verified = await verifySignature(payload, entry, candidate);
        if (verified === null) return fail("pqc_unavailable", `event #${index}`, index);
        if (verified) {
          matched = candidate;
          break;
        }
      }
      if (!matched) return fail("signature_invalid", `${entry.keyId} @ #${index}`, index);
      if (index > 0 && isBundleKey(previousBundle, matched.publicKey)) {
        if (revokedPublicKeys.has(matched.publicKey)) return fail("key_revoked", `${entry.keyId} @ #${index}`, index);
        outgoingVerifiedAlgs.add(matched.alg);
      }
      if (isBundleKey(event, matched.publicKey)) incomingVerifiedAlgs.add(matched.alg);
    }

    const requiredIncoming = requiredAlgsForBundle(event);
    const requiredOutgoing = index === 0 ? [] : requiredAlgsForBundle(previousBundle);

    if (index === 0) {
      const incomingCheck = verifyBundleSigned(requiredIncoming, incomingVerifiedAlgs);
      if (incomingCheck !== "ok") {
        return fail(incomingCheck, "inception needs all declared keys", index);
      }
    } else if (event.eventType === "rotation") {
      const outgoingCheck = verifyBundleSigned(requiredOutgoing, outgoingVerifiedAlgs);
      if (outgoingCheck !== "ok") {
        return fail(outgoingCheck, `rotation #${index} needs all outgoing keys`, index);
      }
      const incomingCheck = verifyBundleSigned(requiredIncoming, incomingVerifiedAlgs);
      if (incomingCheck !== "ok") {
        return fail(incomingCheck, `rotation #${index} needs PoP from all incoming keys`, index);
      }
      if (!previousNextCommitment) {
        return fail("missing_next_key_commitment", `rotation #${index} without prior commitment`, index);
      }
      const commitment = await computeKeyCommitment(event);
      if (commitment !== previousNextCommitment) {
        return fail("next_key_commitment_mismatch", `rotation #${index}`, index);
      }
    } else if (event.eventType === "revocation") {
      const outgoingCheck = verifyBundleSigned(requiredOutgoing, outgoingVerifiedAlgs);
      if (outgoingCheck !== "ok") {
        return fail(outgoingCheck, `revocation #${index} needs active key signatures`, index);
      }
    }

    if (event.eventType === "inception" || event.eventType === "rotation") {
      activeBundle = {
        ed25519PublicKey: event.ed25519PublicKey ?? null,
        mlDsa65PublicKey: event.mlDsa65PublicKey ?? null,
      };
    } else {
      // Revocacion: la clave revocada es la que declara el evento.
      const revokedEntry: DidKeyActiveKey = {
        keyId: `${did}#key-${event.seq + 1}`,
        seq: event.seq,
        ed25519PublicKey: event.ed25519PublicKey ?? null,
        mlDsa65PublicKey: event.mlDsa65PublicKey ?? null,
      };
      revokedKeys.push(revokedEntry);
      if (event.ed25519PublicKey) {
        revokedPublicKeys.add(event.ed25519PublicKey);
        if (activeBundle.ed25519PublicKey === event.ed25519PublicKey) activeBundle.ed25519PublicKey = null;
      }
      if (event.mlDsa65PublicKey) {
        revokedPublicKeys.add(event.mlDsa65PublicKey);
        if (activeBundle.mlDsa65PublicKey === event.mlDsa65PublicKey) activeBundle.mlDsa65PublicKey = null;
      }
    }

    if (event.eventType !== "revocation" && !event.ed25519PublicKey && !event.mlDsa65PublicKey) {
      return fail("invalid_event_shape", `event #${index} declares no key`, index);
    }
    if (event.nextKeyCommitment !== null && event.nextKeyCommitment !== undefined && !HEX_RE.test(String(event.nextKeyCommitment))) {
      return fail("invalid_event_shape", `event #${index} bad nextKeyCommitment`, index);
    }

    previousBundle = {
      ed25519PublicKey: event.ed25519PublicKey ?? null,
      mlDsa65PublicKey: event.mlDsa65PublicKey ?? null,
    };
    previousNextCommitment = event.nextKeyCommitment ?? null;
    prevHash = event.eventHash;
  }

  const lastSeq = sorted.length - 1;
  const activeKeys: DidKeyActiveKey[] = [];
  if (activeBundle.ed25519PublicKey || activeBundle.mlDsa65PublicKey) {
    activeKeys.push({
      keyId: `${did}#key-${lastSeq + 1}`,
      seq: lastSeq,
      ed25519PublicKey: activeBundle.ed25519PublicKey ?? null,
      mlDsa65PublicKey: activeBundle.mlDsa65PublicKey ?? null,
    });
  }

  return {
    valid: true,
    reason: "ok",
    activeKeys,
    revokedKeys,
    historyLength: sorted.length,
    lastEventHash: prevHash,
  };
}

/**
 * True cuando una clave publica sigue vigente segun el estado del log. Un nodo
 * debe llamar a esto ANTES de aceptar una firma nueva con esa clave: una clave
 * revocada no puede firmar, aunque su historial siga siendo auditable.
 */
export function isKeyActive(state: DidKeyLogResult, publicKey: string): boolean {
  if (!state?.valid || typeof publicKey !== "string" || !publicKey) return false;
  if (state.revokedKeys.some((key) => key.ed25519PublicKey === publicKey || key.mlDsa65PublicKey === publicKey)) {
    return false;
  }
  return state.activeKeys.some((key) => key.ed25519PublicKey === publicKey || key.mlDsa65PublicKey === publicKey);
}
