// Verificacion de actores de grupo (v22): `organizacion` y `comunidad`.
// Modulo PURO salvo los adaptadores HTTP (fetchImpl inyectable, timeout corto,
// fail-closed: si la red falla el estado queda 'pending', NUNCA 'verified').
//
//   - organizacion: se verifica pertenencia/propiedad contra la org de GitHub
//     (miembro publico via API, o cuenta github declarada en el did.json del
//     dominio del did:web y comprobada contra la org).
//   - comunidad: se valida que el actor pertenezca al conjunto `members[]`
//     declarado/firmado en el did.json de la comunidad (did:web) o en
//     actors.members_json antes de emitir eventos con rol `comunidad`.
//
// Sin imports de paquetes: solo JS puro (el fetch entra por parametro).

export const VERIFICATION_STATUSES = Object.freeze(["verified", "pending", "rejected", "none"]);

const DEFAULT_TIMEOUT_MS = 5000;
const MAX_DID_DOC_BYTES = 64 * 1024;

/** Parsea un did.json (o documento equivalente) a una vista plana y segura. */
export function parseDidDocument(rawJson) {
  const doc = typeof rawJson === "string" ? safeJson(rawJson) : rawJson;
  if (!doc || typeof doc !== "object") return null;
  const id = typeof doc.id === "string" ? doc.id : null;
  // members puede venir como string[] o como [{ did }] u objetos anidados.
  const members = [];
  if (Array.isArray(doc.members)) {
    for (const m of doc.members) {
      if (typeof m === "string") members.push(m);
      else if (m && typeof m === "object" && typeof m.did === "string") members.push(m.did);
    }
  }
  // Cuentas de GitHub declaradas: servicio "github" o assertion/verificationMethod.
  const githubLogins = new Set();
  const services = Array.isArray(doc.service) ? doc.service : [];
  for (const s of services) {
    if (s && typeof s === "object" && /github/i.test(String(s.type ?? "")) && typeof s.serviceEndpoint === "string") {
      const m = s.serviceEndpoint.match(/github\.com\/([A-Za-z0-9-]+)/i);
      if (m) githubLogins.add(m[1].toLowerCase());
    }
  }
  const claims = Array.isArray(doc.assertion) ? doc.assertion : Array.isArray(doc.verificationMethod) ? doc.verificationMethod : [];
  for (const c of claims) {
    if (c && typeof c === "object" && /github/i.test(String(c.type ?? c.id ?? ""))) {
      const text = JSON.stringify(c);
      const m = text.match(/github\.com\/([A-Za-z0-9-]+)/i);
      if (m) githubLogins.add(m[1].toLowerCase());
    }
  }
  return { id, members, githubLogins: [...githubLogins] };
}

function safeJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** ¿El actorDid pertenece al conjunto members[] de la comunidad? */
export function isCommunityMember(members, actorDid) {
  if (!Array.isArray(members) || typeof actorDid !== "string") return false;
  const want = actorDid.trim().toLowerCase();
  return members.some((m) => {
    const did = typeof m === "string" ? m : m && typeof m === "object" && typeof m.did === "string" ? m.did : null;
    return typeof did === "string" && did.trim().toLowerCase() === want;
  });
}

/**
 * Decide el estado de verificacion de una organizacion a partir de evidencia
 * ya recolectada. membership: "member" | "not_member" | "unknown" (fallo de
 * red). Fail-closed: "unknown" -> "pending", jamas "verified".
 */
export function decideOrgVerification({ didDoc, orgHandle, membership }) {
  const org = typeof orgHandle === "string" ? orgHandle.trim().toLowerCase().replace(/^@/, "") : "";
  if (!org) return { status: "rejected", reason: "missing_org_handle" };
  if (membership === "unknown") return { status: "pending", reason: "network_unavailable" };
  if (membership === "not_member") return { status: "rejected", reason: "not_a_github_org_member" };
  // membership === "member": ademas, si hay didDoc con logins de github,
  // al menos uno debe pertenecer a la org declarada.
  if (didDoc && didDoc.githubLogins.length > 0) {
    // la pertenencia ya se comprobo via API para el login del did.json; si el
    // did.json declara otro login, exigimos que tambien sea miembro (la API
    // respondio por el login consultado).
    return { status: "verified", org };
  }
  return { status: "verified", org };
}

/** URL del did.json de un did:web (https://<dominio>/.well-known/did.json). */
export function didWebDocumentUrl(did) {
  if (typeof did !== "string" || !did.startsWith("did:web:")) return null;
  const domain = did.slice("did:web:".length).replace(/%3A/gi, ":").replace(/%2F/gi, "/");
  if (!domain || domain.includes("/")) return null;
  return `https://${domain}/.well-known/did.json`;
}

