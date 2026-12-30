// M-20A — GET /.well-known/portaless-commerce.json
// Catalogo "Agent-First Commerce": en UNA peticion HTTP cualquier agente
// entiende que vende el sitio, sus garantias de confianza y el enlace exacto
// de revision/compra humana. Publico; 404 commerce_disabled si ENABLE_COMMERCE
// esta apagado (fail-closed). El Core NO procesa tarjetas.

import { serveCommerceCatalog } from "../_shared/commerce-catalog.js";

export async function onRequestGet(context) {
  return serveCommerceCatalog(context);
}
