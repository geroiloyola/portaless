import type { SandboxAdapter, SandboxExecutionInput, SandboxExecutionResult, CapabilityId, CapabilityHostBridge } from "../types";
import { safeSandboxFetch, type SandboxFetchPolicy } from "./safe-sandbox-fetch";
import { BoundedIsolatePool } from "./bounded-isolate-pool";
import { canonicalPluginId } from "../manifest/manifest-schema";

// v0.0.9.6 (PR #18): CapabilityHostBridge en ../types ya declara
// formalmente contentRead/contentWrite (mismo shape que mediaRead/
// mediaWrite) -- se elimina el tipo local extendido que este archivo
// usaba como workaround temporal desde v0.0.9.4, mientras esa interfaz
// no podia leerse completa por un bug del conector de GitHub. Ya no
// hace falta: se importa CapabilityHostBridge directo desde ../types.

interface CapabilityBridgeSpec {
  capability: CapabilityId;
  globalName: string;
  invokeHost: (bridge: CapabilityHostBridge, pluginName: string, argsJson: string) => Promise<unknown>;
}

const NOT_CONFIGURED = (cap: CapabilityId) =>
  new Error(`Capacidad '${cap}' concedida, pero tiene un handler no configurado (hostBridge) todavia para ella.`);

function insertReturnOnLastStatement(code: string): string {
  const lines = code.split("\n");
  let idx = lines.length - 1;
  const isSkippable = (trimmed: string) => trimmed === "" || /^\}+[;)]*$/.test(trimmed);
  while (idx >= 0 && isSkippable(lines[idx].trim())) idx--;
  if (idx < 0) return code;

  const line = lines[idx];
  const trimmedLine = line.trimStart();
  const blockedPrefixes = [
    "return", "if", "for", "while", "const", "let", "var", "function",
    "class", "throw", "}", "//", "import", "export", "switch", "try",
    "catch", "do ",
  ];
  const isBlocked = blockedPrefixes.some((p) => trimmedLine.startsWith(p));
  if (isBlocked || trimmedLine === "") return code;

  const indent = line.slice(0, line.length - trimmedLine.length);
  const withoutTrailingSemicolon = trimmedLine.replace(/;\s*$/, "");
  const rewrittenLines = lines.slice();
  rewrittenLines[idx] = `${indent}return (${withoutTrailingSemicolon});`;
  return rewrittenLines.join("\n");
}

async function resolveExecutableBody(
  isolate: import("isolated-vm").Isolate,
  originalCode: string
): Promise<string> {
  const withReturn = insertReturnOnLastStatement(originalCode);
  if (withReturn === originalCode) return originalCode;
  try {
    const probeSrc = `(async function(payload, console, fetchAllowed, capabilities) {\n${withReturn}\n});`;
    await isolate.compileScript(probeSrc);
    return withReturn;
  } catch {
    return originalCode;
  }
}

