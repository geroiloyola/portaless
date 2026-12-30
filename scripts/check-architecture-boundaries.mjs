// Architecture import-boundary analyzer (ROADMAP P2 E-07).
// Modes:
//   --report (default): prints deterministic baseline metrics and exits 0.
//   --strict: exits 1 on any cycle, layer/org violation, or deep src/ import.
//   --json: prints machine-readable JSON report.
// When GITHUB_STEP_SUMMARY is set, appends a Markdown summary table.
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { dirname, extname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CODE_EXTENSIONS = new Set([".ts", ".js", ".mjs", ".cjs", ".astro"]);
const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  ".astro",
  "coverage",
  "test-results",
  ".venv",
  "__pycache__",
]);
const L5_ROOTS = ["src", "functions", "server", "scripts"];

export const PACKAGE_LAYERS = Object.freeze({
  // Contracts
  "docs/protocol-apw": { layer: "Contracts", org: "verared" },
  "plugin-sdk": { layer: "Contracts", org: "geroiloyola" },
  // L0-net (neutral)
  net: { layer: "L0-net", org: "verared" },
  // L1 Vera Trust Stack core
  "apw-resolver": { layer: "L1", org: "verared" },
  "ltp-engine": { layer: "L1", org: "verared" },
  "ltp-reputation": { layer: "L1", org: "verared" },
  // L2 Neutral Trust Layer
  "trust-layer": { layer: "L2", org: "verared" },
  "cloud-images": { layer: "L2", org: "verared" },
  "identity-atproto": { layer: "L2", org: "verared" },
  // Node L0 (Portaless host persistence & services)
  "sqlite-driver": { layer: "Node-L0", org: "geroiloyola" },
  "persistence-migrations": { layer: "Node-L0", org: "geroiloyola" },
  "email-transport": { layer: "Node-L0", org: "geroiloyola" },
  "trust-storage-adapters": { layer: "Node-L0", org: "geroiloyola" },
  // L3 CMS kernel
  "visual-elements": { layer: "L3", org: "geroiloyola" },
  "deploy-engine": { layer: "L3", org: "geroiloyola" },
  auth: { layer: "L3", org: "geroiloyola" },
  dashboard: { layer: "L3", org: "geroiloyola" },
  permissions: { layer: "L3", org: "geroiloyola" },
  "plugin-sandbox": { layer: "L3", org: "geroiloyola" },
  portability: { layer: "L3", org: "geroiloyola" },
  onboarding: { layer: "L3", org: "geroiloyola" },
  "ai-provider": { layer: "L3", org: "geroiloyola" },
  // L4 Surfaces
  "mcp-server": { layer: "L4", org: "geroiloyola" },
  // Extensions (plugins)
  "commerce-plugin": { layer: "Extensions", org: "geroiloyola" },
  "posse-syndicator-plugin": { layer: "Extensions", org: "geroiloyola" },
  // L5 Composition roots
  src: { layer: "L5", org: "geroiloyola" },
  functions: { layer: "L5", org: "geroiloyola" },
  server: { layer: "L5", org: "geroiloyola" },
  scripts: { layer: "L5", org: "geroiloyola" },
});

// Explicit acyclic intra-layer edges permitted by docs/architecture/ARCHITECTURE.md §3.
export const INTRA_LAYER_ALLOWLIST = new Set([
  "cloud-images->trust-layer",
  "identity-atproto->trust-layer",
  "persistence-migrations->sqlite-driver",
  "trust-storage-adapters->sqlite-driver",
  "trust-storage-adapters->persistence-migrations",
  "deploy-engine->visual-elements",
  "dashboard->auth",
  "plugin-sandbox->permissions",
  "onboarding->visual-elements",
]);

const ALLOWED_TARGET_LAYERS = Object.freeze({
  Contracts: new Set(),
  "L0-net": new Set(),
  L1: new Set(["L0-net"]),
  L2: new Set(["L1", "L0-net"]),
  "Node-L0": new Set(["L2", "L1", "L0-net"]),
  L3: new Set(["L2", "L1", "L0-net", "Node-L0", "Contracts"]),
  L4: new Set(["L3", "L2", "L1", "L0-net", "Node-L0", "Contracts"]),
  L5: new Set(["L4", "L3", "L2", "L1", "L0-net", "Node-L0", "Contracts", "Extensions", "L5"]),
  Extensions: new Set(["Contracts"]),
});

function stripComments(source) {
  let out = "";
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    // Preserve string literals so comment markers inside strings are untouched.
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = source[i];
        out += c;
        if (c === "\\" && i + 1 < n) {
          i++;
          out += source[i];
        } else if (c === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
        i++;
      }
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Extracts static imports/exports (including `import type` / `export type`),
 * side-effect imports, dynamic `import(...)`, and `require(...)` specifiers.
 */
export function extractSpecifiers(source) {
  const clean = stripComments(source);
  const results = [];
  const patterns = [
    // import ... from 'x' | import type ... from 'x' | export ... from 'x' | export type ... from 'x'
    /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)["']([^"']+)["']/g,
    // side-effect: import 'x'
    /\bimport\s+["']([^"']+)["']/g,
    // dynamic import('x')
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    // require('x')
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  const seen = new Set();
  for (const re of patterns) {
    for (const match of clean.matchAll(re)) {
      const spec = match[1];
      const idx = match.index ?? 0;
      const line = clean.slice(0, idx).split("\n").length;
      const key = `${line}:${spec}`;
      if (!seen.has(key)) {
        seen.add(key);
        results.push({ specifier: spec, line });
      }
    }
  }
  return results;
}

function isTestFile(relPath) {
  return (
    /(?:^|\/)(?:tests?|__tests__)\//.test(relPath) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(relPath)
  );
}

function walkFiles(dir, root, out) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, root, out);
      continue;
    }
    if (!CODE_EXTENSIONS.has(extname(entry.name))) continue;
    const rel = relative(root, full).replaceAll("\\", "/");
    if (isTestFile(rel)) continue;
    out.push({ full, rel });
  }
}

