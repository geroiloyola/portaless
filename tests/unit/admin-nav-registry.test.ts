import { describe, expect, it } from "vitest";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  ADMIN_EXTRA_COMMANDS,
  ADMIN_NAV_ITEMS,
  ADMIN_NON_NAV_ROUTES,
  filterAdminCommands,
  filterNavItemsByMode,
  getAdminCommands,
} from "../../src/lib/admin/nav-registry";

function listAdminPageRoutes(dir: string, rootDir: string): string[] {
  const routes: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      routes.push(...listAdminPageRoutes(full, rootDir));
      continue;
    }
    if (!/\.(astro|ts|js)$/.test(entry)) continue;
    const rel = relative(rootDir, full).replace(/\\/g, "/");
    let route = "/admin/" + rel.replace(/\.(astro|ts|js)$/, "");
    if (route === "/admin/index") route = "/admin/";
    else if (route.endsWith("/index")) route = route.slice(0, -"/index".length);
    routes.push(route);
  }
  return routes.sort();
}

describe("admin nav-registry", () => {
  it("separates primary and node-only items in github mode", () => {
    const { primary, nodeOnly } = filterNavItemsByMode("github");
    expect(primary.length).toBe(14);
    expect(nodeOnly.length).toBeGreaterThan(10);
    expect(primary.every((item) => item.githubDirect)).toBe(true);
    expect(nodeOnly.every((item) => !item.githubDirect)).toBe(true);
  });

  it("exposes all nav items as primary in node and cloudflare modes", () => {
    for (const mode of ["node", "cloudflare"] as const) {
      const { primary, nodeOnly } = filterNavItemsByMode(mode);
      expect(primary.length).toBe(ADMIN_NAV_ITEMS.length);
      expect(nodeOnly.length).toBe(0);
    }
  });

  it("filters commands by mode, substring, accents, and initials", () => {
    const cmds = getAdminCommands();
    expect(filterAdminCommands(cmds, "pub", "github").some((c) => c.id === "publications")).toBe(true);
    expect(filterAdminCommands(cmds, "agentes", "github").some((c) => c.id === "agent-policy")).toBe(true);
    expect(filterAdminCommands(cmds, "seguridad", "github")).toHaveLength(0);
    expect(filterAdminCommands(cmds, "seguridad", "node").some((c) => c.id === "security")).toBe(true);
    expect(filterAdminCommands(cmds, "paginas", "github").some((c) => c.id === "pages")).toBe(true);
    expect(filterAdminCommands(cmds, "ev", "github").some((c) => c.id === "editor")).toBe(true);
    expect(filterAdminCommands(cmds, "", "locked")).toHaveLength(0);
  });

  it("accounts for every route in src/pages/admin/", () => {
    const adminRoot = join(process.cwd(), "src/pages/admin");
    const diskRoutes = listAdminPageRoutes(adminRoot, adminRoot);
    const registered = new Set<string>([
      ...ADMIN_NAV_ITEMS.map((item) => item.href),
      ...ADMIN_EXTRA_COMMANDS.map((cmd) => cmd.href.split("?")[0]),
      ...ADMIN_NON_NAV_ROUTES,
    ]);

    const missing = diskRoutes.filter((route) => {
      if (registered.has(route)) return false;
      // Dynamic route like /admin/site-trust/[siteId]/self matches concrete command /admin/site-trust/default/self
      if (route === "/admin/site-trust/[siteId]/self" && registered.has("/admin/site-trust/default/self")) {
        return false;
      }
      return true;
    });

    expect(missing, `Unregistered admin routes: ${missing.join(", ")}`).toEqual([]);
  });
});
