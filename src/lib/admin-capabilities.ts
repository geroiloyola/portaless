export type AdminMode = "github" | "cloudflare" | "node" | "locked";

export type AdminCapability =
  | "dashboard"
  | "publications"
  | "pages"
  | "editor"
  | "appearance"
  | "plugins"
  | "updates"
  | "public-sync"
  | "wizard"
  | "agent-policy"
  | "newsletter"
  | "webmentions"
  | "federation"
  | "publish-node"
  | "security"
  | "users"
  | "node-certificates"
  | "agents"
  | "backup"
  | "settlement"
  | "email"
  | "analytics"
  | "recents"
  | "permissions"
  | "trust-svri"
  | "trust-hsvr"
  | "witness-index"
  | "authorized-agents"
  | "authorized-escrow"
  | "site-trust"
  | "wizard-rotate";

export const EDITORIAL_CAPABILITIES: readonly AdminCapability[] = [
  "dashboard",
  "publications",
  "pages",
  "editor",
  "appearance",
  "plugins",
  "updates",
  "public-sync",
  "wizard",
  "agent-policy",
];

export const SERVER_ONLY_CAPABILITIES: readonly AdminCapability[] = [
  "newsletter",
  "webmentions",
  "federation",
  "publish-node",
  "security",
  "users",
  "node-certificates",
  "agents",
  "backup",
  "settlement",
  "email",
  "analytics",
  "recents",
  "permissions",
  "trust-svri",
  "trust-hsvr",
  "witness-index",
  "authorized-agents",
  "authorized-escrow",
  "site-trust",
  "wizard-rotate",
];

export function getCapabilities(mode: AdminMode): Set<AdminCapability> {
  if (mode === "locked") {
    return new Set<AdminCapability>();
  }
  if (mode === "github") {
    return new Set<AdminCapability>(EDITORIAL_CAPABILITIES);
  }
  return new Set<AdminCapability>([
    ...EDITORIAL_CAPABILITIES,
    ...SERVER_ONLY_CAPABILITIES,
  ]);
}

export function hasCapability(
  mode: AdminMode,
  capability?: AdminCapability
): boolean {
  if (!capability) return mode !== "locked";
  return getCapabilities(mode).has(capability);
}