function unitForPath(relPath) {
  if (relPath.startsWith("docs/protocol-apw/")) return "docs/protocol-apw";
  if (relPath.startsWith("packages/")) {
    const seg = relPath.split("/")[1];
    return seg || null;
  }
  const top = relPath.split("/")[0];
  if (L5_ROOTS.includes(top)) return top;
  return null;
}

function resolveTarget(root, fromFileRel, specifier) {
  // Scoped package imports: @portaless/<pkg>(/subpath) or @verared/<pkg>(/subpath)
  const scoped = specifier.match(/^@(portaless|verared)\/([a-z0-9-]+)(\/.*)?$/);
  if (scoped) {
    const pkg = scoped[2];
    const subpath = scoped[3] || "";
    const isDeepSrc = /^\/src(?:\/|$)/.test(subpath);
    return {
      targetUnit: pkg,
      targetPath: specifier,
      kind: isDeepSrc ? "deep-src" : "package-entry",
    };
  }
  if (!specifier.startsWith(".")) return null;

  const absTarget = resolve(dirname(resolve(root, fromFileRel)), specifier);
  const relTarget = relative(root, absTarget).replaceAll("\\", "/");
  if (relTarget.startsWith("..")) return null;

  const targetUnit = unitForPath(relTarget);
  if (!targetUnit) return null;

  const isDeepSrc = /^packages\/[a-z0-9-]+\/src(?:\/|$)/.test(relTarget);
  return {
    targetUnit,
    targetPath: relTarget,
    kind: isDeepSrc ? "deep-src" : "relative",
  };
}

function classifyLayerViolation(fromUnit, toUnit) {
  const fromMeta = PACKAGE_LAYERS[fromUnit];
  const toMeta = PACKAGE_LAYERS[toUnit];
  if (!fromMeta || !toMeta) return null;
  if (fromUnit === toUnit) return null;

  // Contracts must never import Portaless runtime code.
  if (fromMeta.layer === "Contracts") {
    return "contracts-to-portaless";
  }

  // Extensions may only import plugin-sdk.
  if (fromMeta.layer === "Extensions") {
    return toUnit === "plugin-sdk" ? null : "extension-to-core";
  }

  // verared packages must never import geroiloyola packages.
  if (fromMeta.org === "verared" && toMeta.org === "geroiloyola") {
    return "verared-to-geroiloyola";
  }

  // L4 (mcp-server) must never import L5 (src/functions/server/scripts).
  if (fromMeta.layer === "L4" && toMeta.layer === "L5") {
    return "l4-to-l5";
  }

  // Same-layer edges must be explicitly allowlisted (except L5->L5).
  if (fromMeta.layer === toMeta.layer) {
    if (fromMeta.layer === "L5") return null;
    const edgeKey = `${fromUnit}->${toUnit}`;
    return INTRA_LAYER_ALLOWLIST.has(edgeKey) ? null : "disallowed-intra-layer";
  }

  const allowed = ALLOWED_TARGET_LAYERS[fromMeta.layer];
  if (!allowed || !allowed.has(toMeta.layer)) {
    if (fromMeta.layer === "L1" && toMeta.layer === "L2") return "l1-to-l2";
    if (fromMeta.layer === "L2" && toMeta.layer === "L3") return "l2-to-l3";
    return "upward-layer-violation";
  }

  // L3/L4 may import plugin-sdk (Contracts), not docs/protocol-apw runtime.
  if (toUnit === "docs/protocol-apw" && fromMeta.layer !== "L5") {
    return "runtime-to-spec-tree";
  }

  return null;
}

/**
 * Finds strongly connected components of size > 1 (cycles) deterministically.
 */
export function findCycles(adjacency) {
  const nodes = [...adjacency.keys()].sort();
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const stack = [];
  const onStack = new Set();
  const cycles = [];

  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    const neighbors = [...(adjacency.get(v) || [])].sort();
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc = [];
      while (true) {
        const w = stack.pop();
        onStack.delete(w);
        scc.push(w);
        if (w === v) break;
      }
      if (scc.length > 1) {
        cycles.push(scc.sort());
      }
    }
  }

  for (const node of nodes) {
    if (!indices.has(node)) strongConnect(node);
  }
  return cycles.sort((a, b) => a.join(",").localeCompare(b.join(",")));
}

