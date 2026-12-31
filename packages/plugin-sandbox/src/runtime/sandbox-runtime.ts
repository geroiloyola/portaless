// Motor central de ejecucion de plugins. NUNCA habla directamente con un
// proveedor -- delega toda ejecucion real al SandboxAdapter resuelto, y su
// unica responsabilidad propia es filtrar las capacidades: un plugin solo
// recibe las capacidades que un administrador concedio explicitamente
// desde el Centro de Permisos (packages/permissions), sin importar cuantas
// haya solicitado en su manifiesto.
//
// v0.0.9.27: si se provee un CapabilityTokenStore, el runtime pasa a los
// adaptadores un issueCapabilityToken() real. Es el caller que faltaba
// desde v0.0.9.26: sin el, deno-deploy.ts y cloudflare-workers-for-platforms.ts
// fallaban explicito ante cualquier capacidad no-red concedida.
//   - El token se registra con el snapshot de `granted` resuelto AQUI (el
//     mismo que recibe el adaptador), no con lo que pida el adaptador.
//   - Se rechaza emitir para un pluginName distinto al del manifiesto en
//     ejecucion: un adaptador con un bug no puede obtener tokens ajenos.
//   - El store es opcional para no romper a los callers actuales ni al
//     adaptador self-hosted (node-isolated-vm.ts), que no usa tokens HTTP.

import type {
  PluginManifest,
  GrantedCapabilities,
  SandboxExecutionResult,
  CapabilityHostBridge,
} from "../types";
import { validateManifest, canonicalPluginId } from "../manifest/manifest-schema";
import { AdapterRegistry } from "../adapters/adapter-registry";
import type { CapabilityTokenStore } from "../registry/stores/capability-token-store";

export interface PermissionResolver {
  /** Debe consultar packages/permissions para saber que capacidades tiene ESTE plugin en ESTE sitio. */
  getGrantedCapabilities(pluginName: string): Promise<GrantedCapabilities>;
}

function randomTokenSuffix(bytes = 32): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

export class SandboxRuntime {
  constructor(
    private adapterRegistry: AdapterRegistry,
    private permissions: PermissionResolver,
    private tokenStore?: CapabilityTokenStore
  ) {}

  // v0.0.9.31: options.bridgeUrl se propaga al adaptador (SandboxExecutionInput
  // .bridgeUrl). Los adaptadores edge lo usan para que el codigo del plugin
  // remoto vuelva al capability bridge HTTP de ESTE origen (por-request, en
  // vez del global PORTALESS_CAPABILITY_BRIDGE_URL). Los adaptadores
  // self-hosted lo ignoran.
  //
  // Fase 14 (§14.2): options.hostBridge se propaga igual, como
  // SandboxExecutionInput.hostBridge. Es lo que le da al adaptador self-hosted
  // (node-isolated-vm) los MISMOS backends reales que un adaptador edge obtiene
  // por HTTP -- antes el caller de produccion no lo pasaba y toda capacidad
  // no-red respondia NOT_CONFIGURED en self-host.
  async runPlugin(
    manifest: PluginManifest,
    code: string,
    payload: unknown,
    options?: { bridgeUrl?: string; hostBridge?: CapabilityHostBridge }
  ): Promise<SandboxExecutionResult> {
    const validation = validateManifest(manifest);
    if (!validation.valid) {
      return {
        success: false,
        error: `Manifiesto inválido: ${validation.errors.join("; ")}`,
        deniedCapabilityAttempts: [],
        durationMs: 0,
        provider: "none",
      };
    }

    // F-05: el identificador canónico (manifest.id ?? manifest.name) es la
    // única clave para grants y tokens — nunca manifest.name a secas.
    let pluginId: string;
    try {
      pluginId = canonicalPluginId(manifest);
    } catch (err) {
      return {
        success: false,
        error: (err as Error).message,
        deniedCapabilityAttempts: [],
        durationMs: 0,
        provider: "none",
      };
    }

    // Regla de oro: el plugin nunca recibe mas de lo concedido en el
    // Centro de Permisos, sin importar que haya "solicitado" mas en su
    // manifiesto. La solicitud es informativa; la concesion es la unica
    // fuente de verdad de lo que realmente se ejecuta.
    const granted = await this.permissions.getGrantedCapabilities(pluginId);

    const adapter = await this.adapterRegistry.resolve();

    const tokenStore = this.tokenStore;
    const issueCapabilityToken = tokenStore
      ? async (pluginName: string) => {
          if (pluginName !== pluginId) {
            throw new Error(
              `issueCapabilityToken: se pidio un token para "${pluginName}" durante la ejecucion de "${pluginId}"`
            );
          }
          const issued = await tokenStore.issue(`pless_${randomTokenSuffix()}`, pluginId, [...granted]);
          return { token: issued.token, expiresAt: issued.expiresAt };
        }
      : undefined;

    return adapter.execute({ manifest, granted, code, payload, hostBridge: options?.hostBridge, issueCapabilityToken, bridgeUrl: options?.bridgeUrl });
  }
}