const CAPABILITY_BRIDGES: CapabilityBridgeSpec[] = [
  {
    capability: "content:read",
    globalName: "__portalessReadContent",
    invokeHost: async (bridge, _plugin, argsJson) => {
      if (!bridge.contentRead) throw NOT_CONFIGURED("content:read");
      return JSON.stringify(await bridge.contentRead(JSON.parse(argsJson)));
    },
  },
  {
    capability: "content:write",
    globalName: "__portalessWriteContent",
    invokeHost: async (bridge, _plugin, argsJson) => {
      if (!bridge.contentWrite) throw NOT_CONFIGURED("content:write");
      return JSON.stringify(await bridge.contentWrite(JSON.parse(argsJson)));
    },
  },
  {
    capability: "media:read",
    globalName: "__portalessMediaRead",
    invokeHost: async (bridge, _plugin, argsJson) => {
      if (!bridge.mediaRead) throw NOT_CONFIGURED("media:read");
      return JSON.stringify(await bridge.mediaRead(JSON.parse(argsJson)));
    },
  },
  {
    capability: "media:write",
    globalName: "__portalessMediaWrite",
    invokeHost: async (bridge, _plugin, argsJson) => {
      if (!bridge.mediaWrite) throw NOT_CONFIGURED("media:write");
      return JSON.stringify(await bridge.mediaWrite(JSON.parse(argsJson)));
    },
  },
  {
    capability: "email:send",
    globalName: "__portalessEmailSend",
    invokeHost: async (bridge, _plugin, argsJson) => {
      if (!bridge.emailSend) throw NOT_CONFIGURED("email:send");
      return JSON.stringify(await bridge.emailSend(JSON.parse(argsJson)));
    },
  },
  {
    capability: "commerce:read",
    globalName: "__portalessCommerceRead",
    invokeHost: async (bridge, _plugin, argsJson) => {
      if (!bridge.commerceRead) throw NOT_CONFIGURED("commerce:read");
      return JSON.stringify(await bridge.commerceRead(JSON.parse(argsJson)));
    },
  },
  {
    capability: "commerce:checkout",
    globalName: "__portalessCommerceCheckout",
    invokeHost: async (bridge, _plugin, argsJson) => {
      if (!bridge.commerceCheckout) throw NOT_CONFIGURED("commerce:checkout");
      return JSON.stringify(await bridge.commerceCheckout(JSON.parse(argsJson)));
    },
  },
  {
    capability: "storage:read",
    globalName: "__portalessStorageRead",
    invokeHost: async (bridge, plugin, argsJson) => {
      if (!bridge.storageRead) throw NOT_CONFIGURED("storage:read");
      return JSON.stringify(await bridge.storageRead(plugin, JSON.parse(argsJson)));
    },
  },
  {
    capability: "storage:write",
    globalName: "__portalessStorageWrite",
    invokeHost: async (bridge, plugin, argsJson) => {
      if (!bridge.storageWrite) throw NOT_CONFIGURED("storage:write");
      return JSON.stringify(await bridge.storageWrite(plugin, JSON.parse(argsJson)));
    },
  },
  {
    capability: "agent:identify",
    globalName: "__portalessAgentIdentify",
    invokeHost: async (bridge, _plugin, argsJson) => {
      if (!bridge.agentIdentify) throw NOT_CONFIGURED("agent:identify");
      return JSON.stringify(await bridge.agentIdentify(JSON.parse(argsJson)));
    },
  },
  {
    capability: "site:identity:read",
    globalName: "__portalessSiteIdentityRead",
    invokeHost: async (bridge, _plugin, argsJson) => {
      if (!bridge.siteIdentityRead) throw NOT_CONFIGURED("site:identity:read");
      return JSON.stringify(await bridge.siteIdentityRead(JSON.parse(argsJson)));
    },
  },
  {
    capability: "site:admin",
    globalName: "__portalessSiteAdmin",
    invokeHost: async (bridge, _plugin, argsJson) => {
      if (!bridge.siteAdmin) throw NOT_CONFIGURED("site:admin");
      return JSON.stringify(await bridge.siteAdmin(JSON.parse(argsJson)));
    },
  },
];

const MIN_SAFE_VERSIONS = { "6.x": "6.2.0", "7.x": "7.0.1" };
const DEFAULT_MEMORY_LIMIT_MB = 128;
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_POOL_MAX_ISOLATES = 4;

export const MAX_SANDBOX_LOG_BYTES = 64 * 1024; // 64 KiB por ejecucion

function safeFormatLogArg(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (typeof arg === "number" || typeof arg === "boolean" || arg === null || arg === undefined) {
    return String(arg);
  }
  try {
    return JSON.stringify(arg);
  } catch {
    return "[unserializable]";
  }
}

/**
 * Logger acotado a `maxBytes` (default 64 KiB UTF-8) por ejecucion de plugin.
 * Evita flooding de stdout/logs desde codigo no confiable.
 */