export function checkLicenses(root) {
  const violations = [];
  const checkPkg = (relPkgJson, expectedLicense, requireLicenseFile = false) => {
    const full = resolve(root, relPkgJson);
    if (!existsSync(full)) return;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(full, "utf8"));
    } catch {
      violations.push({ file: relPkgJson, reason: "invalid-package-json", expected: expectedLicense, actual: null });
      return;
    }
    if (parsed.license !== expectedLicense) {
      violations.push({
        file: relPkgJson,
        reason: "license-mismatch",
        expected: expectedLicense,
        actual: parsed.license ?? null,
      });
    }
    if (requireLicenseFile) {
      const licPath = resolve(dirname(full), "LICENSE");
      if (!existsSync(licPath)) {
        violations.push({
          file: relative(root, licPath).replaceAll("\\", "/"),
          reason: "missing-license-file",
          expected: expectedLicense,
          actual: null,
        });
      }
    }
  };

  checkPkg("package.json", "AGPL-3.0-or-later");
  checkPkg("docs/protocol-apw/package.json", "CC-BY-4.0");
  checkPkg("packages/plugin-sdk/package.json", "MIT");

  const packagesDir = resolve(root, "packages");
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === "plugin-sdk") continue;
      const meta = PACKAGE_LAYERS[entry.name];
      if (!meta) continue;
      const relPkg = `packages/${entry.name}/package.json`;
      if (meta.org === "verared") {
        checkPkg(relPkg, "Apache-2.0", true);
      } else {
        checkPkg(relPkg, "AGPL-3.0-or-later", false);
      }
    }
  }
  return violations;
}

const VERARED_MIGRATED_DIRS = [
  "net",
  "apw-resolver",
  "ltp-engine",
  "ltp-reputation",
  "trust-layer",
  "cloud-images",
  "identity-atproto",
];

const VERARED_REQUIRED_PACKAGES = [
  "@verared/net",
  "@verared/apw",
  "@verared/local-trust",
  "@verared/reputation",
  "@verared/trust-layer",
  "@verared/cloud-images",
  "@verared/identity-atproto",
  "@verared/gerarion-time",
];

