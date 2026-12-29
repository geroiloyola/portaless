// Shared resolver for Node Mode DNS-pinned SSRF fetch (createNodeSsrfFetch).
//
// In self-host Node runtime (`server/node-runtime.mjs`), `withRuntimeBindings`
// injects `createNodeSsrfFetch` via `env.__PORTALESS_SSRF_FETCH` and per-surface
// keys (`__witnessFetch`, `__applinsFetch`, `__webhookFetch`, `__apFetch`).
// If a caller invokes a function directly in Node mode (`env.__PORTALESS_RUNTIME === "node"`
// or `env.__PORTALESS_DNS_LOOKUP`), this helper lazily loads `createNodeSsrfFetch`
// from `server/node-runtime.mjs`. In Cloudflare Workers (`workerd`, where none of
// those Node bindings exist), it falls back cleanly to `globalThis.fetch` since
// Cloudflare's edge blocks private/RFC1918/loopback IPs at the platform layer.

let cachedDefaultNodeSsrfFetch = null;

async function loadCreateNodeSsrfFetch() {
  const mod = await import("../../server/node-runtime.mjs");
  return mod.createNodeSsrfFetch;
}

/**
 * Resolves the fetch implementation to use for outbound requests in `functions/`:
 * 1. Explicit `fetchImpl` override (tests or caller-provided fetcher)
 * 2. `allowInsecure` (explicit local-testing escape hatch -> `globalThis.fetch`)
 * 3. Surface-specific `env[envKey]` / `extraEnvKeys`
 * 4. Shared `env.__PORTALESS_SSRF_FETCH` (injected by `server/node-runtime.mjs`)
 * 5. Lazy `createNodeSsrfFetch(env.__PORTALESS_DNS_LOOKUP)` when Node runtime is active
 * 6. Fallback `globalThis.fetch` (Cloudflare Workers / workerd)
 */
export async function resolveNodeSsrfFetch({
  env = {},
  fetchImpl = undefined,
  envKey = null,
  extraEnvKeys = [],
  allowInsecure = false,
} = {}) {
  if (typeof fetchImpl === "function") return fetchImpl;
  if (allowInsecure) return globalThis.fetch;

  if (envKey && typeof env?.[envKey] === "function") {
    return env[envKey];
  }
  for (const key of extraEnvKeys) {
    if (typeof env?.[key] === "function") {
      return env[key];
    }
  }
  if (typeof env?.__PORTALESS_SSRF_FETCH === "function") {
    return env.__PORTALESS_SSRF_FETCH;
  }

  const hasCustomLookup = typeof env?.__PORTALESS_DNS_LOOKUP === "function";
  const isNodeRuntime = env?.__PORTALESS_RUNTIME === "node" || hasCustomLookup;
  if (isNodeRuntime) {
    const createNodeSsrfFetch = await loadCreateNodeSsrfFetch();
    if (hasCustomLookup) {
      return createNodeSsrfFetch(env.__PORTALESS_DNS_LOOKUP);
    }
    if (!cachedDefaultNodeSsrfFetch) {
      cachedDefaultNodeSsrfFetch = createNodeSsrfFetch();
    }
    return cachedDefaultNodeSsrfFetch;
  }

  return globalThis.fetch;
}
