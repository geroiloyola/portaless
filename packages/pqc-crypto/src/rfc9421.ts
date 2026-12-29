// RFC 9421 (HTTP Message Signatures) parsing and signature-base construction
// for the hybrid Web Bot Auth surface. Byte-compatible with the base built
// by @verared/trust-layer's verifier (same covered components and params
// grammar), so an ML-DSA-65 signature produced over this base verifies
// against the same base the classical Ed25519 signature covers.

export interface ParsedSignatureInput {
  label: string;
  coveredComponents: string[];
  keyId: string;
  algorithm?: string;
  created?: number;
  expires?: number;
  nonce?: string;
  /** Raw signature-params value (everything after "label="). */
  signatureParams: string;
}

/** Un miembro del diccionario `Signature-Input` (RFC 9421 §4.2). */
function parseSignatureInputMember(raw: string): ParsedSignatureInput | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const eq = trimmed.indexOf("=");
  if (eq <= 0) return null;
  const label = trimmed.slice(0, eq).trim();
  if (!/^[a-zA-Z0-9_*.-]+$/.test(label)) return null;
  const rest = trimmed.slice(eq + 1).trim();
  if (!rest.startsWith("(")) return null;
  // Cierra el parentesis de la lista de componentes respetando comillas: los
  // parametros pueden contener `)` dentro de un valor entrecomillado.
  let depth = 0;
  let inQuotes = false;
  let end = -1;
  for (let i = 0; i < rest.length; i += 1) {
    const ch = rest[i] as string;
    if (inQuotes) {
      if (ch === "\\") i += 1;
      else if (ch === '"') inQuotes = false;
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return null;
  const componentsRaw = rest.slice(1, end);
  const paramsRaw = rest.slice(end + 1);
  const coveredComponents = componentsRaw
    .split(" ")
    .map((c) => c.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
  const params: Record<string, string> = {};
  const paramRegex = /;\s*([a-zA-Z0-9_-]+)=("[^"]*"|[0-9]+)/g;
  let m: RegExpExecArray | null;
  while ((m = paramRegex.exec(paramsRaw)) !== null) {
    params[m[1]] = m[2].replace(/^"|"$/g, "");
  }
  if (!params.keyid) return null;
  return {
    label,
    coveredComponents,
    keyId: params.keyid,
    algorithm: params.alg,
    created: params.created ? Number(params.created) : undefined,
    expires: params.expires ? Number(params.expires) : undefined,
    nonce: params.nonce,
    signatureParams: `(${componentsRaw})${paramsRaw}`.trim(),
  };
}

/**
 * Un unico miembro exacto (contrato historico de esta superficie). Un
 * diccionario con varios labels NO se reduce aqui: para eso esta
 * `parseSignatureInputList`, y devolver el primero construiria un signature
 * base con los parametros de otro label.
 */
export function parseSignatureInput(headerValue: string): ParsedSignatureInput | null {
  const members = parseSignatureInputList(headerValue);
  return members.length === 1 ? (members[0] as ParsedSignatureInput) : null;
}

/**
 * Miembros del diccionario `Signature-Input` (v0.14.0): habilita la firma
 * multiple estandar de RFC 9421, p. ej.
 *   sig1=("@method" "@authority");alg="ed25519";keyid="k1",
 *   sig2=("@method" "@authority");alg="ml-dsa-65";keyid="k1"
 * Fail-closed: un solo miembro malformado invalida el diccionario entero.
 */
export function parseSignatureInputList(headerValue: string): ParsedSignatureInput[] {
  if (typeof headerValue !== "string" || !headerValue.trim()) return [];
  const members: string[] = [];
  let current = "";
  let depth = 0;
  let inQuotes = false;
  for (let i = 0; i < headerValue.length; i += 1) {
    const ch = headerValue[i] as string;
    if (inQuotes) {
      current += ch;
      if (ch === "\\") {
        i += 1;
        current += headerValue[i] ?? "";
      } else if (ch === '"') inQuotes = false;
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      members.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  members.push(current);

  const parsed: ParsedSignatureInput[] = [];
  for (const member of members) {
    const one = parseSignatureInputMember(member);
    if (!one) return [];
    parsed.push(one);
  }
  return parsed;
}

/**
 * Escapa un label para interpolarlo en un RegExp. Sin esto, un label con `.`
 * casaria cualquier caracter y uno con `*`/`+`/`?` casaria de mas: el label es
 * dato del atacante (viene de la cabecera `Signature-Input`).
 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parseSignatureHeader(headerValue: string | null, label: string): Uint8Array | null {
  if (typeof headerValue !== "string" || typeof label !== "string" || !label) return null;
  // Diccionario RFC 9421 (`sig1=:..., sig2=:...`): se ancla al inicio del
  // diccionario o a una coma, para que `label = "sig"` no case con
  // `mysig=:...:` (match parcial) ni con un label que solo lo contiene.
  const regex = new RegExp(`(?:^|,\\s*)${escapeRegExp(label)}=:([A-Za-z0-9+/=]+):`);
  const match = headerValue.match(regex);
  if (!match) return null;
  try {
    const binary = atob(match[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** RFC 9421 §2.5 signature base; null when a covered component is missing. */
export function buildSignatureBase(request: Request, parsed: ParsedSignatureInput): string | null {
  const url = new URL(request.url);
  const lines: string[] = [];
  for (const component of parsed.coveredComponents) {
    switch (component) {
      case "@method":
        lines.push(`"@method": ${request.method.toUpperCase()}`);
        break;
      case "@authority":
        lines.push(`"@authority": ${url.host}`);
        break;
      case "@path":
        lines.push(`"@path": ${url.pathname}`);
        break;
      case "@target-uri":
        lines.push(`"@target-uri": ${url.toString()}`);
        break;
      default: {
        const headerValue = request.headers.get(component);
        if (headerValue === null) return null;
        lines.push(`"${component}": ${headerValue.trim()}`);
      }
    }
  }
  lines.push(`"@signature-params": ${parsed.signatureParams}`);
  return lines.join("\n");
}

function sameCoveredComponents(a: string[], b: string[]): boolean {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  const left = [...a].map((item) => String(item).toLowerCase()).sort();
  const right = [...b].map((item) => String(item).toLowerCase()).sort();
  return left.every((item, index) => item === right[index]);
}

/**
 * Valida la consistencia obligatoria entre dos miembros de un diccionario
 * RFC 9421 multi-label (sig1 Ed25519 + sig2 ML-DSA-65). Fail-closed.
 */
export function validateMultiLabelParameters(
  ed25519: ParsedSignatureInput,
  mlDsa65: ParsedSignatureInput
): { ok: true } | { ok: false; reason: string } {
  if (!sameCoveredComponents(ed25519.coveredComponents, mlDsa65.coveredComponents)) {
    return { ok: false, reason: "multi_label_components_mismatch" };
  }
  if (ed25519.keyId !== mlDsa65.keyId) {
    return { ok: false, reason: "multi_label_keyid_mismatch" };
  }
  if (
    ed25519.created !== mlDsa65.created ||
    ed25519.expires !== mlDsa65.expires ||
    ed25519.nonce !== mlDsa65.nonce
  ) {
    return { ok: false, reason: "rfc9421_label_parameter_mismatch" };
  }
  return { ok: true };
}
