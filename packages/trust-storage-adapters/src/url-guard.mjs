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
//     reservados en IPv4; en IPv6 rechaza ::1, fc00::/7, fe80::/10, multicast,
//     IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96) y NAT64
//     (64:ff9b::/96 y 64:ff9b:1::/48), que son traducciones a IPv4.
//   - Rechaza hostnames internos (localhost, *.local, *.internal, *.home.arpa)
//     y cualquier hostname sin punto, que solo puede ser un alias interno. El
//     hostname se normaliza antes de comparar: minusculas y sin puntos finales
//     (`https://localhost./` es el mismo host que `https://localhost/`).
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

/**
 * Expande una IPv6 a sus 8 grupos de 16 bits. Acepta la forma comprimida (`::`),
 * el IPv4 embebido (`::ffff:127.0.0.1`, `64:ff9b::169.254.169.254`, que el
 * parser de URL normaliza a grupos hex) y los corchetes. Null si no es valida.
 */
function parseIpv6(address) {
  let text = String(address ?? "")
    .toLowerCase()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split("%")[0];
  if (!text.includes(":")) return null;
  const embedded = text.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (embedded) {
    const value = ipv4ToInt(embedded[2]);
    if (value === null) return null;
    text = `${embedded[1]}${(value >>> 16).toString(16)}:${(value & 0xffff).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array(missing).fill("0"), ...tail];
  if (groups.length !== 8) return null;
  const values = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    values.push(Number.parseInt(group, 16));
  }
  return values;
}

/** Reconstruye el IPv4 de los dos ultimos grupos de 16 bits. */
function ipv4FromGroups(high, low) {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

export function isBlockedIpv6(address) {
  const groups = parseIpv6(address);
  if (!groups) return false;
  const first = groups[0];

  // ::ffff:0:0/96 (IPv4-mapped): manda el IPv4 embebido.
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return isBlockedIpv4(ipv4FromGroups(groups[6], groups[7]));
  }
  // ::/96 (IPv4-compatible). WHATWG normaliza [::127.0.0.1] a [::7f00:1] y
  // [::169.254.169.254] a [::a9fe:a9fe]: mismo criterio que IPv4-mapped. Cubre
  // tambien `::` y `::1`, que son 0.0.0.0 y 0.0.0.1.
  if (groups.slice(0, 6).every((group) => group === 0)) {
    return isBlockedIpv4(ipv4FromGroups(groups[6], groups[7]));
  }
  // NAT64: 64:ff9b::/96 y 64:ff9b:1::/48 traducen a IPv4.
  if (first === 0x64 && groups[1] === 0xff9b) {
    if (groups[2] === 0x1) return true;
    if (groups.slice(2, 6).every((group) => group === 0)) {
      return isBlockedIpv4(ipv4FromGroups(groups[6], groups[7]));
    }
  }
  // fc00::/7 (unique local) y fe80::/10 (link-local)
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  // ff00::/8 multicast
  if ((first & 0xff00) === 0xff00) return true;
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

  // `url.hostname` conserva el punto final DNS (`localhost.`), que resuelve al
  // mismo host que `localhost`: se normaliza antes de comparar.
  const hostname = url.hostname.toLowerCase().replace(/\.+$/, "");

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