export function checkVeraredPin(root) {
  const violations = [];
  const pinPath = resolve(root, "SPEC-PIN.json");
  if (!existsSync(pinPath)) return violations;

  let pin;
  try {
    pin = JSON.parse(readFileSync(pinPath, "utf8"));
  } catch {
    violations.push({ file: "SPEC-PIN.json", reason: "invalid-spec-pin-json" });
    return violations;
  }

  // M-11 (Ola 4 PR-1): SPEC-PIN.json es SSOT de 3 ejes independientes:
  //   spec  — verared/vera-trust-spec (tarball @verared/spec + digests + vectores v2)
  //   stack — verared/vera-trust-stack (paquetes @verared/* de confianza)
  //   time  — verared/gerarion (@verared/gerarion-time), NUNCA mezclado con stack
  const spec = pin.spec;
  const stack = pin.stack;
  const time = pin.time;
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    violations.push({ file: "SPEC-PIN.json", reason: "missing-spec-axis" });
  }
  if (!stack || typeof stack !== "object" || Array.isArray(stack)) {
    violations.push({ file: "SPEC-PIN.json", reason: "missing-stack-axis" });
  }
  if (!time || typeof time !== "object" || Array.isArray(time)) {
    violations.push({ file: "SPEC-PIN.json", reason: "missing-time-axis" });
  }
  if (violations.length > 0) return violations;

  if (!/^[a-f0-9]{40}$/.test(spec.commit || "")) {
    violations.push({ file: "SPEC-PIN.json", reason: "invalid-spec-commit" });
  }
  if (!spec.tag) {
    violations.push({ file: "SPEC-PIN.json", reason: "missing-spec-tag" });
  }
  if (spec.digests?.corpusDigest !== "wNQ9gG2BPs8JO1wPsiPgoz265juDT-TCjuGMbTzSYXA") {
    violations.push({ file: "SPEC-PIN.json", reason: "corpus-digest-mismatch" });
  }
  if (!stack.version || !stack.tag) {
    violations.push({ file: "SPEC-PIN.json", reason: "missing-stack-version" });
  }
  if (!/^[a-f0-9]{40}$/.test(stack.commit || "")) {
    violations.push({ file: "SPEC-PIN.json", reason: "invalid-stack-commit" });
  }
  if (!stack.packages || typeof stack.packages !== "object" || Array.isArray(stack.packages)) {
    violations.push({ file: "SPEC-PIN.json", reason: "missing-stack-packages" });
  }
  if (!time.version || !time.tag) {
    violations.push({ file: "SPEC-PIN.json", reason: "missing-time-version" });
  }
  if (!/^[a-f0-9]{40}$/.test(time.commit || "")) {
    violations.push({ file: "SPEC-PIN.json", reason: "invalid-time-commit" });
  }
  if (time.package !== "@verared/gerarion-time") {
    violations.push({ file: "SPEC-PIN.json", reason: "invalid-time-package" });
  }

  // Fase 2 / Lote 2.1: pin.tarball y pin.version se validan de verdad (no solo
  // commit/tag), y la releaseUrl debe coincidir exactamente con lo declarado
  // en package.json y package-lock.json.
  const PIN_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
  const PIN_SHA256_RE = /^[a-f0-9]{64}$/;
  if (!PIN_SEMVER_RE.test(spec.version || "")) {
    violations.push({ file: "SPEC-PIN.json", reason: "invalid-spec-version" });
  }
  const pinTarball = spec.tarball || {};
  if (typeof pinTarball.filename !== "string" || !pinTarball.filename.endsWith(".tgz")) {
    violations.push({ file: "SPEC-PIN.json", reason: "invalid-tarball-filename" });
  }
  if (typeof pinTarball.sha256 !== "string" || !PIN_SHA256_RE.test(pinTarball.sha256)) {
    violations.push({ file: "SPEC-PIN.json", reason: "invalid-tarball-sha256" });
  }
  const expectedSpecReleaseUrl = `https://github.com/verared/vera-trust-spec/releases/download/${spec.tag}/${pinTarball.filename}`;
  if (spec.tag && pinTarball.filename && pinTarball.releaseUrl !== expectedSpecReleaseUrl) {
    violations.push({ file: "SPEC-PIN.json", reason: "tarball-release-url-mismatch" });
  }

  for (const dir of VERARED_MIGRATED_DIRS) {
    if (existsSync(resolve(root, "packages", dir))) {
      violations.push({ file: `packages/${dir}`, reason: "duplicated-verared-package" });
    }
  }
  if (existsSync(resolve(root, "packages", "plugin-sdk"))) {
    violations.push({ file: "packages/plugin-sdk", reason: "duplicated-plugin-sdk-package" });
  }
  if (existsSync(resolve(root, "site-profiles", "demo"))) {
    violations.push({ file: "site-profiles/demo", reason: "duplicated-demo-templates" });
  }
  if (existsSync(resolve(root, "docs", "screenshots"))) {
    violations.push({ file: "docs/screenshots", reason: "forbidden-docs-screenshots" });
  }

  const localSpecDir = resolve(root, "docs/protocol-apw");
  if (existsSync(localSpecDir)) {
    for (const entry of readdirSync(localSpecDir, { withFileTypes: true })) {
      if (entry.name === "README.md" && entry.isFile()) continue;
      violations.push({ file: `docs/protocol-apw/${entry.name}`, reason: "duplicated-verared-spec" });
    }
  }

  const EXACT_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
  const SHA512_INTEGRITY_RE = /^sha512-[A-Za-z0-9+/]+=*$/;

  const rootPkgPath = resolve(root, "package.json");
  if (existsSync(rootPkgPath)) {
    try {
      const rootPkg = JSON.parse(readFileSync(rootPkgPath, "utf8"));
      const allDeps = {
        ...(rootPkg.dependencies || {}),
        ...(rootPkg.devDependencies || {}),
      };
      // M-11: el eje "stack" y el eje "time" se validan de forma independente.
      // @verared/gerarion-time NUNCA se compara contra stack.version.
      for (const name of VERARED_REQUIRED_PACKAGES) {
        const declared = allDeps[name];
        const isTimeAxis = name === "@verared/gerarion-time";
        const expectedVersion = isTimeAxis ? time.version : stack.version;
        if (declared === undefined) {
          // @verared/gerarion-time es obligatorio desde v1.9.0 (Lote 2.1):
          // sin él no hay TCJ/IERS-C-2026.1 y el pin v2 queda incompleto.
          if (isTimeAxis) {
            violations.push({ file: "package.json", reason: `missing-verared-package:${name}` });
          }
          continue;
        }
        if (typeof declared !== "string" || !EXACT_SEMVER_RE.test(declared)) {
          violations.push({ file: "package.json", reason: `unpinned-verared-version:${name}` });
        } else if (expectedVersion && declared !== expectedVersion) {
          violations.push({
            file: "package.json",
            reason: isTimeAxis ? `verared-time-version-mismatch:${name}` : `verared-stack-version-mismatch:${name}`,
          });
        } else if (!isTimeAxis && stack.packages && stack.packages[name] !== declared) {
          // El eje stack debe listar explícitamente cada paquete de confianza.
          violations.push({ file: "SPEC-PIN.json", reason: `stack-package-not-listed:${name}` });
        }
      }
    } catch {
      violations.push({ file: "package.json", reason: "invalid-root-package-json" });
    }
  }

  const lockPath = resolve(root, "package-lock.json");
  if (existsSync(lockPath)) {
    try {
      const lock = JSON.parse(readFileSync(lockPath, "utf8"));
      const pkgs = lock.packages || {};
      for (const name of VERARED_REQUIRED_PACKAGES) {
        const entry = pkgs[`node_modules/${name}`];
        const resolved = String(entry?.resolved || "");
        const integrity = String(entry?.integrity || "");
        const version = String(entry?.version || "");
        const isTimeAxis = name === "@verared/gerarion-time";
        const expectedVersion = isTimeAxis ? time.version : stack.version;
        if (!entry) {
          violations.push({ file: "package-lock.json", reason: `missing-verared-lock-entry:${name}` });
        } else {
          if (!resolved.startsWith(`https://registry.npmjs.org/${name}/-/`)) {
            violations.push({ file: "package-lock.json", reason: `invalid-verared-registry-source:${name}` });
          }
          if (!EXACT_SEMVER_RE.test(version) || (expectedVersion && version !== expectedVersion)) {
            violations.push({
              file: "package-lock.json",
              reason: isTimeAxis ? `invalid-verared-time-lock-version:${name}` : `invalid-verared-lock-version:${name}`,
            });
          }
          if (!SHA512_INTEGRITY_RE.test(integrity)) {
            violations.push({ file: "package-lock.json", reason: `missing-verared-integrity:${name}` });
          }
        }
      }
      const specEntry = pkgs["node_modules/@verared/spec"];
      const specResolved = String(specEntry?.resolved || "");
      const specIntegrity = String(specEntry?.integrity || "");
      if (!specEntry) {
        violations.push({ file: "package-lock.json", reason: "missing-verared-lock-entry:@verared/spec" });
      } else if (specResolved.includes("registry.npmjs.org") || !specResolved.startsWith("https://github.com/verared/vera-trust-spec/releases/download/")) {
        violations.push({ file: "package-lock.json", reason: "invalid-verared-tarball-source:@verared/spec" });
      } else if (!SHA512_INTEGRITY_RE.test(specIntegrity)) {
        // M-11: el tarball del spec debe llevar integrity sha512 en el lock.
        violations.push({ file: "package-lock.json", reason: "missing-verared-integrity:@verared/spec" });
      }
      const sdkEntry = pkgs["node_modules/@portaless/plugin-sdk"];
      const sdkResolved = String(sdkEntry?.resolved || "");
      if (!sdkEntry) {
        violations.push({ file: "package-lock.json", reason: "missing-plugin-sdk-lock-entry:@portaless/plugin-sdk" });
      } else if (sdkResolved.includes("registry.npmjs.org") || !sdkResolved.startsWith("https://github.com/geroiloyola/portaless-plugin-sdk/releases/download/")) {
        violations.push({ file: "package-lock.json", reason: "invalid-plugin-sdk-tarball-source:@portaless/plugin-sdk" });
      }
      const templatesEntry = pkgs["node_modules/@portaless/templates"];
      const templatesResolved = String(templatesEntry?.resolved || "");
      if (!templatesEntry) {
        violations.push({ file: "package-lock.json", reason: "missing-templates-lock-entry:@portaless/templates" });
      } else if (templatesResolved.includes("registry.npmjs.org") || !templatesResolved.startsWith("https://github.com/geroiloyola/portaless-templates/releases/download/")) {
        violations.push({ file: "package-lock.json", reason: "invalid-templates-tarball-source:@portaless/templates" });
      }
    } catch {
      violations.push({ file: "package-lock.json", reason: "invalid-package-lock-json" });
    }
  }

  // Lote 2.1: la URL del tarball del pin debe coincidir exactamente con la
  // declarada en package.json (dependencies o devDependencies) y con la
  // entrada resuelta del lock.
  if (spec.tag && typeof pinTarball.filename === "string" && pinTarball.filename.endsWith(".tgz")) {
    const expectedSpecReleaseUrl2 = `https://github.com/verared/vera-trust-spec/releases/download/${spec.tag}/${pinTarball.filename}`;
    try {
      const rootPkg2 = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
      const declared = {
        ...(rootPkg2.dependencies || {}),
        ...(rootPkg2.devDependencies || {}),
      }["@verared/spec"];
      if (declared !== expectedSpecReleaseUrl2) {
        violations.push({ file: "package.json", reason: "spec-tarball-url-mismatch" });
      }
    } catch {
      violations.push({ file: "package.json", reason: "invalid-root-package-json" });
    }
    try {
      const lock2 = JSON.parse(readFileSync(resolve(root, "package-lock.json"), "utf8"));
      const resolved2 = String(lock2.packages?.["node_modules/@verared/spec"]?.resolved || "");
      if (resolved2 !== expectedSpecReleaseUrl2) {
        violations.push({ file: "package-lock.json", reason: "spec-tarball-url-mismatch" });
      }
    } catch {
      violations.push({ file: "package-lock.json", reason: "invalid-package-lock-json" });
    }

    // Si el tarball está instalado, valida la presencia de la tabla IERS
    // pineada en SPEC-PIN.json y de los vectores v2 del release v0.2.0.
    const installedSpecDir = resolve(root, "node_modules/@verared/spec");
    if (existsSync(installedSpecDir)) {
      const iersPath = resolve(installedSpecDir, "spec/vectors/temporal/v0.2/iers-c-2026.1.json");
      const vectorsPath = resolve(installedSpecDir, "spec/vectors/v2/conformance-v2.0.json");
      if (!existsSync(iersPath) || !existsSync(vectorsPath)) {
        violations.push({ file: "node_modules/@verared/spec", reason: "missing-v2-artifacts" });
      } else {
        try {
          const iers = JSON.parse(readFileSync(iersPath, "utf8"));
          // H-3: además del formato, el id y el digest IERS instalados deben
          // coincidir exactamente con lo pineado en SPEC-PIN.json
          // (spec.v2.iersTable.id / spec.v2.iersTable.jcsSha256, sin prefijo
          // "sha256:"). v2.3.8: el id ya NO está hardcodeado — se compara
          // dinámicamente contra el pin y falla cerrado si el pin no declara
          // spec.v2.iersTable.id.
          const pinnedIersId = spec.v2?.iersTable?.id;
          const pinnedJcs = spec.v2?.iersTable?.jcsSha256;
          const expectedIersDigest =
            typeof pinnedJcs === "string" && /^[a-f0-9]{64}$/.test(pinnedJcs) ? `sha256:${pinnedJcs}` : null;
          if (
            typeof pinnedIersId !== "string" ||
            pinnedIersId.length === 0 ||
            iers.id !== pinnedIersId ||
            typeof iers.digest !== "string" ||
            !/^sha256:[0-9a-f]{64}$/.test(iers.digest) ||
            (expectedIersDigest !== null && iers.digest !== expectedIersDigest)
          ) {
            violations.push({ file: "node_modules/@verared/spec", reason: "invalid-iers-table" });
          }
        } catch {
          violations.push({ file: "node_modules/@verared/spec", reason: "invalid-iers-table" });
        }
      }
    }
  }

  // M-11 (Gate b/c): NOTICE debe existir y no estar vacío en la raíz.
  const noticePath = resolve(root, "NOTICE");
  let noticeOk = false;
  try {
    noticeOk = readFileSync(noticePath, "utf8").trim().length > 0;
  } catch {
    noticeOk = false;
  }
  if (!noticeOk) {
    violations.push({ file: "NOTICE", reason: "missing-or-empty-notice" });
  }

  // M-11 (Gate b): cada paquete @verared/* de confianza INSTALADO debe declarar
  // veraredSpecCommit === SPEC-PIN.json.spec.commit (fail-closed si falta o
  // difiere). @verared/gerarion-time pertenece al eje "time" y no declara
  // veraredSpecCommit: queda excluido de este chequeo.
  for (const name of VERARED_REQUIRED_PACKAGES) {
    if (name === "@verared/gerarion-time") continue;
    const pkgDir = resolve(root, "node_modules", name);
    if (!existsSync(pkgDir)) continue; // la cobertura de declarar/lock ya falla arriba
    let installedPkg = null;
    try {
      installedPkg = JSON.parse(readFileSync(resolve(pkgDir, "package.json"), "utf8"));
    } catch {
      violations.push({ file: `node_modules/${name}/package.json`, reason: `invalid-installed-package-json:${name}` });
      continue;
    }
    if (installedPkg.veraredSpecCommit !== spec.commit) {
      violations.push({
        file: `node_modules/${name}/package.json`,
        reason: `verared-spec-commit-mismatch:${name}`,
      });
    }
  }

  return violations;
}