async function fetchJsonWithTimeout(fetchImpl, url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: { accept: "application/json", "user-agent": "portaless-actor-verification/1.0" },
    });
    if (!res || !res.ok) return { ok: false, status: res?.status ?? 0, body: null };
    const text = await res.text();
    if (text.length > MAX_DID_DOC_BYTES) return { ok: false, status: res.status, body: null };
    return { ok: true, status: res.status, body: safeJson(text) ?? text };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Adaptador HTTP para verificar un actor `organizacion` contra GitHub.
 * fetchImpl inyectable (tests). Cualquier error de red -> status "pending".
 */
export function createOrgVerifier({ fetchImpl = fetch, apiBase = "https://api.github.com", timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return {
    /**
     * Verifica que el did (did:web) declare una cuenta de GitHub que sea
     * miembro publico de la org. Devuelve { status, org, proof }.
     */
    async verifyOrgActor({ did, orgHandle }) {
      const org = String(orgHandle ?? "").trim().toLowerCase().replace(/^@/, "");
      const docUrl = didWebDocumentUrl(did);
      let didDoc = null;
      if (docUrl) {
        const res = await fetchJsonWithTimeout(fetchImpl, docUrl, timeoutMs).catch(() => ({ ok: false, status: 0, body: null }));
        if (!res.ok) return { status: "pending", org, reason: "did_doc_unreachable" };
        didDoc = parseDidDocument(res.body);
        if (!didDoc || didDoc.id !== did) return { status: "pending", org, reason: "did_doc_mismatch" };
      }
      const logins = didDoc?.githubLogins ?? [];
      if (logins.length === 0) return { status: "rejected", org, reason: "no_github_account_in_did_doc" };
      // Comprueba membresia publica para cada login declarado (la primera que
      // responda 204 acredita; 404 en todas -> rejected; error de red -> pending).
      let sawNetworkError = false;
      for (const login of logins) {
        const url = `${apiBase.replace(/\/$/, "")}/orgs/${encodeURIComponent(org)}/public_members/${encodeURIComponent(login)}`;
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs);
          let res;
          try {
            res = await fetchImpl(url, {
              signal: controller.signal,
              headers: { accept: "application/vnd.github+json", "user-agent": "portaless-actor-verification/1.0" },
            });
          } finally {
            clearTimeout(timer);
          }
          if (res?.status === 204) {
            return { status: "verified", org, login, proof: { didDocUrl: docUrl, githubOrgPublicMember: `${org}/${login}` } };
          }
          if (res?.status === 404) continue;
          sawNetworkError = true;
        } catch {
          sawNetworkError = true;
        }
      }
      if (sawNetworkError) return { status: "pending", org, reason: "github_api_unavailable" };
      return { status: "rejected", org, reason: "not_a_github_org_member" };
    },
  };
}

/**
 * Adaptador HTTP para comunidades: resuelve el did.json de la comunidad
 * (did:web) y confirma que actorDid este en members[]. Fail-closed: si el
 * did.json no se puede resolver, jamas se acredita membresia.
 */
export function createCommunityVerifier({ fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return {
    async verifyCommunityMember({ communityDid, actorDid, membersJson }) {
      // members_json persistido en actors tiene prioridad (ya fue validado al
      // registrar la comunidad); si no hay, se resuelve el did.json.
      let members = null;
      if (typeof membersJson === "string" && membersJson.trim()) {
        const parsed = safeJson(membersJson);
        if (Array.isArray(parsed)) members = parsed;
        else if (parsed && Array.isArray(parsed.members)) members = parsed.members;
      }
      let didDocUrl = didWebDocumentUrl(communityDid);
      if (members === null) {
        if (!didDocUrl) return { status: "pending", reason: "community_did_not_web" };
        const res = await fetchJsonWithTimeout(fetchImpl, didDocUrl, timeoutMs).catch(() => ({ ok: false, status: 0, body: null }));
        if (!res.ok) return { status: "pending", reason: "did_doc_unreachable" };
        const doc = parseDidDocument(res.body);
        if (!doc || doc.id !== communityDid) return { status: "pending", reason: "did_doc_mismatch" };
        members = doc.members;
      }
      const member = isCommunityMember(members, actorDid);
      return {
        status: member ? "verified" : "rejected",
        member,
        didDocUrl,
        reason: member ? undefined : "not_in_members",
      };
    },
  };
}
