/**
 * Caps duros compartidos por las superficies de federación (v0.12.0).
 *
 * Un solo lugar para los topes que mantienen memoria, CPU y egress acotados:
 * sincronización de pares, paginación de /explore.json e inbox ActivityPub.
 * Modulo PURO (cero imports) para que lo compartan `src/` (build estatico),
 * `functions/` (Cloudflare y Node) y los tests, sin arrastrar dependencias.
 */

/** Pares por ciclo de sincronizacion (tope duro). */
export const MAX_PEERS_PER_RUN = 50;
/** Pares por ciclo cuando el operador no pide otra cosa. */
export const DEFAULT_PEERS_PER_RUN = 20;
/** Sujetos/testigos por par. */
export const MAX_ITEMS_PER_PEER = 100;
/** Bytes maximos de una respuesta de par (apw-index.json). */
export const MAX_FEED_BYTES = 1_000_000;
/** Timeout por par al bajar su indice. */
export const PEER_TIMEOUT_MS = 8_000;
/** Deadline total del ciclo de sincronizacion. */
export const SYNC_DEADLINE_MS = 30_000;

/** Items por pagina en /explore.json (tope duro). */
export const EXPLORE_PAGE_SIZE = 100;
/** Pagina maxima navegable (evita pedir page=999999999). */
export const EXPLORE_MAX_PAGE = 10_000;

/** Tamano maximo del cuerpo de una actividad ActivityPub entrante. */
export const AP_INBOX_MAX_BODY_BYTES = 64 * 1024;
/** Ventana de reloj aceptada en la cabecera Date de una firma HTTP. */
export const AP_SIGNATURE_CLOCK_SKEW_SECONDS = 300;
/** Timeout al resolver el actor remoto y al entregar un Accept. */
export const AP_REMOTE_FETCH_TIMEOUT_MS = 5_000;
/** Actividades recordadas por actor para deduplicar replays. */
export const AP_INBOX_MAX_PAYLOAD_BYTES = 64 * 1024;

export interface PaginationMeta {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  hasNext: boolean;
  nextPage: string | null;
}

/**
 * Entero acotado y fail-closed: cualquier valor no numerico, negativo o fuera
 * de rango se reemplaza por `fallback` o se recorta al limite.
 */
export function clampInt(
  raw: unknown,
  { min = 1, max, fallback }: { min?: number; max: number; fallback: number }
): number {
  const parsed = typeof raw === "number" ? raw : Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed < min) return fallback;
  if (parsed > max) return max;
  return Math.trunc(parsed);
}

/**
 * Metadatos de paginacion. `nextPage` se construye con el llamador para que
 * cada superficie publique su propia URL (query en Modo Nodo, archivo estatico
 * en build estatico).
 */
export function buildPagination(
  page: number,
  pageSize: number,
  totalItems: number,
  nextPageHref: (page: number) => string
): PaginationMeta {
  const safeSize = Math.max(1, pageSize);
  const total = Math.max(0, totalItems);
  const totalPages = total === 0 ? 1 : Math.ceil(total / safeSize);
  const hasNext = page < totalPages;
  return {
    page,
    pageSize: safeSize,
    totalItems: total,
    totalPages,
    hasNext,
    nextPage: hasNext ? nextPageHref(page + 1) : null,
  };
}