const GATE_F_SCAN_ROOTS = ["src", "packages", "functions", "scripts", "tests"];
const GATE_F_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".astro", ".json"]);
// Constructed dynamically so this scanner file never triggers its own local-path check.
const FORBIDDEN_LOCAL_PATH_PATTERNS = [
  { id: "local-path-antigravity", token: ["", "home", "antigravity"].join("/") },
  { id: "local-path-gero", token: ["", "home", "gero"].join("/") },
  { id: "local-path-macos-users", token: ["", "Users", ""].join("/") },
];

function walkGateFFiles(dir, root, out) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      walkGateFFiles(full, root, out);
      continue;
    }
    if (!GATE_F_EXTENSIONS.has(extname(entry.name))) continue;
    const rel = relative(root, full).replaceAll("\\", "/");
    out.push({ full, rel });
  }
}

/**
 * Gate (f) — Cero rutas locales de máquina y cero skips silenciosos sobre
 * rutas externas en tests. Falla cerrado bajo `--strict`.
 */
export function checkGateF(root) {
  const violations = [];
  const files = [];
  for (const sub of GATE_F_SCAN_ROOTS) {
    walkGateFFiles(resolve(root, sub), root, files);
  }
  files.sort((a, b) => a.rel.localeCompare(b.rel));

  const externalPathHintRe =
    /(?:["']\/(?!dist\b)|["']\.\.["']|["']\.\.\/|portaless-(?:plugin-|applins|templates|priv)|verared)/;
  const localDistBuildRe = /\bdist(?:Admin|AdminDir|Dir|Starter|Demo)?\b|["']dist["']/;

  for (const { full, rel } of files) {
    if (!statSync(full).isFile()) continue;
    const content = readFileSync(full, "utf8");
    const lines = content.split("\n");

    // 1. Forbidden local machine paths across src/, packages/, functions/, scripts/, tests/
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const pat of FORBIDDEN_LOCAL_PATH_PATTERNS) {
        if (line.includes(pat.token)) {
          violations.push({
            file: rel,
            line: i + 1,
            reason: `forbidden-local-path:${pat.id}`,
          });
        }
      }
    }

    // 2. Silent skips via existsSync over external paths in tests/**/*.test.*
    if (/^tests\/.+\.test\.[cm]?[jt]sx?$/.test(rel)) {
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const blockWindow = lines.slice(Math.max(0, i - 10), Math.min(lines.length, i + 4)).join("\n");

        // Pattern A: `if (!existsSync(...)) return;` (bare return silent skip; allows local dist/ build artifact checks)
        const negSkip = line.match(/if\s*\(\s*!\s*(?:fs\.)?existsSync\s*\(([^)]+)\)\s*\)\s*(?:\{\s*)?return\s*;/);
        if (negSkip) {
          const arg = negSkip[1];
          if (!localDistBuildRe.test(arg) && !localDistBuildRe.test(blockWindow)) {
            violations.push({
              file: rel,
              line: i + 1,
              reason: "silent-external-skip:negated-existsSync-return",
            });
          }
          continue;
        }
        // Multiline Pattern A: `if (!existsSync(...)) {` followed by `return;`
        const negOpen = line.match(/if\s*\(\s*!\s*(?:fs\.)?existsSync\s*\(([^)]+)\)\s*\)\s*\{\s*$/);
        if (negOpen) {
          const nextLine = (lines[i + 1] ?? "").trim();
          const arg = negOpen[1];
          if (/^return\s*;/.test(nextLine) && !localDistBuildRe.test(arg) && !localDistBuildRe.test(blockWindow)) {
            violations.push({
              file: rel,
              line: i + 1,
              reason: "silent-external-skip:negated-existsSync-return",
            });
          }
          continue;
        }

        // Pattern B: `if (existsSync(extPath))` silently skipping assertions when external path is absent
        const posGuard = line.match(/if\s*\(\s*(?:fs\.)?existsSync\s*\(([^)]+)\)/);
        if (posGuard) {
          const arg = posGuard[1];
          const prevContext = lines.slice(Math.max(0, i - 10), i + 1).join("\n");
          const varNames = [...arg.matchAll(/\b([a-zA-Z_$][a-zA-Z0-9_$]*)\b/g)].map((m) => m[1]);
          const refsExternal =
            externalPathHintRe.test(arg) ||
            varNames.some((v) => {
              const defRe = new RegExp(`(?:const|let|var)\\s+${v}\\s*=[^\\n;]+`);
              const defMatch = prevContext.match(defRe);
              return defMatch ? externalPathHintRe.test(defMatch[0]) : false;
            });
          if (refsExternal) {
            violations.push({
              file: rel,
              line: i + 1,
              reason: "silent-external-skip:conditional-existsSync-external",
            });
          }
        }
      }
    }
  }

  return violations;
}

