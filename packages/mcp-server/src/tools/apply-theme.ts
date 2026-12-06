// Tool de escritura: aplica (o quita) un tema de pagina -- escribe
// PageLayout.theme. El look lo resuelve el render en ambos caminos (build
// estatico y runtime), igual que `status`: esta tool solo fija la
// intencion.
//
// Membership contra el catalogo builtin ∪ instalados (resolveThemePack):
// un nombre inexistente o con la cadena "extends" rota produce un error
// accionable que lista los nombres disponibles -- el mismo contrato de
// errores accionables que checkNodeTypes aplica a los tipos de elemento.
// theme = null borra el campo y la pagina vuelve al skin del sitio.
// Mismo flujo de capabilities/auditoria que update_page: content:read para
// leer, content:write para guardar, recordToolInvocation para el ledger.

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { PageStore } from "@portaless/visual-elements/page-store";
import type { PermissionStore } from "@portaless/permissions/store";
import type { AuditLogStore } from "../audit/types";
import type { UsageLedgerStore } from "@verared/trust-layer/ledger";
import type { AgentIdentityResolver, AgentInvocationContext } from "../permissions/agent-identity";
import { requireCapability } from "../permissions/require-capability";
import { recordToolInvocation } from "../audit/record-tool-invocation";
import type { ThemePack } from "@portaless/visual-elements/themes";
import { BUILTIN_THEMES, resolveThemePack } from "@portaless/visual-elements/themes";
import { isPubliclyPublishable } from "@portaless/deploy-engine/draft-filter";

const TOOL_NAME = "apply_theme";
const READ_CAPABILITY_ID = "content:read";
const WRITE_CAPABILITY_ID = "content:write";

const inputSchema = {
  slug: z.string().min(1).describe("Slug de la pagina existente a modificar."),
  theme: z
    .string()
    .min(1)
    .nullable()
    .describe("Nombre de un tema (ver list_themes) o null para quitarlo y volver al skin del sitio."),
};

export interface RegisterApplyThemeToolDeps {
  pageStore: PageStore;
  permissionStore: PermissionStore;
  auditLog: AuditLogStore;
  usageLedger: UsageLedgerStore;
  /** Identidad del agente invocante, resuelta POR INVOCACION. */
  resolveAgent: AgentIdentityResolver;
  /** builtin ∪ instalados, resuelto por index.ts. Opcional: sin el, solo builtins. */
  themes?: ThemePack[];
}

export function registerApplyThemeTool(server: McpServer, deps: RegisterApplyThemeToolDeps): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "Aplicar un tema de pagina",
      description:
        "Escribe PageLayout.theme en una pagina existente para darle su propio look (por " +
        "pagina, heredando el resto del skin del sitio). `theme` null borra el campo. " +
        "Requiere 'content:read' para leer y 'content:write' para guardar, ambas concedidas " +
        "en el Centro de Permisos. Los nombres validos salen de list_themes.",
      inputSchema,
    },
    async ({ slug, theme }, extra?: AgentInvocationContext) => {
      const agent = await deps.resolveAgent(extra);
      await requireCapability(deps.permissionStore, agent, READ_CAPABILITY_ID);
      const existing = await deps.pageStore.load(slug);
      if (!existing) {
        return {
          content: [{ type: "text", text: JSON.stringify({ saved: false, error: `No existe una pagina con slug '${slug}'.` }, null, 2) }],
          isError: true,
        };
      }

      await requireCapability(deps.permissionStore, agent, WRITE_CAPABILITY_ID);

      if (existing.status === "private") {
        return {
          content: [{ type: "text", text: JSON.stringify({ saved: false, error: "private_content_access_denied", message: "MCP no accede a paginas privadas; el owner debe autorizar el contexto por un mecanismo separado." }, null, 2) }],
          isError: true,
        };
      }

      if (isPubliclyPublishable(existing)) {
        return {
          content: [{ type: "text", text: JSON.stringify({ saved: false, error: "published_page_requires_admin_approval", message: "MCP no modifica una pagina publicada. Crea una propuesta borrador y pide a un admin que la revise y publique." }, null, 2) }],
          isError: true,
        };
      }

      const catalog = deps.themes ?? [...BUILTIN_THEMES];
      const resolvedPack = theme !== null ? resolveThemePack(catalog, theme) : null;
      if (theme !== null && !resolvedPack) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  saved: false,
                  error: `El tema '${theme}' no existe o su cadena 'extends' esta rota. Temas disponibles: ${catalog
                    .map((t) => t.name)
                    .join(", ")}.`,
                },
                null,
                2
              ),
            },
          ],
          isError: true,
        };
      }

      if (resolvedPack) {
        const unsafeRe = /@import\b|javascript\s*:|expression\s*\(|<\s*script|<\/\s*style|data\s*:\s*text\/html|url\s*\(\s*["']?\s*https?:/i;
        const tokenMaps = [
          resolvedPack.vars,
          (resolvedPack as { lightVars?: Record<string, string> }).lightVars,
          (resolvedPack as { darkVars?: Record<string, string> }).darkVars,
        ];
        const contractErrors: string[] = [];
        for (const map of tokenMaps) {
          if (!map || typeof map !== "object") continue;
          for (const [k, v] of Object.entries(map)) {
            if (typeof v === "string" && unsafeRe.test(v)) {
              contractErrors.push(`Token '${k}' contains an unsafe CSP A-07 value.`);
            }
          }
        }
        if (contractErrors.length > 0) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    saved: false,
                    error: "theme_contract_violation",
                    errors: contractErrors,
                  },
                  null,
                  2
                ),
              },
            ],
            isError: true,
          };
        }
      }

      const updated = { ...existing };
      if (theme === null) {
        delete updated.theme;
      } else {
        updated.theme = theme;
      }

      await recordToolInvocation(deps.auditLog, deps.usageLedger, {
        agentKeyId: agent.key,
        toolName: TOOL_NAME,
        capabilityId: WRITE_CAPABILITY_ID,
        run: () => deps.pageStore.save(updated),
      });

      return {
        content: [{ type: "text", text: JSON.stringify({ saved: true, slug, theme: theme ?? null }, null, 2) }],
      };
    }
  );
}
