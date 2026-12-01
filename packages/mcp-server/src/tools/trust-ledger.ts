// Tool de solo lectura (v22, Fase 5): get_verified_trust_ledger.
// Devuelve el mismo ledger publico verificable que GET /api/trust/ledger.json
// (catalogo de publicaciones con provenance + certification, y tabla publica
// de actores + reputacion F4), respetando LA MISMA politica de acceso
// (paywall de site_settings: sin pago -> error payment_required, jamas el
// contenido restringido) y auditando cada invocacion en mcp_audit_events.
//
// No requiere capacidad: el dato es publico cuando el paywall esta off
// (default). La identidad del agente se resuelve POR INVOCACION.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { UsageLedgerStore } from "@verared/trust-layer/ledger";
import type { AuditLogStore } from "../audit/types";
import type { AgentIdentityResolver, AgentInvocationContext } from "../permissions/agent-identity";
import { recordToolInvocation } from "../audit/record-tool-invocation";
import { readTrustLedger, parseBearerToken } from "@portaless/trust-storage-adapters/trust-ledger";
import { sha256Hex } from "@portaless/trust-storage-adapters/ed25519-signing-core";

const TOOL_NAME = "get_verified_trust_ledger";

const inputSchema = {
  scope: z
    .enum(["catalog", "reputation", "all"])
    .optional()
    .describe("Parte del ledger a leer: 'catalog' (publicaciones con provenance/certification), 'reputation' (actores + pesos F4) o 'all' (default)."),
  limit: z.number().int().min(1).max(200).optional().describe("Maximo de items por seccion (default 50, max 200)."),
  offset: z.number().int().min(0).optional().describe("Offset de paginacion (default 0)."),
};

export interface RegisterTrustLedgerToolDeps {
  auditLog: AuditLogStore;
  usageLedger: UsageLedgerStore;
  resolveAgent: AgentIdentityResolver;
  /** env del proceso (DB / PORTALESS_SQLITE_PATH) para leer el ledger. */
  env?: Record<string, any>;
}

export function registerTrustLedgerTool(server: McpServer, deps: RegisterTrustLedgerToolDeps): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "Leer el ledger de confianza verificado del sitio",
      description:
        "Devuelve el ledger publico verificable del sitio (mismo dato que GET /api/trust/ledger.json): " +
        "catalogo de publicaciones con su provenance firmada y su nivel de revision comunitaria (certificacion), " +
        "y la tabla publica de actores con sus pesos anti-Sybil (F4). Si el sitio tiene pay-per-crawl activo " +
        "sobre el ledger y el agente no presenta pago, responde payment_required (nunca filtra contenido). " +
        "La certificacion es un nivel de revision comunitario verificable, no una garantia de verdad.",
      inputSchema,
    },
    async ({ scope, limit, offset }, extra?: AgentInvocationContext) => {
      const agent = await deps.resolveAgent(extra);
      // El bearer del agente (transporte HTTP) cuenta como token MCP autorizado
      // para el paywall del ledger: su hash se compara contra mcp_agent_tokens.
      const bearer = parseBearerToken(extra?.authInfo?.token ?? null);
      const bearerTokenHash = bearer
        ? await sha256Hex(new TextEncoder().encode(bearer)).catch(() => null)
        : null;

      const result = await recordToolInvocation(deps.auditLog, deps.usageLedger, {
        agentKeyId: agent.key,
        toolName: TOOL_NAME,
        capabilityId: null,
        run: async () => {
          const { access, payload } = await readTrustLedger(deps.env ?? {}, {
            scope: scope ?? "all",
            limit,
            offset,
            bearerTokenHash,
          });
          if (!access.allow) {
            const err = new Error(
              `payment_required: el ledger de confianza es de pago (scheme=${access.scheme ?? "portaless-pay-per-crawl/v1"}). ` +
                "Presenta un comprobante X-Payment valido o usa un token MCP autorizado."
            );
            (err as any).code = "payment_required";
            throw err;
          }
          return payload;
        },
      });

      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );
}
