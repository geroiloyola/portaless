// IP del cliente para rate limits y buckets por origen (SEC-10b, v1.3.2).
//
// Un solo helper para todas las Functions publicas que limitan por IP. Antes
// cada endpoint leia los headers a mano y con ordenes distintos: webmention y
// newsletter miraban `cf-connecting-ip` antes que el header interno del nodo,
// asi que en self-host el bucket caia a `x-forwarded-for` (falsificable).
//
// Prioridad estricta (fail-closed):
//   1. x-portaless-client-ip: lo escribe server/node-runtime.mjs con la IP
//      real resuelta del socket. El runtime descarta cualquier valor que mande
//      el cliente con ese nombre (SPOOFABLE_HEADERS), asi que es de confianza.
//   2. cf-connecting-ip: solo lo pone Cloudflare Pages/Workers.
//   3. primer valor de x-forwarded-for (solo si los anteriores faltan).
//   4. "unknown": todas las peticiones sin IP comparten un unico bucket.
//
// En Cloudflare Pages el runtime Node no interviene: el header interno no
// existe y manda `cf-connecting-ip`. En self-host es al reves: el runtime Node
// elimina `cf-connecting-ip` del request antes de entregarlo al handler.

export const NODE_CLIENT_IP_HEADER = "x-portaless-client-ip";

export function getClientIp(request) {
  const headers = request?.headers;
  if (!headers || typeof headers.get !== "function") return "unknown";

  const internal = headers.get(NODE_CLIENT_IP_HEADER);
  if (typeof internal === "string" && internal.trim()) return internal.trim();

  const cfConnecting = headers.get("cf-connecting-ip");
  if (typeof cfConnecting === "string" && cfConnecting.trim()) return cfConnecting.trim();

  const forwardedFor = headers.get("x-forwarded-for");
  if (typeof forwardedFor === "string") {
    // Primera entrada no vacía tras limpiar espacios: " , 203.0.113.9 " -> "203.0.113.9"
    for (const part of forwardedFor.split(",")) {
      const candidate = part.trim();
      if (candidate) return candidate;
    }
  }

  return "unknown";
}