export function analyzeTree(root) {
  const files = [];
  walkFiles(resolve(root, "packages"), root, files);
  walkFiles(resolve(root, "docs/protocol-apw"), root, files);
  for (const l5 of L5_ROOTS) {
    walkFiles(resolve(root, l5), root, files);
  }
  files.sort((a, b) => a.rel.localeCompare(b.rel));

  const edges = [];
  const packageAdjacency = new Map();

  for (const { full, rel } of files) {
    if (!statSync(full).isFile()) continue;
    const fromUnit = unitForPath(rel);
    if (!fromUnit) continue;

    const source = readFileSync(full, "utf8");
    const specs = extractSpecifiers(source);
    for (const { specifier, line } of specs) {
      const resolved = resolveTarget(root, rel, specifier);
      if (!resolved) continue;
      const { targetUnit, targetPath, kind } = resolved;
      if (targetUnit === fromUnit) continue;

      const fromMeta = PACKAGE_LAYERS[fromUnit] || { layer: "Unknown", org: "unknown" };
      const toMeta = PACKAGE_LAYERS[targetUnit] || { layer: "Unknown", org: "unknown" };
      const violation = classifyLayerViolation(fromUnit, targetUnit);

      edges.push({
        fromUnit,
        toUnit: targetUnit,
        fromLayer: fromMeta.layer,
        toLayer: toMeta.layer,
        fromOrg: fromMeta.org,
        toOrg: toMeta.org,
        file: rel,
        line,
        specifier,
        targetPath,
        kind,
        violation,
      });

      // Track cycles across packages (excluding L5->L5 composition roots).
      if (fromMeta.layer !== "L5" && toMeta.layer !== "L5") {
        if (!packageAdjacency.has(fromUnit)) packageAdjacency.set(fromUnit, new Set());
        packageAdjacency.get(fromUnit).add(targetUnit);
      }
    }
  }

  const deepSrcPackages = edges.filter(
    (e) => e.kind === "deep-src" && e.fromLayer !== "L5",
  );
  const deepSrcL5 = edges.filter(
    (e) => e.kind === "deep-src" && e.fromLayer === "L5",
  );
  const packageEntryImports = edges.filter((e) => e.kind === "package-entry");
  const cycles = findCycles(packageAdjacency);
  const layerViolations = edges.filter((e) => e.violation !== null);

  const violationsByType = {};
  for (const v of layerViolations) {
    violationsByType[v.violation] = (violationsByType[v.violation] || 0) + 1;
  }

  const veraredReverseImports = layerViolations.filter(
    (e) =>
      e.violation === "verared-to-geroiloyola" ||
      e.violation === "l1-to-l2" ||
      (e.violation === "contracts-to-portaless" && e.fromUnit === "docs/protocol-apw"),
  );

  const deepSrcAll = [...deepSrcPackages, ...deepSrcL5];
  const deepSrcVerared = deepSrcAll.filter((e) => e.toOrg === "verared").length;
  const deepSrcGeroiloyola = deepSrcAll.filter((e) => e.toOrg === "geroiloyola").length;
  const licenseViolationItems = checkLicenses(root);
  const veraredPinViolationItems = checkVeraredPin(root);
  const gateFViolationItems = checkGateF(root);

  const exportReady = {
    zeroVeraredReverseImports: veraredReverseImports.length === 0,
    zeroCycles: cycles.length === 0,
    zeroDeepSrcImports: deepSrcPackages.length + deepSrcL5.length === 0,
    zeroLayerViolations: layerViolations.length === 0,
    zeroLicenseViolations: licenseViolationItems.length === 0,
    zeroVeraredPinViolations: veraredPinViolationItems.length === 0,
    zeroGateFViolations: gateFViolationItems.length === 0,
    ready:
      veraredReverseImports.length === 0 &&
      cycles.length === 0 &&
      deepSrcPackages.length + deepSrcL5.length === 0 &&
      layerViolations.length === 0 &&
      licenseViolationItems.length === 0 &&
      veraredPinViolationItems.length === 0 &&
      gateFViolationItems.length === 0,
  };

  return {
    scannedFiles: files.length,
    totalCrossUnitImports: edges.length,
    deepSrcImports: {
      packages: deepSrcPackages.length,
      l5: deepSrcL5.length,
      total: deepSrcPackages.length + deepSrcL5.length,
      byTargetOrg: {
        verared: deepSrcVerared,
        geroiloyola: deepSrcGeroiloyola,
      },
    },
    packageEntryImports: packageEntryImports.length,
    cycles,
    layerViolations: {
      total: layerViolations.length,
      byType: violationsByType,
      veraredReverseCount: veraredReverseImports.length,
    },
    licenseViolations: {
      total: licenseViolationItems.length,
      items: licenseViolationItems,
    },
    veraredPinViolations: {
      total: veraredPinViolationItems.length,
      items: veraredPinViolationItems,
    },
    gateFViolations: {
      total: gateFViolationItems.length,
      items: gateFViolationItems,
    },
    exportReady,
    details: {
      layerViolations,
      deepSrcPackages,
      deepSrcL5,
      licenseViolations: licenseViolationItems,
      veraredPinViolations: veraredPinViolationItems,
      gateFViolations: gateFViolationItems,
    },
  };
}

