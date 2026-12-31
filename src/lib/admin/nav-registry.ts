import {
  getCapabilities,
  type AdminCapability,
  type AdminMode,
} from "../admin-capabilities";

export type AdminIconName =
  | "dashboard"
  | "publications"
  | "pages"
  | "editor"
  | "appearance"
  | "plugins"
  | "updates"
  | "wizard"
  | "server"
  | "shield"
  | "users"
  | "mail"
  | "globe"
  | "activity"
  | "search"
  | "external"
  | "sun"
  | "moon"
  | "menu"
  | "collapse"
  | "close"
  | "user"
  | "key"
  | "check"
  | "sparkle"
  | "edit";

export type AdminNavGroup = "editorial" | "site" | "server" | "trust";

export interface AdminNavItem {
  id: string;
  label: string;
  href: string;
  icon: AdminIconName;
  group: AdminNavGroup;
  requires: AdminCapability;
  shortcut?: string;
  keywords?: string[];
  /** True when shown in main editorial/site nav even in GitHub Direct mode. */
  githubDirect?: boolean;
  /** True when shown in Simple Mode daily navigation (SSOT for desktop rail, drawer & mobile dock). */
  simpleTier?: boolean;
  /** Optional Simple Mode href override when the daily destination differs from Advanced view. */
  simpleHref?: string;
  /** Optional i18n key for the Simple Mode short label. */
  simpleLabelKey?: string;
}

export interface AdminCommand {
  id: string;
  label: string;
  hint: string;
  group: AdminNavGroup;
  requires?: AdminCapability;
  href: string;
  keywords?: string[];
}

