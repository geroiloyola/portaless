// M-20A — GET /api/v1/commerce/catalog — alias del catalogo agent-first
// (mismo handler que /.well-known/portaless-commerce.json).

import { serveCommerceCatalog } from "../../../_shared/commerce-catalog.js";

export async function onRequestGet(context) {
  return serveCommerceCatalog(context);
}
