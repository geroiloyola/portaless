// GET /explore.json en build estatico (v0.12.0).
//
// En Modo Nodo / Cloudflare el endpoint real es functions/explore.json.js, que
// devuelve `source: "node"` con las senales verificadas del nodo. Un build
// estatico (GitHub Pages) no tiene base de datos ni Functions, asi que aqui se
// publica una pagina 1 VALIDA y vacia en lugar de un 404:
//
//   - `source: "static"` es deliberado. ExplorePage.astro solo hidrata las
//     puntuaciones cuando `data.source === "node"`, asi que el cliente se
//     comporta EXACTAMENTE como hasta ahora (orden local, sin controles de
//     voto contra un /api/votes que en estatico no existe). Cambiar esto por
//     "node" activaria botones de voto que fallarian con 404.
//   - `pagination` y `hasSignals: false` dejan claro a cualquier consumidor
//     externo que no hay senales de nodo en esta pagina.
//   - No hay paginas 2..N: sin senales, totalItems es 0 y nunca hay `nextPage`.
//     El limite de items por pagina es el mismo cap duro que en Modo Nodo
//     (EXPLORE_PAGE_SIZE), asi que la forma del documento es identica.
//
// No se consulta ninguna base de datos ni se importa nada de functions/: este
// archivo tiene que compilar igual en un sitio satelite sin Node APIs.

import type { APIRoute } from "astro";
import { EXPLORE_PAGE_SIZE, buildPagination } from "../lib/federation-caps";
import { joinSiteUrl } from "../lib/llms-txt";
import { getSiteUrl } from "../lib/seo";

export const GET: APIRoute = async ({ site }) => {
  const siteUrl = getSiteUrl(site);
  const nextPageHref = (page: number) =>
    joinSiteUrl(siteUrl, import.meta.env.BASE_URL, `/explore.json?page=${page}&limit=${EXPLORE_PAGE_SIZE}`);

  const payload = {
    source: "static",
    generatedAt: new Date().toISOString(),
    hasSignals: false,
    items: {} as Record<string, never>,
    trustedOrder: [] as string[],
    order: [] as string[],
    federatedItems: [] as never[],
    pagination: buildPagination(1, EXPLORE_PAGE_SIZE, 0, nextPageHref),
  };

  return new Response(JSON.stringify(payload, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60",
    },
  });
};
