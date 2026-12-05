// Guarda anti-SSRF compartida (v0.12.0).
//
// Una sola implementacion para todas las superficies que hacen egress a URLs
// que elige un tercero: webhooks salientes (v0.11.0) e inbox/resolucion
// ActivityPub (v0.12.0). Duplicar esta logica es como se cuelan los bypass.
//
// Reglas (fail-closed):
//   - Solo https://. `allowInsecure` existe UNICAMENTE para tests o para un
//     override explicito del operador (PORTALESS_*_ALLOW_INSECURE=1).
//   - Sin credenciales en la URL (user:pass@).
//   - Rechaza loopback, RFC 1918, link-local (incluida la metadata de nube
//     169.254.169.254), CGNAT, documentacion, benchmark, multicast y
//     reservados en IPv4; y ::1, fc00::/7, fe80::/10, multicast y IPv4-mapped
//     en IPv6.
//   - Rechaza hostnames internos (localhost, *.local, *.internal, *.home.arpa)
//     y cualquier hostname sin punto, que solo puede ser un alias interno.
//
// Limite honesto: un hostname publico que resuelva a una IP privada (DNS
// rebinding) no se puede detectar aqui sin resolver DNS. El runtime Node ya
// usa un fetcher con DNS pinning para sus rutas de egress; en Cloudflare el
// fetch no permite resolver a rangos privados. Esta guarda cubre la parte
// verificable de forma sincrona y barata.

export class UnsafeUrlError extends Error {
  constructor(reason) {
    super(reason);
    this.name = "UnsafeUrlError";
    this.reason = reason;
  }
}

export const MAX_SAFE_URL_LENGTH = 2048;

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".localdomain", ".internal", ".home.arpa", ".invalid"];

/** Rangos IPv4 prohibidos como [red, bits]. */
const BLOCKED_IPV4_RANGES = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function ipv4ToInt(address) {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

function inIpv4Range(value, base, bits) {
  const baseValue = ipv4ToInt(base);
  if (baseValue === null) return false;
  const size = 2 ** (32 - bits);
  const start = Math.floor(baseValue / size) * size;
  return value >= start && value < start + size;
}

export function isBlockedIpv4(address) {
  const value = ipv4ToInt(address);
  if (value === null) return false;
  return BLOCKED_IPV4_RANGES.some(([base, bits]) => inIpv4Range(value, base, bits));
}

function parseIpv6(address) {
  const lower = address.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  if (!lower.includes(":")) return null;
  // IPv4-mapped en forma literal (::ffff:127.0.0.1): se evalua el IPv4 embebido.
  const mapped = lower.match(/^(?:::ffff:|::)((?:\d{1,3}\.){3}\d{1,3})$/);
  if (mapped) return { mapped: mapped[1] };
  // IPv4-mapped en forma hex (el parser de URL normaliza [::ffff:127.0.0.1] a
  // [::ffff:7f00:1]): se reconstruye el IPv4 desde los dos grupos de 16 bits.
  const hexMapped = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped) {
    const high = Number.parseInt(hexMapped[1], 16);
    const low = Number.parseInt(hexMapped[2], 16);
    return { mapped: [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".") };
  }
  return { groups: lower.split(":") };
}

export function isBlockedIpv6(address) {
  const parsed = parseIpv6(address);
  if (!parsed) return false;
  if (parsed.mapped) return isBlockedIpv4(parsed.mapped);
  const groups = parsed.groups;
  const first = groups[0] === "" ? "0" : groups[0];
  const firstValue = Number.parseInt(first || "0", 16);
  if (Number.isNaN(firstValue)) return false;
  // ::1 loopback y :: sin especificar
  if (groups.every((group) => group === "" || group === "0" || group === "1")) {
    if (groups.filter((group) => group === "1").length <= 1) return true;
  }
  // fc00::/7 (unique local) y fe80::/10 (link-local)
  if ((firstValue & 0xfe00) === 0xfc00) return true;
  if ((firstValue & 0xffc0) === 0xfe80) return true;
  // ff00::/8 multicast
  if ((firstValue & 0xff00) === 0xff00) return true;
  return false;
}

export function isIpLiteral(hostname) {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":");
}

/**
 * Valida una URL de destino de egress. Devuelve la URL normalizada o lanza
 * UnsafeUrlError con un motivo estable (nunca refleja la URL cruda en logs).
 */
export function assertSafeHttpsUrl(rawUrl, { allowInsecure = false } = {}) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new UnsafeUrlError("empty_url");
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > MAX_SAFE_URL_LENGTH) {
    throw new UnsafeUrlError("url_too_long");
  }

  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new UnsafeUrlError("invalid_url");
  }

  if (url.username || url.password) throw new UnsafeUrlError("url_has_credentials");
  if (url.protocol !== "https:" && !(allowInsecure && url.protocol === "http:")) {
    throw new UnsafeUrlError("insecure_scheme");
  }
  if (!url.hostname) throw new UnsafeUrlError("missing_host");

  const hostname = url.hostname.toLowerCase();

  if (isIpLiteral(hostname)) {
    const blocked = hostname.includes(":") ? isBlockedIpv6(hostname) : isBlockedIpv4(hostname);
    if (blocked && !allowInsecure) throw new UnsafeUrlError("private_address");
  } else {
    if (BLOCKED_HOSTNAMES.has(hostname) && !allowInsecure) throw new UnsafeUrlError("internal_hostname");
    if (BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix)) && !allowInsecure) {
      throw new UnsafeUrlError("internal_hostname");
    }
    // Un hostname sin punto solo puede ser un alias interno.
    if (!hostname.includes(".") && !allowInsecure) throw new UnsafeUrlError("internal_hostname");
  }

  return url.toString();
}

/** True cuando el operador habilito explicitamente el override de test. */
export function allowsInsecureTargets(env = {}, flagName = "PORTALESS_ALLOW_INSECURE_EGRESS") {
  return String(env?.[flagName] ?? "").trim() === "1";
}