export function formatMarkdownSummary(report) {
  const ok = (b) => (b ? "PASS" : "PENDING");
  const v = report.layerViolations.byType;
  const cycleText =
    report.cycles.length === 0
      ? "0"
      : `${report.cycles.length} (${report.cycles.map((c) => c.join(" <-> ")).join("; ")})`;
  const lines = [
    "### Architecture Boundaries Gate (E-07)",
    "",
    "| Metric | Count | Status |",
    "|---|---:|---|",
    `| Deep \`packages/*/src/\` imports (packages) | ${report.deepSrcImports.packages} | ${ok(report.deepSrcImports.packages === 0)} |`,
    `| Deep \`packages/*/src/\` imports (L5: src/functions/server/scripts) | ${report.deepSrcImports.l5} | ${ok(report.deepSrcImports.l5 === 0)} |`,
    `| Deep \`packages/*/src/\` imports -> \`verared\` | ${report.deepSrcImports.byTargetOrg.verared} | ${ok(report.deepSrcImports.byTargetOrg.verared === 0)} |`,
    `| Deep \`packages/*/src/\` imports -> \`geroiloyola\` | ${report.deepSrcImports.byTargetOrg.geroiloyola} | ${ok(report.deepSrcImports.byTargetOrg.geroiloyola === 0)} |`,
    `| Public package-entry imports (\`@portaless/*\` / \`@verared/*\`) | ${report.packageEntryImports} | info |`,
    `| Package dependency cycles | ${cycleText} | ${ok(report.exportReady.zeroCycles)} |`,
    `| Layer / org violations (total) | ${report.layerViolations.total} | ${ok(report.exportReady.zeroLayerViolations)} |`,
    `| \`verared\` -> \`geroiloyola\` / L1->L2 / spec->code | ${report.layerViolations.veraredReverseCount} | ${ok(report.exportReady.zeroVeraredReverseImports)} |`,
    `| License boundary violations | ${report.licenseViolations.total} | ${ok(report.exportReady.zeroLicenseViolations)} |`,
    `| \`@verared/*\` pin & tarball boundary violations | ${report.veraredPinViolations.total} | ${ok(report.exportReady.zeroVeraredPinViolations)} |`,
    `| Gate (f) local-path & silent-skip violations | ${report.gateFViolations.total} | ${ok(report.exportReady.zeroGateFViolations)} |`,
    `| **Export-Ready (Wave 1 -> Wave 2)** | — | **${report.exportReady.ready ? "READY" : "NOT READY"}** |`,
    "",
  ];
  const types = Object.keys(v).sort();
  if (types.length > 0) {
    lines.push("Violation breakdown: " + types.map((k) => `\`${k}\`: ${v[k]}`).join(" · "));
    lines.push("");
  }
  return lines.join("\n");
}

