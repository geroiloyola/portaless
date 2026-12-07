// Documento OpenAPI 3.1 canonico de Portaless (v1.3.0).
//
// Una sola fuente: `functions/api/openapi.json.js` lo sirve en caliente y
// `scripts/generate-openapi.mjs` escribe la copia estatica public/openapi.json
// que se publica en sitios estaticos/GitHub Pages. Un test unitario compara
// ambas copias para que no deriven en silencio.
//
// Cubre las superficies publicas (/explore.json, /publications.json,
// /.well-known/did.json, /api/votes, /api/webmention, /api/newsletter/subscribe)
// y las de la Fase 1B: Content API v1, webhooks, API keys, sesiones activas y
// codigos de respaldo 2FA.

const jsonResponse = (description, schemaRef) => ({
  description,
  content: { "application/json": { schema: { $ref: schemaRef } } },
});

const errorResponse = (description) =>
  jsonResponse(description, "#/components/schemas/Error");

const bearerOrSession = [{ BearerAuth: [] }, { CookieAuth: [] }];

export const OPENAPI_DOCUMENT = {
  openapi: "3.1.0",
  info: {
    title: "Portaless API",
    version: "1.3.0",
    summary: "CMS ligero sobre Astro: contenido, votos firmados, webmentions, webhooks y sesiones.",
    license: { name: "AGPL-3.0-or-later", identifier: "AGPL-3.0-or-later" },
  },
  servers: [{ url: "/", description: "Mismo origen del nodo" }],
  tags: [
    { name: "public", description: "Lectura publica y escritura firmada por DID." },
    { name: "content", description: "Content API v1 con API keys de scopes minimos." },
    { name: "admin", description: "Panel del nodo: sesiones, webhooks, API keys y 2FA." },
  ],
  paths: {
    "/api/openapi.json": {
      get: {
        tags: ["public"],
        operationId: "getOpenApiDocument",
        summary: "Este documento OpenAPI 3.1",
        responses: { "200": jsonResponse("Documento OpenAPI", "#/components/schemas/OpenApiDocument") },
      },
    },
    "/explore.json": {
      get: {
        tags: ["public"],
        operationId: "getExploreRanking",
        summary: "Ranking publico del nodo",
        responses: { "200": jsonResponse("Ranking agregado", "#/components/schemas/ExploreRanking") },
      },
    },
    "/publications.json": {
      get: {
        tags: ["public"],
        operationId: "listPublicPublications",
        summary: "Publicaciones publicadas",
        responses: {
          "200": {
            description: "Listado publico",
            content: {
              "application/json": {
                schema: { type: "array", items: { $ref: "#/components/schemas/PublicationSummary" } },
              },
            },
          },
        },
      },
    },
    "/.well-known/did.json": {
      get: {
        tags: ["public"],
        operationId: "getSiteDidDocument",
        summary: "Documento DID del sitio",
        description:
          "Cuando el nodo tiene Key Event Log (v27), el documento incluye ademas " +
          "`keyHistory` con las claves activas, las revocadas y la longitud del historial.",
        responses: { "200": jsonResponse("Documento DID", "#/components/schemas/DidDocument") },
      },
    },
    "/api/did/key-log": {
      get: {
        tags: ["public"],
        operationId: "getDidKeyLog",
        summary: "Key Event Log publico de did:apw (inception, rotation, revocation)",
        description:
          "Log append-only del DID de ESTE nodo: cadena de hashes, cumplimiento de " +
          "`nextKeyCommitment` y firmas por transicion. Solo material publico " +
          "(claves publicas, hashes y firmas). Un `?did=` distinto del DID del nodo " +
          "responde 404; un log que no verifica responde 409 fail-closed.",
        parameters: [
          {
            name: "did",
            in: "query",
            required: false,
            schema: { type: "string" },
            description: "DID solicitado; debe coincidir con el DID del nodo.",
          },
        ],
        responses: {
          "200": jsonResponse("Key Event Log verificado", "#/components/schemas/DidKeyLog"),
          "404": errorResponse("Sin identidad de sitio, DID ajeno o sin eventos"),
          "409": errorResponse("El log no verifica (cadena, commitment o firma)"),
        },
      },
    },
    "/ap/inbox": {
      post: {
        tags: ["public"],
        operationId: "receiveActivityPubActivity",
        summary: "Inbox ActivityPub firmado (Follow, Undo, Create, Delete)",
        description:
          "Requiere HTTP Signature valida (RSA-SHA256 o Ed25519) con (request-target), host, " +
          "date y digest firmados, Digest SHA-256 del cuerpo exacto, Date dentro de +/- 300 s " +
          "y keyId resoluble por https. Cuerpo maximo 64 KB. Idempotente por activity.id.",
        requestBody: {
          required: true,
          content: {
            "application/activity+json": { schema: { $ref: "#/components/schemas/ActivityPubActivity" } },
            "application/ld+json": { schema: { $ref: "#/components/schemas/ActivityPubActivity" } },
          },
        },
        responses: {
          "202": jsonResponse("Actividad aceptada (o replay idempotente)", "#/components/schemas/ActivityAccepted"),
          "400": errorResponse("Actividad o cuerpo invalido"),
          "401": errorResponse("Firma HTTP ausente o invalida"),
          "403": errorResponse("El actor no es el dueño de la clave o del objeto"),
          "413": errorResponse("Cuerpo mayor a 64 KB"),
          "415": errorResponse("Content-Type no es ActivityPub"),
          "422": errorResponse("Tipo de actividad no soportado"),
          "429": errorResponse("Rate limit"),
        },
      },
    },
    "/api/votes": {
      get: {
        tags: ["public"],
        operationId: "getVoteSummary",
        summary: "Resumen de votos de un destino",
        parameters: [{ name: "target", in: "query", required: true, schema: { type: "string" } }],
        responses: { "200": jsonResponse("Resumen de votos", "#/components/schemas/VoteSummary") },
      },
      post: {
        tags: ["public"],
        operationId: "castSignedVote",
        summary: "Voto firmado con did:key (+ sobre PQC hibrido opcional)",
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/SignedVote" } } },
        },
        responses: {
          "200": jsonResponse("Voto registrado", "#/components/schemas/VoteSummary"),
          "400": errorResponse("Cuerpo invalido"),
          "429": errorResponse("Rate limit"),
        },
      },
    },
    "/api/webmention": {
      post: {
        tags: ["public"],
        operationId: "receiveWebmention",
        summary: "Receptor W3C Webmention",
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/WebmentionRequest" } },
            "application/x-www-form-urlencoded": { schema: { $ref: "#/components/schemas/WebmentionRequest" } },
          },
        },
        responses: {
          "202": jsonResponse("Webmention aceptada (pendiente de moderacion)", "#/components/schemas/WebmentionAccepted"),
          "400": errorResponse("Solicitud invalida"),
          "404": errorResponse("Destino no publico"),
        },
      },
    },
    "/api/newsletter/subscribe": {
      post: {
        tags: ["public"],
        operationId: "subscribeNewsletter",
        summary: "Alta de suscriptor con doble confirmacion",
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/NewsletterSubscription" } } },
        },
        responses: {
          "202": jsonResponse("Alta aceptada", "#/components/schemas/StatusMessage"),
          "400": errorResponse("Correo invalido"),
          "429": errorResponse("Rate limit"),
        },
      },
    },
    "/api/v1/content": {
      get: {
        tags: ["content"],
        operationId: "listContent",
        summary: "Lista contenido publicado (nunca borradores)",
        security: [{ BearerAuth: [] }, { CookieAuth: [] }],
        parameters: [
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 50, default: 20 } },
          { name: "cursor", in: "query", schema: { type: "string" } },
          { name: "lang", in: "query", schema: { type: "string", enum: ["es", "en"] } },
        ],
        responses: {
          "200": jsonResponse("Pagina de contenido", "#/components/schemas/ContentPage"),
          "401": errorResponse("API key ausente, invalida o vencida"),
          "403": errorResponse("Scope insuficiente"),
        },
      },
      post: {
        tags: ["content"],
        operationId: "createContent",
        summary: "Crea contenido y dispara el webhook publish",
        security: [{ BearerAuth: [] }, { CookieAuth: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ContentWrite" } } },
        },
        responses: {
          "201": jsonResponse("Contenido creado", "#/components/schemas/PublicationDetail"),
          "400": errorResponse("Payload invalido"),
          "401": errorResponse("No autenticado"),
          "403": errorResponse("Scope insuficiente"),
          "409": errorResponse("Slug duplicado"),
        },
      },
    },
    "/api/v1/content/{slug}": {
      parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }],
      get: {
        tags: ["content"],
        operationId: "getContent",
        summary: "Un contenido publicado por slug",
        security: [{ BearerAuth: [] }, { CookieAuth: [] }],
        responses: {
          "200": jsonResponse("Contenido", "#/components/schemas/PublicationDetail"),
          "401": errorResponse("No autenticado"),
          "403": errorResponse("Scope insuficiente"),
          "404": errorResponse("No existe o no es publico"),
        },
      },
      put: {
        tags: ["content"],
        operationId: "updateContent",
        summary: "Actualiza contenido y dispara el webhook update",
        security: [{ BearerAuth: [] }, { CookieAuth: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ContentWrite" } } },
        },
        responses: {
          "200": jsonResponse("Contenido actualizado", "#/components/schemas/PublicationDetail"),
          "400": errorResponse("Payload invalido"),
          "401": errorResponse("No autenticado"),
          "403": errorResponse("Scope insuficiente"),
          "404": errorResponse("No existe"),
        },
      },
    },
    "/admin/api/sessions": {
      get: {
        tags: ["admin"],
        operationId: "listActiveSessions",
        summary: "Sesiones activas del usuario (sin token ni hash)",
        security: [{ CookieAuth: [] }],
        responses: {
          "200": jsonResponse("Sesiones activas", "#/components/schemas/SessionList"),
          "401": errorResponse("No autenticado"),
        },
      },
    },
    "/admin/api/sessions/{id}": {
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      delete: {
        tags: ["admin"],
        operationId: "revokeSession",
        summary: "Revoca una sesion concreta del usuario",
        security: [{ CookieAuth: [] }],
        responses: {
          "200": jsonResponse("Sesion revocada", "#/components/schemas/StatusMessage"),
          "401": errorResponse("No autenticado"),
          "404": errorResponse("Sesion no encontrada"),
        },
      },
    },
    "/admin/api/sessions/revoke": {
      post: {
        tags: ["admin"],
        operationId: "revokeSessions",
        summary: "Revoca la sesion actual o todas las demas",
        security: [{ CookieAuth: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/SessionRevokeRequest" } } },
        },
        responses: {
          "200": jsonResponse("Sesiones revocadas", "#/components/schemas/StatusMessage"),
          "400": errorResponse("Scope invalido"),
          "401": errorResponse("No autenticado"),
        },
      },
    },
    "/admin/api/2fa/backup-codes": {
      get: {
        tags: ["admin"],
        operationId: "getBackupCodeStatus",
        summary: "Cuantos codigos de respaldo quedan sin usar",
        security: [{ CookieAuth: [] }],
        responses: { "200": jsonResponse("Estado", "#/components/schemas/BackupCodeStatus") },
      },
      post: {
        tags: ["admin"],
        operationId: "regenerateBackupCodes",
        summary: "Regenera los 10 codigos (invalida los no usados)",
        security: [{ CookieAuth: [] }],
        responses: {
          "201": jsonResponse("Codigos nuevos (unica vez)", "#/components/schemas/BackupCodesIssued"),
          "401": errorResponse("No autenticado"),
        },
      },
    },
    "/admin/api/webhooks": {
      get: {
        tags: ["admin"],
        operationId: "listWebhooks",
        summary: "Webhooks configurados (nunca el secreto)",
        security: bearerOrSession,
        responses: { "200": jsonResponse("Webhooks", "#/components/schemas/WebhookList") },
      },
      post: {
        tags: ["admin"],
        operationId: "createWebhook",
        summary: "Alta de webhook; devuelve el secreto una unica vez",
        security: bearerOrSession,
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/WebhookWrite" } } },
        },
        responses: {
          "201": jsonResponse("Webhook creado", "#/components/schemas/WebhookIssued"),
          "400": errorResponse("URL o eventos invalidos"),
          "403": errorResponse("Scope insuficiente"),
          "501": errorResponse("Nodo sin persistencia"),
        },
      },
    },
    "/admin/api/webhooks/{id}": {
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      patch: {
        tags: ["admin"],
        operationId: "updateWebhook",
        summary: "Actualiza URL, eventos o enabled",
        security: bearerOrSession,
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/WebhookWrite" } } },
        },
        responses: {
          "200": jsonResponse("Webhook actualizado", "#/components/schemas/Webhook"),
          "404": errorResponse("No existe"),
        },
      },
      delete: {
        tags: ["admin"],
        operationId: "deleteWebhook",
        summary: "Elimina el webhook y su historial de entregas",
        security: bearerOrSession,
        responses: {
          "200": jsonResponse("Eliminado", "#/components/schemas/StatusMessage"),
          "404": errorResponse("No existe"),
        },
      },
    },
    "/admin/api/api-keys": {
      get: {
        tags: ["admin"],
        operationId: "listApiKeys",
        summary: "API keys (solo prefijo, jamas el token)",
        security: [{ CookieAuth: [] }],
        responses: { "200": jsonResponse("API keys", "#/components/schemas/ApiKeyList") },
      },
      post: {
        tags: ["admin"],
        operationId: "createApiKey",
        summary: "Alta de API key; el token se devuelve una unica vez",
        security: [{ CookieAuth: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ApiKeyWrite" } } },
        },
        responses: {
          "201": jsonResponse("API key creada", "#/components/schemas/ApiKeyIssued"),
          "400": errorResponse("Nombre o scopes invalidos"),
        },
      },
    },
    "/admin/api/api-keys/{id}": {
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      delete: {
        tags: ["admin"],
        operationId: "revokeApiKey",
        summary: "Revoca una API key",
        security: [{ CookieAuth: [] }],
        responses: {
          "200": jsonResponse("Revocada", "#/components/schemas/StatusMessage"),
          "404": errorResponse("No existe"),
        },
      },
    },
    "/admin/api/backups/restore": {
      post: {
        tags: ["admin"],
        operationId: "restoreBackup",
        summary: "Valida (dry-run) o restaura un backup JSON de contenido y apariencia propiedad del usuario",
        security: [{ CookieAuth: [] }],
        responses: {
          "200": jsonResponse("Resumen dry-run o restauracion completada", "#/components/schemas/StatusMessage"),
          "400": errorResponse("Backup invalido o ruta fuera de userOwnedPaths"),
          "401": errorResponse("No autenticado"),
          "403": errorResponse("Rol admin requerido"),
          "503": errorResponse("Almacenamiento no configurado en el nodo"),
        },
      },
    },
    "/admin/api/plugins/verify": {
      post: {
        tags: ["admin"],
        operationId: "verifyPluginSignature",
        summary: "Verifica firmas de plugins/Applins (v1 Ed25519, v2 hibrido Ed25519 + ML-DSA-65) o un indice portaless-applins-index/v1",
        security: [{ CookieAuth: [] }],
        responses: {
          "200": jsonResponse("Resultado de verificacion criptografica fail-closed", "#/components/schemas/StatusMessage"),
          "400": errorResponse("Payload invalido o URL rechazada por anti-SSRF"),
          "401": errorResponse("No autenticado"),
        },
      },
    },
    "/admin/api/plugins/repositories": {
      get: {
        tags: ["admin"],
        operationId: "listApplinsRepositories",
        summary: "Lista los repositorios de Applins (oficial integrado + comunitarios fijados por TOFU)",
        security: [{ CookieAuth: [] }],
        responses: {
          "200": jsonResponse("Lista de repositorios de Applins", "#/components/schemas/StatusMessage"),
          "401": errorResponse("No autenticado"),
          "403": errorResponse("Rol admin requerido"),
          "503": errorResponse("Almacenamiento no configurado en el nodo"),
        },
      },
      post: {
        tags: ["admin"],
        operationId: "addApplinsRepository",
        summary: "Valida por HTTPS anti-SSRF, verifica firma hibrida Ed25519 + ML-DSA-65 y fija huella TOFU de un repositorio comunitario",
        security: [{ CookieAuth: [] }],
        responses: {
          "201": jsonResponse("Repositorio verificado y guardado", "#/components/schemas/StatusMessage"),
          "400": errorResponse("URL rechazada o firma hibrida invalida"),
          "401": errorResponse("No autenticado"),
          "403": errorResponse("Rol admin requerido"),
          "503": errorResponse("Almacenamiento no configurado en el nodo"),
        },
      },
      delete: {
        tags: ["admin"],
        operationId: "deleteApplinsRepository",
        summary: "Elimina un repositorio comunitario de Applins por id",
        security: [{ CookieAuth: [] }],
        parameters: [
          { name: "id", in: "query", required: true, schema: { type: "string" } },
        ],
        responses: {
          "200": jsonResponse("Repositorio eliminado", "#/components/schemas/StatusMessage"),
          "400": errorResponse("Parametro id faltante o repositorio protegido"),
          "401": errorResponse("No autenticado"),
          "403": errorResponse("Rol admin requerido"),
          "404": errorResponse("Repositorio no encontrado"),
          "503": errorResponse("Almacenamiento no configurado en el nodo"),
        },
      },
    },
  },
  components: {
    securitySchemes: {
      BearerAuth: {
        type: "http",
        scheme: "bearer",
        description: "API key con formato pk_live_<prefix>_<random> y scopes minimos.",
      },
      CookieAuth: {
        type: "apiKey",
        in: "cookie",
        name: "portaless_session",
        description: "Cookie de sesion del panel /admin/ (HttpOnly, SameSite=Strict).",
      },
    },
    schemas: {
      Error: {
        type: "object",
        required: ["error"],
        properties: {
          error: { type: "string" },
          message: { type: "string" },
        },
      },
      StatusMessage: {
        type: "object",
        properties: { ok: { type: "boolean" }, message: { type: "string" } },
      },
      OpenApiDocument: { type: "object", description: "Documento OpenAPI 3.1 completo." },
      ExploreRanking: {
        type: "object",
        properties: {
          hasSignals: { type: "boolean" },
          items: { type: "array", items: { type: "object" } },
        },
      },
      DidDocument: {
        type: "object",
        properties: {
          "@context": {},
          id: { type: "string" },
          verificationMethod: { type: "array", items: { type: "object" } },
          keyHistory: {
            type: "object",
            description: "Metadatos del Key Event Log (solo cuando el nodo tiene historial).",
            properties: {
              historyLength: { type: "integer" },
              activeKeys: { type: "array", items: { type: "object" } },
              revokedKeys: { type: "array", items: { type: "object" } },
            },
          },
        },
      },
      DidKeyLog: {
        type: "object",
        properties: {
          schema: { type: "string", enum: ["apw-did-key-log/v1"] },
          did: { type: "string" },
          historyLength: { type: "integer" },
          lastEventHash: { type: "string", nullable: true },
          activeKeys: {
            type: "array",
            items: {
              type: "object",
              properties: {
                ed25519PublicKey: { type: "string", nullable: true },
                mlDsa65PublicKey: { type: "string", nullable: true },
                seq: { type: "integer" },
              },
            },
          },
          revokedKeys: { type: "array", items: { type: "object" } },
          events: {
            type: "array",
            items: {
              type: "object",
              properties: {
                seq: { type: "integer" },
                did: { type: "string" },
                eventType: { type: "string", enum: ["inception", "rotation", "revocation"] },
                eventHash: { type: "string" },
                prevEventHash: { type: "string", nullable: true },
                ed25519PublicKey: { type: "string", nullable: true },
                mlDsa65PublicKey: { type: "string", nullable: true },
                nextKeyCommitment: { type: "string", nullable: true },
                reason: { type: "string", nullable: true },
                signatureJson: { type: "string" },
                occurredAt: { type: "string", format: "date-time" },
              },
            },
          },
        },
      },
      PublicationSummary: {
        type: "object",
        properties: {
          slug: { type: "string" },
          title: { type: "string" },
          description: { type: "string" },
          lang: { type: "string", enum: ["es", "en"] },
          pubDate: { type: "string", format: "date-time" },
          flairs: { type: "array", items: { type: "string" } },
        },
      },
      PublicationDetail: {
        allOf: [
          { $ref: "#/components/schemas/PublicationSummary" },
          {
            type: "object",
            properties: {
              body: { type: "string" },
              status: { type: "string", enum: ["published", "draft"] },
              updatedAt: { type: "string", format: "date-time" },
            },
          },
        ],
      },
      ContentWrite: {
        type: "object",
        required: ["slug", "title"],
        properties: {
          slug: { type: "string", pattern: "^[a-z0-9][a-z0-9-]*$" },
          title: { type: "string", minLength: 1, maxLength: 200 },
          description: { type: "string", maxLength: 500 },
          body: { type: "string" },
          lang: { type: "string", enum: ["es", "en"] },
          flairs: { type: "array", items: { type: "string" } },
          status: { type: "string", enum: ["published", "draft"] },
          pubDate: { type: "string", format: "date-time" },
        },
      },
      ContentPage: {
        type: "object",
        properties: {
          items: { type: "array", items: { $ref: "#/components/schemas/PublicationDetail" } },
          nextCursor: { type: ["string", "null"] },
          hasMore: { type: "boolean" },
        },
      },
      ActivityPubActivity: {
        type: "object",
        required: ["id", "type", "actor"],
        properties: {
          "@context": {},
          id: { type: "string", format: "uri" },
          type: { type: "string", enum: ["Follow", "Undo", "Create", "Delete"] },
          actor: { type: "string", format: "uri" },
          object: {},
        },
      },
      ActivityAccepted: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          type: { type: "string" },
          duplicate: { type: "boolean" },
          follower: { type: "string" },
          revoked: { type: "boolean" },
          deleted: { type: "boolean" },
          object: { type: "string" },
        },
      },
      VoteSummary: {
        type: "object",
        properties: {
          target: { type: "string" },
          upvotes: { type: "integer" },
          downvotes: { type: "integer" },
          score: { type: "integer" },
        },
      },
      SignedVote: {
        type: "object",
        required: ["target", "voter", "vote", "jti", "issuedAt", "signature"],
        properties: {
          target: { type: "string" },
          voter: { type: "string", description: "did:key Ed25519" },
          vote: { type: "integer", enum: [-1, 0, 1] },
          jti: { type: "string" },
          issuedAt: { type: "string" },
          signature: { type: "string" },
          pqc: { type: "object", description: "Sobre hibrido Ed25519 + ML-DSA-65 opcional." },
        },
      },
      WebmentionRequest: {
        type: "object",
        required: ["source", "target"],
        properties: {
          source: { type: "string", format: "uri" },
          target: { type: "string", format: "uri" },
        },
      },
      WebmentionAccepted: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          status: { type: "string" },
          id: { type: "string" },
          target: { type: "string" },
        },
      },
      NewsletterSubscription: {
        type: "object",
        required: ["email"],
        properties: { email: { type: "string", format: "email" } },
      },
      SessionSummary: {
        type: "object",
        properties: {
          id: { type: "string" },
          createdAt: { type: "string", format: "date-time" },
          lastSeenAt: { type: ["string", "null"], format: "date-time" },
          expiresAt: { type: "string", format: "date-time" },
          userAgent: { type: ["string", "null"] },
          current: { type: "boolean" },
        },
      },
      SessionList: {
        type: "object",
        properties: { sessions: { type: "array", items: { $ref: "#/components/schemas/SessionSummary" } } },
      },
      SessionRevokeRequest: {
        type: "object",
        required: ["scope"],
        properties: { scope: { type: "string", enum: ["current", "others"] } },
      },
      BackupCodeStatus: {
        type: "object",
        properties: { remaining: { type: "integer" }, total: { type: "integer" } },
      },
      BackupCodesIssued: {
        type: "object",
        properties: {
          codes: { type: "array", items: { type: "string" } },
          remaining: { type: "integer" },
        },
      },
      Webhook: {
        type: "object",
        properties: {
          id: { type: "string" },
          url: { type: "string", format: "uri" },
          events: {
            type: "array",
            items: { type: "string", enum: ["publish", "update", "vote", "webmention"] },
          },
          enabled: { type: "boolean" },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
        },
      },
      WebhookList: {
        type: "object",
        properties: { webhooks: { type: "array", items: { $ref: "#/components/schemas/Webhook" } } },
      },
      WebhookWrite: {
        type: "object",
        required: ["url", "events"],
        properties: {
          url: { type: "string", format: "uri" },
          events: {
            type: "array",
            minItems: 1,
            items: { type: "string", enum: ["publish", "update", "vote", "webmention"] },
          },
          enabled: { type: "boolean" },
        },
      },
      WebhookIssued: {
        allOf: [
          { $ref: "#/components/schemas/Webhook" },
          { type: "object", properties: { secret: { type: "string", description: "Solo en la respuesta de alta." } } },
        ],
      },
      ApiKey: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          keyPrefix: { type: "string" },
          scopes: {
            type: "array",
            items: { type: "string", enum: ["content:read", "content:write", "webhooks:manage", "metrics:read"] },
          },
          createdAt: { type: "string", format: "date-time" },
          lastUsedAt: { type: ["string", "null"], format: "date-time" },
          expiresAt: { type: ["string", "null"], format: "date-time" },
          revokedAt: { type: ["string", "null"], format: "date-time" },
        },
      },
      ApiKeyList: {
        type: "object",
        properties: { apiKeys: { type: "array", items: { $ref: "#/components/schemas/ApiKey" } } },
      },
      ApiKeyWrite: {
        type: "object",
        required: ["name", "scopes"],
        properties: {
          name: { type: "string", minLength: 1, maxLength: 80 },
          scopes: {
            type: "array",
            minItems: 1,
            items: { type: "string", enum: ["content:read", "content:write", "webhooks:manage", "metrics:read"] },
          },
          expiresAt: { type: ["string", "null"], format: "date-time" },
        },
      },
      ApiKeyIssued: {
        allOf: [
          { $ref: "#/components/schemas/ApiKey" },
          { type: "object", properties: { token: { type: "string", description: "Solo en la respuesta de alta." } } },
        ],
      },
    },
  },
};

export function openApiDocument() {
  return OPENAPI_DOCUMENT;
}