export const ADMIN_NAV_ITEMS: readonly AdminNavItem[] = [
  // Primary editorial & site tools (operational in GitHub Direct + Node + Cloudflare)
  {
    id: "dashboard",
    label: "Escritorio",
    href: "/admin/",
    icon: "dashboard",
    group: "editorial",
    requires: "dashboard",
    shortcut: "g d",
    keywords: ["inicio", "home", "panel", "admin"],
    githubDirect: true,
    simpleTier: true,
    simpleLabelKey: "dock.home",
  },
  {
    id: "publications",
    label: "Publicaciones",
    href: "/admin/editorial?view=published",
    icon: "publications",
    group: "editorial",
    requires: "publications",
    shortcut: "g p",
    keywords: ["blog", "posts", "articulos", "markdown", "publications"],
    githubDirect: true,
    simpleTier: true,
    simpleHref: "/admin/publications",
    simpleLabelKey: "dock.write",
  },
  {
    id: "pub-drafts",
    label: "Borradores",
    href: "/admin/editorial?view=drafts",
    icon: "edit",
    group: "editorial",
    requires: "publications",
    keywords: ["drafts", "borradores", "locales"],
    githubDirect: true,
  },
  {
    id: "pub-scheduled",
    label: "Programadas",
    href: "/admin/editorial?view=scheduled",
    icon: "activity",
    group: "editorial",
    requires: "publications",
    keywords: ["scheduled", "programadas", "publishAt"],
    githubDirect: true,
  },
  {
    id: "pub-manual",
    label: "Publicación Manual",
    href: "/admin/publications?new=manual",
    icon: "user",
    group: "editorial",
    requires: "publications",
    keywords: ["manual", "autoría humana", "nueva"],
    githubDirect: true,
  },
  {
    id: "pub-review",
    label: "Revisar Publicaciones",
    href: "/admin/editorial?view=review",
    icon: "check",
    group: "editorial",
    requires: "publications",
    keywords: ["review", "revisar", "auto", "agentes"],
    githubDirect: true,
  },
  {
    id: "flairs",
    label: "Flairs / Temas",
    href: "/admin/flairs",
    icon: "sparkle",
    group: "editorial",
    requires: "publications",
    keywords: ["flairs", "temas", "tags", "etiquetas"],
    githubDirect: true,
  },
  {
    id: "pages",
    label: "Páginas",
    href: "/admin/pages",
    icon: "pages",
    group: "editorial",
    requires: "pages",
    keywords: ["paginas", "rutas", "propuestas"],
    githubDirect: true,
    simpleTier: true,
    simpleLabelKey: "dock.pages",
  },
  {
    id: "editor",
    label: "Editor Visual",
    href: "/admin/editor",
    icon: "editor",
    group: "editorial",
    requires: "editor",
    shortcut: "g e",
    keywords: ["visual elements", "bloques", "portada"],
    githubDirect: true,
  },
  {
    id: "appearance",
    label: "Apariencia",
    href: "/admin/appearance",
    icon: "appearance",
    group: "site",
    requires: "appearance",
    shortcut: "g a",
    keywords: ["tema", "skin", "colores", "header", "menu"],
    githubDirect: true,
    simpleTier: true,
    simpleLabelKey: "dock.look",
  },
  {
    id: "plugins",
    label: "Plugins y firmas",
    href: "/admin/plugins",
    icon: "plugins",
    group: "site",
    requires: "plugins",
    keywords: ["extensiones", "ed25519", "firmas"],
    githubDirect: true,
  },
  {
    id: "updates",
    label: "Actualizaciones",
    href: "/admin/updates",
    icon: "updates",
    group: "site",
    requires: "updates",
    keywords: ["core", "version", "upgrade"],
    githubDirect: true,
  },
  {
    id: "backups",
    label: "Backups",
    href: "/admin/backups",
    icon: "server",
    group: "site",
    requires: "updates",
    keywords: ["backup", "restore", "export", "respaldo", "restaurar"],
    githubDirect: true,
  },
  {
    id: "public-sync",
    label: "Sitio Público",
    href: "/admin/public-sync",
    icon: "globe",
    group: "site",
    requires: "public-sync",
    keywords: ["public", "priv", "dual-repo", "sync", "proyeccion", "publicar"],
    githubDirect: true,
  },
  {
    id: "wizard",
    label: "Asistente inicial",
    href: "/admin/wizard",
    icon: "wizard",
    group: "site",
    requires: "wizard",
    keywords: ["onboarding", "configurar", "setup"],
    githubDirect: true,
  },
  {
    id: "agent-policy",
    label: "Límites de agentes IA",
    href: "/admin/agent-policy",
    icon: "shield",
    group: "site",
    requires: "agent-policy",
    keywords: ["agentes", "ia", "policy", "agents.md", "limites", "permisos", "apwc"],
    githubDirect: true,
  },

  // Server / Node-only tools (visible in Node/Cloudflare, collapsed under "Disponible con un Nodo" in GitHub mode)
  {
    id: "newsletter",
    label: "Newsletter",
    href: "/admin/newsletter",
    icon: "mail",
    group: "server",
    requires: "newsletter",
    keywords: ["boletin", "suscriptores", "correo"],
  },
  {
    id: "webmentions",
    label: "Webmentions",
    href: "/admin/webmentions",
    icon: "globe",
    group: "server",
    requires: "webmentions",
    keywords: ["menciones", "indieweb"],
  },
  {
    id: "federation",
    label: "Federación (did:apw)",
    href: "/admin/federation",
    icon: "globe",
    group: "server",
    requires: "federation",
    keywords: ["apw", "nodos", "explore"],
  },
  {
    id: "publish",
    label: "Publicar a GitHub Pages",
    href: "/admin/publish",
    icon: "server",
    group: "server",
    requires: "publish-node",
    keywords: ["deploy", "exportar"],
  },
  {
    id: "security",
    label: "Seguridad y Gatekeeper",
    href: "/admin/security",
    icon: "shield",
    group: "server",
    requires: "security",
    shortcut: "g s",
    keywords: ["2fa", "totp", "contrasena", "gatekeeper"],
  },
  {
    id: "users",
    label: "Usuarios y roles",
    href: "/admin/users",
    icon: "users",
    group: "server",
    requires: "users",
    keywords: ["cuentas", "rbac", "roles"],
  },
  {
    id: "permissions",
    label: "Centro de Permisos",
    href: "/admin/permissions",
    icon: "shield",
    group: "server",
    requires: "permissions",
    keywords: ["capacidades", "grants", "sandbox"],
  },
  {
    id: "agents",
    label: "Acceso de agentes",
    href: "/admin/agents",
    icon: "shield",
    group: "server",
    requires: "agents",
    keywords: ["bots", "ia", "pay-per-crawl"],
  },
  {
    id: "backup",
    label: "Backups del nodo",
    href: "/admin/backup",
    icon: "server",
    group: "server",
    requires: "backup",
    keywords: ["sqlite", "respaldo", "restaurar"],
  },
  {
    id: "settlement",
    label: "Liquidaciones",
    href: "/admin/settlement",
    icon: "server",
    group: "server",
    requires: "settlement",
    keywords: ["cobros", "escrow"],
  },
  {
    id: "email",
    label: "Email transaccional",
    href: "/admin/settings/email",
    icon: "mail",
    group: "server",
    requires: "email",
    keywords: ["smtp", "webhook"],
  },
  {
    id: "analytics",
    label: "Analytics",
    href: "/admin/analytics",
    icon: "activity",
    group: "server",
    requires: "analytics",
    keywords: ["metricas", "plausible", "umami"],
  },
  {
    id: "recents",
    label: "Actividad reciente",
    href: "/admin/recents",
    icon: "activity",
    group: "server",
    requires: "recents",
    keywords: ["historial", "log", "eventos"],
  },

  // Trust & Protocol tools (Node-only)
  {
    id: "node-certificates",
    label: "Certificados del nodo",
    href: "/admin/node-certificates",
    icon: "key",
    group: "trust",
    requires: "node-certificates",
    keywords: ["ed25519", "certificadores"],
  },
  {
    id: "trust-svri",
    label: "SVRI",
    href: "/admin/trust-svri",
    icon: "shield",
    group: "trust",
    requires: "trust-svri",
    keywords: ["reputacion", "verared"],
  },
  {
    id: "trust-hsvr",
    label: "HSVR",
    href: "/admin/trust/hsvr",
    icon: "shield",
    group: "trust",
    requires: "trust-hsvr",
    keywords: ["human", "verificacion"],
  },
  {
    id: "witness-index",
    label: "Portaless Index (Witness)",
    href: "/admin/witness-index",
    icon: "globe",
    group: "trust",
    requires: "witness-index",
    keywords: ["testigos", "index"],
  },
  {
    id: "authorized-agents",
    label: "Agentes autorizados",
    href: "/admin/authorized-agents",
    icon: "shield",
    group: "trust",
    requires: "authorized-agents",
    keywords: ["mcp", "web-bot-auth"],
  },
  {
    id: "authorized-escrow",
    label: "Proveedores Escrow",
    href: "/admin/authorized-escrow-providers",
    icon: "shield",
    group: "trust",
    requires: "authorized-escrow",
    keywords: ["escrow", "pagos"],
  },
  {
    id: "wizard-rotate",
    label: "Rotar identidad del nodo",
    href: "/admin/wizard/rotate-identity",
    icon: "key",
    group: "trust",
    requires: "wizard-rotate",
    keywords: ["did:apw", "claves", "rotacion"],
  },
];