export function formatTextReport(report) {
  const lines = [
    `[check-architecture-boundaries] scanned ${report.scannedFiles} non-test files`,
    `  deep packages/*/src/ imports: ${report.deepSrcImports.total} (packages: ${report.deepSrcImports.packages}, L5: ${report.deepSrcImports.l5}; target verared: ${report.deepSrcImports.byTargetOrg.verared}, geroiloyola: ${report.deepSrcImports.byTargetOrg.geroiloyola})`,
    `  public package-entry imports: ${report.packageEntryImports}`,
    `  package cycles: ${report.cycles.length}${
      report.cycles.length
        ? " -> " + report.cycles.map((c) => c.join(" <-> ")).join("; ")
        : ""
    }`,
    `  layer/org violations: ${report.layerViolations.total} (verared reverse: ${report.layerViolations.veraredReverseCount})`,
  ];
  for (const [k, count] of Object.entries(report.layerViolations.byType).sort()) {
    lines.push(`    - ${k}: ${count}`);
  }
  lines.push(`  license violations: ${report.licenseViolations.total}`);
  for (const lv of report.licenseViolations.items) {
    lines.push(`    - ${lv.file}: ${lv.reason} (expected ${lv.expected}, got ${lv.actual})`);
  }
  lines.push(`  verared pin violations: ${report.veraredPinViolations.total}`);
  for (const pv of report.veraredPinViolations.items) {
    lines.push(`    - ${pv.file}: ${pv.reason}`);
  }
  lines.push(`  gate (f) hygiene violations: ${report.gateFViolations.total}`);
  for (const gv of report.gateFViolations.items) {
    lines.push(`    - ${gv.file}:${gv.line}: ${gv.reason}`);
  }
  lines.push(
    `  export-ready (Wave 1 -> Wave 2): ${report.exportReady.ready ? "READY" : "NOT READY"}`,
  );
  return lines.join("\n");
}

function main() {
  const argv = process.argv.slice(2);
  const args = new Set(argv);
  const strict = args.has("--strict");
  const json = args.has("--json");
  const rootFlagIdx = argv.indexOf("--root");
  const root =
    rootFlagIdx !== -1 && argv[rootFlagIdx + 1]
      ? resolve(argv[rootFlagIdx + 1])
      : fileURLToPath(new URL("../", import.meta.url));
  const report = analyzeTree(root);

  if (json) {
    const { details: _details, ...summary } = report;
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(formatTextReport(report));
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      formatMarkdownSummary(report) + "\n",
      "utf8",
    );
  }

  if (strict && !report.exportReady.ready) {
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
