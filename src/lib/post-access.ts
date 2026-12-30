// M-20A — control de acceso de publicaciones (paywall fail-closed).
//
// Modulo PURO (sin I/O, sin Astro): lo importan las paginas estaticas
// (src/pages/*), los endpoints de nodo (functions/*) y los tests. Regla
// central: cualquier superficie que exponga el CUERPO completo de un post
// debe tratar `access !== "public"` como protegido y NUNCA emitir el cuerpo.
//
// Semantica fail-closed:
//   - campo ausente / null / ""  -> "public" (retrocompatibilidad: todo post
//     existente antes de M-20A no declara access y es publico).
//   - "public"                   -> publico.
//   - "members" / "paid"         -> protegido.
//   - cualquier OTRO valor       -> protegido (nunca se interpreta como
//     publico un valor que no conocemos: fail-closed ante basura).

export type PostAccess = "public" | "members" | "paid";

export const POST_ACCESS_VALUES: readonly PostAccess[] = ["public", "members", "paid"];

/** true cuando el post NO es publico y su cuerpo no debe exponerse. */
export function isProtectedAccess(raw: unknown): boolean {
  if (raw === null || raw === undefined || raw === "") return false;
  return raw !== "public";
}

/** Access normalizado para emisores publicos (solo los 3 valores validos). */
export function normalizePostAccess(raw: unknown): PostAccess {
  if (raw === "members" || raw === "paid") return raw;
  return "public";
}

/**
 * Cuerpo seguro para una superficie publica. Si el post es público devuelve
 * el cuerpo completo; si es protegido devuelve SIEMPRE el teaser (o la
 * descripcion, o vacio) — nunca el cuerpo, ni siquiera parcialmente.
 */
export function publicBodyForAccess(
  access: unknown,
  body: string,
  teaser?: string | null,
  description?: string | null
): string {
  if (!isProtectedAccess(access)) return body;
  const safe = teaser ?? description ?? "";
  return typeof safe === "string" ? safe : "";
}

/** URL del catalogo de comercio para agentes (descubrimiento agent-first). */
export const COMMERCE_CATALOG_PATH = "/.well-known/portaless-commerce.json";