export const ADMIN_EXTRA_COMMANDS: readonly AdminCommand[] = [
  {
    id: "edit-home",
    label: "Editar portada (/)",
    hint: "Editor Visual · slug=home",
    group: "editorial",
    requires: "editor",
    href: "/admin/editor?slug=home",
    keywords: ["home", "portada", "index"],
  },
  {
    id: "site-trust-self",
    label: "Autoevaluación de confianza del sitio",
    hint: "/admin/site-trust/default/self",
    group: "trust",
    requires: "site-trust",
    href: "/admin/site-trust/default/self",
    keywords: ["trustscore", "self"],
  },
];

/**
 * Auth-flow and internal wizard sub-routes intentionally excluded from sidebar/palette navigation.
 */
export const ADMIN_NON_NAV_ROUTES: readonly string[] = [
  // Container routes reached through nav entries that carry a query string (?view= / ?new=).
  "/admin/editorial",
  "/admin/publications",
  "/admin/api/me",
  "/admin/theme-canvas.css",
  "/admin/login",
  "/admin/login-mfa",
  "/admin/password-reset",
  "/admin/wizard/step-1-intent",
  "/admin/wizard/step-2-infrastructure",
  "/admin/wizard/step-4-backup-key",
  "/admin/wizard/step-5-admin-credentials",
  // PR 3: consola de un Applin, alcanzada desde el catálogo de /admin/plugins
  // con ?id=<pluginId> (no es entrada propia del sidebar/palette).
  "/admin/plugins/app",
];

export function getAdminCommands(): AdminCommand[] {
  const fromNav: AdminCommand[] = ADMIN_NAV_ITEMS.map((item) => ({
    id: item.id,
    label: item.label,
    hint: item.shortcut ? `Atajo: ${item.shortcut}` : item.href,
    group: item.group,
    requires: item.requires,
    href: item.href,
    keywords: item.keywords,
  }));
  return [...fromNav, ...ADMIN_EXTRA_COMMANDS];
}

export function filterNavItemsByMode(mode: AdminMode): {
  primary: AdminNavItem[];
  nodeOnly: AdminNavItem[];
} {
  const caps = getCapabilities(mode);
  const primary: AdminNavItem[] = [];
  const nodeOnly: AdminNavItem[] = [];
  for (const item of ADMIN_NAV_ITEMS) {
    if (caps.has(item.requires)) {
      primary.push(item);
    } else if (mode === "github") {
      nodeOnly.push(item);
    }
  }
  return { primary, nodeOnly };
}

/**
 * Returns the 4 canonical Simple Mode daily destinations from ADMIN_NAV_ITEMS
 * (Home, Write, Pages, Look) with their Simple Mode hrefs.
 */
export function getSimpleNavItems(): AdminNavItem[] {
  return ADMIN_NAV_ITEMS.filter((item) => item.simpleTier).map((item) => ({
    ...item,
    href: item.simpleHref ?? item.href,
  }));
}

function normalizeQuery(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function matchesInitials(target: string, query: string): boolean {
  if (!query) return true;
  const words = target.split(/\s+/).filter(Boolean);
  const initials = words.map((w) => w[0] || "").join("");
  return initials.includes(query);
}

export function filterAdminCommands(
  commands: readonly AdminCommand[],
  query: string,
  mode: AdminMode
): AdminCommand[] {
  const caps = getCapabilities(mode);
  const q = normalizeQuery(query);
  return commands.filter((cmd) => {
    if (cmd.requires && !caps.has(cmd.requires)) return false;
    if (!q) return true;
    const haystack = normalizeQuery(
      `${cmd.label} ${cmd.hint} ${cmd.href} ${(cmd.keywords || []).join(" ")}`
    );
    return haystack.includes(q) || matchesInitials(normalizeQuery(cmd.label), q);
  });
}