export function createBoundedSandboxLogger(
  pluginName: string,
  maxBytes: number = MAX_SANDBOX_LOG_BYTES,
  sink: (line: string) => void = (line) => console.log(line)
): {
  log: (...args: unknown[]) => void;
  getBytesUsed: () => number;
  isTruncated: () => boolean;
} {
  const limit = Number.isFinite(maxBytes) && maxBytes >= 0 ? Math.floor(maxBytes) : MAX_SANDBOX_LOG_BYTES;
  const prefix = `[plugin:${pluginName}]`;
  let bytesUsed = 0;
  let truncated = false;

  const log = (...args: unknown[]): void => {
    if (truncated) return;
    const body = args.map(safeFormatLogArg).join(" ");
    const line = body.length > 0 ? `${prefix} ${body}` : prefix;
    const lineBytes = Buffer.byteLength(line, "utf8");
    if (bytesUsed + lineBytes > limit) {
      const remaining = limit - bytesUsed;
      if (remaining > 0) {
        const sliced = Buffer.from(line, "utf8").subarray(0, remaining).toString("utf8");
        if (sliced.length > 0) {
          sink(sliced);
          bytesUsed += Buffer.byteLength(sliced, "utf8");
        }
      }
      truncated = true;
      return;
    }
    bytesUsed += lineBytes;
    sink(line);
  };

  return {
    log,
    getBytesUsed: () => bytesUsed,
    isTruncated: () => truncated,
  };
}

export interface NodeIsolatedVmAdapterConfig {
  memoryLimitMb?: number;
  timeoutMs?: number;
  installedVersion: string;
  networkAllowlistOverride?: string[];
  poolMaxIsolates?: number;
  /** SEC-03: timeout de espera en cola del pool (default 5000 ms). */
  poolAcquireTimeoutMs?: number;
  /** SEC-03: tamaño maximo de la cola de espera (default maxIsolates * 4). */
  poolMaxQueueSize?: number;
  /** SEC-01: timeout global del puente network:fetch (default 8000 ms). */
  fetchTimeoutMs?: number;
  /** SEC-01: tope duro de bytes de respuesta (default 1 MiB). */
  fetchMaxResponseBytes?: number;
  /** Fetcher inyectable para pruebas deterministas del puente network:fetch. */
  fetchImpl?: typeof fetch;
  /** Cuota maxima acumulada en bytes UTF-8 para __portalessLog (default 64 KiB). */
  maxLogBytes?: number;
  /** Sink de log inyectable para pruebas de cuota. */
  logSink?: (line: string) => void;
}

// SEC-03: el pool delega en BoundedIsolatePool (helper puro, testeable sin
// el binding nativo de isolated-vm). Techo duro de maxIsolates (nunca se
// crea un Isolate extra cuando liveCount >= maxIsolates), cola FIFO
// acotada con acquireTimeoutMs y rechazo tipado SandboxBusyError
// (code "sandbox_busy") cuando la espera se agota o la cola esta llena;
// functions/admin/api/plugins/run.js lo traduce a HTTP 503 + Retry-After.
class IsolateVmPool {
  private readonly impl: BoundedIsolatePool<import("isolated-vm").Isolate>;

  constructor(
    ivmModule: typeof import("isolated-vm"),
    memoryLimitMb: number,
    maxIsolates: number,
    acquireTimeoutMs?: number,
    maxQueueSize?: number
  ) {
    this.impl = new BoundedIsolatePool<import("isolated-vm").Isolate>({
      maxIsolates,
      acquireTimeoutMs,
      maxQueueSize,
      createIsolate: () => new ivmModule.Isolate({ memoryLimit: memoryLimitMb }),
      isDisposed: (isolate) => isolate.isDisposed,
      dispose: (isolate) => isolate.dispose(),
    });
  }

  get stats() {
    return this.impl.stats;
  }

