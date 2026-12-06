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

export function parseSignatureInput(headerValue: string): ParsedSignatureInput | null {
  if (typeof headerValue !== "string") return null;
  const match = headerValue.trim().match(/^([a-zA-Z0-9_*.-]+)=(\(([^)]*)\)(.*))$/);
  if (!match) return null;
  const [, label, signatureParams, componentsRaw, paramsRaw] = match;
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
    signatureParams: (signatureParams ?? "").trim(),
  };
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
