/**
 * Paginacion acotada de /explore.json (v0.12.0).
 *
 * Contrato de compatibilidad: el payload de /explore.json es un objeto con
 * `items` (mapa clave -> puntuaciones), `trustedOrder` y, cuando el cliente
 * pide `sort=trusted`, `order`. Los clientes actuales (ExplorePage.astro y
 * consumidores de terceros) leen esos campos de nivel superior; por eso la
 * paginacion NO cambia la forma: recorta `items`/`trustedOrder`/`order` a la
 * pagina pedida y anade `pagination` como campo nuevo.
 *
 * Nunca introduce datos privados: opera sobre el payload ya filtrado por
 * `collectExcludedKeys()` (borradores, publishAt futuros y author_id quedan
 * fuera antes de llegar aqui).
 */

import {
  EXPLORE_MAX_PAGE,
  EXPLORE_PAGE_SIZE,
  buildPagination,
  clampInt,
  type PaginationMeta,
} from "./federation-caps";

export interface ExplorePaginablePayload {
  items?: Record<string, unknown>;
  trustedOrder?: string[];
  order?: string[];
  pagination?: PaginationMeta;
  [key: string]: unknown;
}

export interface ExplorePageParams {
  page: number;
  pageSize: number;
}

/** Lee `page`/`limit` de una query string, con cap duro y fail-closed. */
export function readExplorePageParams(searchParams: {
  get(name: string): string | null;
}): ExplorePageParams {
  return {
    page: clampInt(searchParams.get("page"), {
      min: 1,
      max: EXPLORE_MAX_PAGE,
      fallback: 1,
    }),
    pageSize: clampInt(searchParams.get("limit"), {
      min: 1,
      max: EXPLORE_PAGE_SIZE,
      fallback: EXPLORE_PAGE_SIZE,
    }),
  };
}

function sliceKeys(keys: string[], page: number, pageSize: number): string[] {
  const start = (page - 1) * pageSize;
  return keys.slice(start, start + pageSize);
}

/**
 * Recorta el payload a una pagina y le anade `pagination`.
 * `nextPageHref` decide la URL publicada en `pagination.nextPage`.
 */
export function paginateExplorePayload<T extends ExplorePaginablePayload>(
  payload: T,
  { page, pageSize }: ExplorePageParams,
  nextPageHref: (page: number) => string
): T & { pagination: PaginationMeta } {
  const items = payload.items && typeof payload.items === "object" ? payload.items : {};
  const allKeys = Object.keys(items);
  const pageKeys = sliceKeys(allKeys, page, pageSize);
  const pageKeySet = new Set(pageKeys);

  const pageItems: Record<string, unknown> = {};
  for (const key of pageKeys) {
    pageItems[key] = items[key];
  }

  const pagination = buildPagination(page, pageSize, allKeys.length, nextPageHref);

  const next: T & { pagination: PaginationMeta } = {
    ...payload,
    items: pageItems,
    pagination,
  };

  if (Array.isArray(payload.trustedOrder)) {
    next.trustedOrder = payload.trustedOrder.filter((key) => pageKeySet.has(key));
  }
  if (Array.isArray(payload.order)) {
    next.order = payload.order.filter((key) => pageKeySet.has(key));
  }

  return next;
}
