// GET /api/openapi.json -- documento OpenAPI 3.1 canonico.
//
// El documento vive en functions/_shared/openapi.js (fuente unica). La copia
// estatica public/openapi.json la escribe scripts/generate-openapi.mjs para
// sitios servidos sin Functions; un test unitario comprueba que no derivan.

import { openApiDocument } from "../_shared/openapi.js";
import { withSecurityHeaders } from "../_shared/security-headers.js";

export async function onRequestGet() {
  return withSecurityHeaders(
    new Response(JSON.stringify(openApiDocument(), null, 2), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        // Documento publico y versionado por release: cache corta y revalidable.
        "cache-control": "public, max-age=300",
      },
    })
  );
}