  acquire(): Promise<import("isolated-vm").Isolate> {
    return this.impl.acquire();
  }

  release(isolate: import("isolated-vm").Isolate): void {
    this.impl.release(isolate);
  }

  disposeAll(): void {
    this.impl.disposeAll();
  }
}

export class NodeIsolatedVmAdapter implements SandboxAdapter {
  readonly providerName = "node-isolated-vm";
  readonly supportsWasm = false;

  private pool: IsolateVmPool | null = null;

  constructor(private config: NodeIsolatedVmAdapterConfig) { this.assertSafeVersion(config.installedVersion); }

  private async getOrCreatePool(ivm: typeof import("isolated-vm")): Promise<IsolateVmPool | null> {
    const maxIsolates = this.config.poolMaxIsolates;
    if (!maxIsolates || maxIsolates <= 0) return null;
    if (!this.pool) {
      this.pool = new IsolateVmPool(
        ivm,
        this.config.memoryLimitMb ?? DEFAULT_MEMORY_LIMIT_MB,
        maxIsolates,
        this.config.poolAcquireTimeoutMs,
        this.config.poolMaxQueueSize
      );
    }
    return this.pool;
  }

  get poolStats(): { idle: number; live: number; max: number; queued: number } | null {
    return this.pool?.stats ?? null;
  }

  disposePool(): void {
    this.pool?.disposeAll();
    this.pool = null;
  }

  private assertSafeVersion(version: string): void {
    const [major] = version.split(".").map(Number);
    const minSafe = major === 6 ? MIN_SAFE_VERSIONS["6.x"] : major === 7 ? MIN_SAFE_VERSIONS["7.x"] : null;
    if (!minSafe || this.isOlderThan(version, minSafe)) {
      throw new Error(`isolated-vm@${version} es vulnerable a GHSA-864f-rcv7-6rh4 (RCE). Actualiza a ${minSafe ?? "6.2.0 o 7.0.1"}.`);
    }
  }

