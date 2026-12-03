import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) results.push(...walkFiles(full));
    else if (/\.(ts|tsx|js|mjs|astro)$/.test(entry)) results.push(full);
  }
  return results;
}

describe("core-manifest.json covers @portaless/visual-elements subpaths", () => {
  it("delivers packages/visual-elements/ in corePaths without colliding with userOwnedPaths", () => {
    const manifest = JSON.parse(
      readFileSync(join(process.cwd(), "core-manifest.json"), "utf8")
    ) as {
      appliedVersion: string;
      corePaths: string[];
      userOwnedPaths: string[];
    };

    expect(manifest.corePaths).toContain("packages/visual-elements/");
    for (const userPath of manifest.userOwnedPaths) {
      expect(userPath.startsWith("packages/visual-elements")).toBe(false);
    }
  });

  it("exports every @portaless/visual-elements subpath imported in src/ or functions/ and covers it via corePaths", () => {
    const manifest = JSON.parse(
      readFileSync(join(process.cwd(), "core-manifest.json"), "utf8")
    ) as { corePaths: string[] };

    const pkg = JSON.parse(
      readFileSync(join(process.cwd(), "packages/visual-elements/package.json"), "utf8")
    ) as { exports?: Record<string, unknown> };

    const exportedKeys = new Set(Object.keys(pkg.exports ?? {}));
    const files = [
      ...walkFiles(join(process.cwd(), "src")),
      ...walkFiles(join(process.cwd(), "functions")),
    ];

    const importRe = /["']@portaless\/visual-elements(?:\/([^"']+))?["']/g;
    const discoveredSubpaths = new Set<string>();

    for (const file of files) {
      const content = readFileSync(file, "utf8");
      for (const match of content.matchAll(importRe)) {
        const sub = match[1] ? `./${match[1]}` : ".";
        discoveredSubpaths.add(sub);
      }
    }

    expect(discoveredSubpaths.size).toBeGreaterThan(0);
    expect(discoveredSubpaths.has("./studio")).toBe(true);

    for (const sub of discoveredSubpaths) {
      expect(
        exportedKeys.has(sub),
        `Subpath ${sub} imported by core is missing in packages/visual-elements/package.json exports`
      ).toBe(true);
    }

    const covered = manifest.corePaths.some(
      (p) => p === "packages/visual-elements/" || p === "packages/visual-elements/package.json"
    );
    expect(covered).toBe(true);
  });
});