  private isOlderThan(a: string, b: string): boolean {
    const pa = a.split(".").map(Number); const pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) { if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0); }
    return false;
  }

  async isAvailable(): Promise<boolean> {
    try { await import("isolated-vm"); return true; } catch { return false; }
  }

  async execute(input: SandboxExecutionInput): Promise<SandboxExecutionResult> {
    const start = Date.now();
    const deniedAttempts: CapabilityId[] = [];
    // F-05: identificador canónico (manifest.id ?? manifest.name) para logs,
    // hostBridge (storage/cuotas por plugin) — la misma clave que usa el
    // runtime para grants y tokens.
    let pluginId: string;
    try {
      pluginId = canonicalPluginId(input.manifest);
    } catch (err) {
      return { success: false, error: (err as Error).message, deniedCapabilityAttempts: deniedAttempts, durationMs: Date.now() - start, provider: this.providerName };
    }
    let ivm: typeof import("isolated-vm");
    try { ivm = await import("isolated-vm"); }
    catch (err) {
      return { success: false, error: `isolated-vm no instalado: ${(err as Error).message}`, deniedCapabilityAttempts: deniedAttempts, durationMs: Date.now() - start, provider: this.providerName };
    }

    const pool = await this.getOrCreatePool(ivm);
    const isolate = pool ? await pool.acquire() : new ivm.Isolate({ memoryLimit: this.config.memoryLimitMb ?? DEFAULT_MEMORY_LIMIT_MB });

    const pendingFetchCalls: Promise<unknown>[] = [];
    const executionAbortController = new AbortController();
    const abortPendingFetches = () => {
      if (!executionAbortController.signal.aborted) {
        executionAbortController.abort(new Error("sandbox_execution_finished"));
      }
    };

    let context: import("isolated-vm").Context | undefined;
    try {
      context = await isolate.createContext();
      const jail = context.global;
      await jail.set("global", jail.derefInto());
      const grantedSet = input.granted;

      const boundedLogger = createBoundedSandboxLogger(
        pluginId,
        this.config.maxLogBytes ?? MAX_SANDBOX_LOG_BYTES,
        this.config.logSink
      );
      await jail.set("__portalessLog", (...args: unknown[]) => {
        boundedLogger.log(...args);
      });

      if (grantedSet.has("network:fetch")) {
        const allowedHosts = input.manifest.requestedCapabilities.find((c) => c.id === "network:fetch")?.allowedHosts ?? [];
        // SEC-01: todo el egress del plugin pasa por safeSandboxFetch --
        // solo https:, allowlist + anti-SSRF (IPs privadas/loopback/
        // link-local/CGNAT/ULA/multicast/IPv4-mapped bloqueadas aunque
        // estuvieran en allowedHosts), opciones sanitizadas con lista
        // blanca, redirecciones 3xx seguidas manualmente (max 3) y
        // revalidadas en cada salto, timeout global con AbortSignal y
        // tope duro de bytes leido en streaming. Las violaciones de
        // política se registran como intentos denegados, igual que antes.
        const fetchPolicy: SandboxFetchPolicy = {
          allowedHosts,
          timeoutMs: this.config.fetchTimeoutMs,
          maxResponseBytes: this.config.fetchMaxResponseBytes,
          fetchImpl: this.config.fetchImpl,
          signal: executionAbortController.signal,
          onPolicyViolation: () => { deniedAttempts.push("network:fetch"); },
        };
        const fetchRef = new ivm.Reference((urlStr: string, opts?: string) => {
          const call = (async () => {
            const rawOpts = opts ? JSON.parse(opts) : undefined;
            return await safeSandboxFetch(urlStr, rawOpts, fetchPolicy);
          })();
          pendingFetchCalls.push(call.catch(() => undefined));
          return call;
        });
        await jail.set("__portalessFetchRef", fetchRef);
      } else {
        await jail.set("__portalessFetchRef", undefined);
        await jail.set("__portalessFetch", () => {
          deniedAttempts.push("network:fetch");
          const err = new Error("Capacidad 'network:fetch' no concedida.");
          (err as unknown as { code: string }).code = "CAPABILITY_DENIED";
          throw err;
        });
      }

      const hostBridge = input.hostBridge ?? {};
      for (const spec of CAPABILITY_BRIDGES) {
        if (grantedSet.has(spec.capability)) {
          const ref = new ivm.Reference((argsJson?: string) => {
            const call = spec.invokeHost(hostBridge, pluginId, argsJson ?? "null");
            pendingFetchCalls.push(call.catch(() => undefined));
            return call;
          });
          await jail.set(`${spec.globalName}Ref`, ref);
        } else {
          await jail.set(`${spec.globalName}Ref`, undefined);
          await jail.set(spec.globalName, () => {
            deniedAttempts.push(spec.capability);
            // F-12: error tipado para que el Applin (y el host) distingan la
            // denegación por permiso de otros fallos.
            const err = new Error(`Capacidad '${spec.capability}' no concedida.`);
            (err as unknown as { code: string }).code = "CAPABILITY_DENIED";
            throw err;
          });
        }
      }

      await jail.set("__portalessPayload", JSON.stringify(input.payload ?? null));

      const executableBody = await resolveExecutableBody(isolate, input.code);

      const bridgeApplyOpts = { arguments: { copy: true }, result: { promise: true, copy: true } };
      const wrappedCode = `
        const payload = JSON.parse(__portalessPayload);
        const console = { log: __portalessLog };
        // F-12: lista inmutable de capacidades CONCEDIDAS + helper de consulta
        // para que el Applin no dependa de typeof caps.method === "function".
        const __portalessGrantedList = ${JSON.stringify([...grantedSet])};
        const fetchAllowed = (url, opts) => __portalessFetchRef
          ? __portalessFetchRef.apply(undefined, [url, opts ? JSON.stringify(opts) : undefined], ${JSON.stringify(bridgeApplyOpts)})
          : __portalessFetch(url, opts);
        function invokeBridge(ref, fallback, args) {
          const argsJson = JSON.stringify(args ?? null);
          if (ref) return ref.apply(undefined, [argsJson], ${JSON.stringify(bridgeApplyOpts)}).then((r) => JSON.parse(r));
          return Promise.resolve().then(() => fallback(argsJson));
        }
        const capabilities = {
          readContent: (args) => invokeBridge(__portalessReadContentRef, typeof __portalessReadContent === "function" ? __portalessReadContent : undefined, args),
          writeContent: (args) => invokeBridge(__portalessWriteContentRef, typeof __portalessWriteContent === "function" ? __portalessWriteContent : undefined, args),
          mediaRead: (args) => invokeBridge(__portalessMediaReadRef, typeof __portalessMediaRead === "function" ? __portalessMediaRead : undefined, args),
          mediaWrite: (args) => invokeBridge(__portalessMediaWriteRef, typeof __portalessMediaWrite === "function" ? __portalessMediaWrite : undefined, args),
          emailSend: (args) => invokeBridge(__portalessEmailSendRef, typeof __portalessEmailSend === "function" ? __portalessEmailSend : undefined, args),
          commerceRead: (args) => invokeBridge(__portalessCommerceReadRef, typeof __portalessCommerceRead === "function" ? __portalessCommerceRead : undefined, args),
          commerceCheckout: (args) => invokeBridge(__portalessCommerceCheckoutRef, typeof __portalessCommerceCheckout === "function" ? __portalessCommerceCheckout : undefined, args),
          storageRead: (args) => invokeBridge(__portalessStorageReadRef, typeof __portalessStorageRead === "function" ? __portalessStorageRead : undefined, args),
          storageWrite: (args) => invokeBridge(__portalessStorageWriteRef, typeof __portalessStorageWrite === "function" ? __portalessStorageWrite : undefined, args),
          agentIdentify: (args) => invokeBridge(__portalessAgentIdentifyRef, typeof __portalessAgentIdentify === "function" ? __portalessAgentIdentify : undefined, args),
          siteIdentityRead: (args) => invokeBridge(__portalessSiteIdentityReadRef, typeof __portalessSiteIdentityRead === "function" ? __portalessSiteIdentityRead : undefined, args),
          siteAdmin: (args) => invokeBridge(__portalessSiteAdminRef, typeof __portalessSiteAdmin === "function" ? __portalessSiteAdmin : undefined, args),
          grantedCapabilities: Object.freeze([...__portalessGrantedList]),
          hasCapability: (capId) => __portalessGrantedList.includes(capId),
        };
        globalThis.__portalessResultPromise = (async function(payload, console, fetchAllowed, capabilities) {
          ${executableBody}
        })(payload, console, fetchAllowed, capabilities);
        globalThis.__portalessResultPromise;
      `;

      const script = await isolate.compileScript(wrappedCode);
      const timeout = this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const rawResult = await script.run(context, { timeout, copy: true, promise: true } as any);

      abortPendingFetches();
      await Promise.allSettled(pendingFetchCalls);

      return { success: true, output: rawResult, deniedCapabilityAttempts: deniedAttempts, durationMs: Date.now() - start, provider: this.providerName };
    } catch (err) {
      abortPendingFetches();
      await Promise.allSettled(pendingFetchCalls);
      return { success: false, error: (err as Error).message, deniedCapabilityAttempts: deniedAttempts, durationMs: Date.now() - start, provider: this.providerName };
    } finally {
      abortPendingFetches();
      try { context?.release(); } catch { /* ya liberado o nunca creado */ }

      if (pool) {
        pool.release(isolate);
      } else {
        isolate.dispose();
      }
    }
  }
}