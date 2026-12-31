// Pure fail-closed Export / Publish Sanitizer Gate for Portaless Priv -> Public projection.
// Zero external dependencies. Never mutates sourceDir; scans all projected
// artifacts in memory before writing anything to outDir.

import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

/**
 * Exact public frontmatter allowlist derived from `src/content.config.ts`.
 * `draft` and `private` are intentionally excluded from projected output
 * (both default to `false` in `src/content.config.ts` when omitted).
 */
export const PUBLIC_FRONTMATTER_ALLOWLIST = Object.freeze([
  "title",
  "description",
  "lang",
  "translationKey",
  "translations",
  "pubDate",
  "publishAt",
  "flairs",
  "flair",
  "tags",
  "repostOf",
  "provenance",
  "certification",
  "apwc",
  // M-20A: metadatos de acceso son publicos (nunca el cuerpo protegido).
  "access",
  "offerSlug",
  "teaser",
]);

const PUBLIC_FRONTMATTER_SET = new Set(PUBLIC_FRONTMATTER_ALLOWLIST);

// M-20A (paywall fail-closed): access ausente/null/"" = publico (legado);
// "public" = publico; cualquier otro valor ("members", "paid" o basura) =
// PROTEGIDO. Duplicado intencional de src/lib/post-access.ts: este modulo es
// zero-dep y no puede importar TS.
function isProtectedAccessValue(raw) {
  if (raw === null || raw === undefined || raw === "") return false;
  return raw !== "public";
}

export const ALLOWLISTED_CONFIG_FILES = Object.freeze([
  "src/config/header.json",
  "src/config/site-skin.json",
  "src/config/redirects.json",
  "src/config/applin-slots.json",
]);

export const ALLOWLISTED_STATIC_FILES = Object.freeze([
  "src/styles/custom.css",
  "CNAME",
]);

const STRICT_ISO_TZ_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

const SECRET_RULES = Object.freeze([
  {
    name: "private_key_pem",
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP |)PRIVATE KEY-----/,
  },
  { name: "stripe_live_pk", pattern: /\bpk_live_[A-Za-z0-9_]+\b/ },
  { name: "stripe_live_sk", pattern: /\bsk_live_[A-Za-z0-9_]+\b/ },
  { name: "github_classic_pat", pattern: /\bghp_[A-Za-z0-9_]+\b/ },
  { name: "github_oauth_token", pattern: /\bgho_[A-Za-z0-9_]+\b/ },
  { name: "github_fine_pat", pattern: /\bgithub_pat_[A-Za-z0-9_]+\b/ },
  { name: "aws_access_key_id", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "ml_dsa65_secret_key", pattern: /\bmlDsa65SecretKey\b/ },
  { name: "ed25519_private_key", pattern: /\bed25519PrivateKey\b/ },
  { name: "portaless_release_signing_key", pattern: /\bPORTALESS_RELEASE_SIGNING_KEY\b/ },
  { name: "portaless_pqc_ml_dsa_seed", pattern: /\bPORTALESS_PQC_ML_DSA_SEED\b/ },
  { name: "portaless_webhook_secret_key", pattern: /\bPORTALESS_WEBHOOK_SECRET_KEY\b/ },
]);

const FORBIDDEN_FILENAME_RULES = Object.freeze([
  { name: "env_file", test: (name) => name === ".env" || name.startsWith(".env.") },
  { name: "sqlite_file", test: (name) => /\.sqlite(?:3|-wal|-shm)?$/i.test(name) },
  { name: "db_file", test: (name) => /\.db(?:3|-wal|-shm)?$/i.test(name) },
  { name: "backup_json", test: (name) => /backup.*\.json$/i.test(name) },
  { name: "pem_key_file", test: (name) => /\.(?:pem|key)$/i.test(name) },
]);

function assertSafeRelativePath(relPath) {
  if (typeof relPath !== "string" || relPath.length === 0) {
    throw new Error("Invalid empty relative path");
  }
  if (relPath.includes("\0") || relPath.includes("\\") || isAbsolute(relPath)) {
    throw new Error(`Unsafe path rejected: ${relPath}`);
  }
  const segments = relPath.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") {
      throw new Error(`Path traversal segment rejected: ${relPath}`);
    }
  }
}

function lstatSafe(fullPath, displayPath) {
  let stat;
  try {
    stat = lstatSync(fullPath);
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`Symlink rejected (fail-closed): ${displayPath}`);
  }
  return stat;
}

function walkDirectorySafe(rootDir, relBase, onFile) {
  const startDir = relBase ? join(rootDir, relBase) : rootDir;
  const startStat = lstatSafe(startDir, relBase || ".");
  if (!startStat) return;
  if (!startStat.isDirectory()) {
    throw new Error(`Expected directory at ${relBase || "."}`);
  }

  const visit = (currentDir, currentRel) => {
    const entries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    );
    for (const entry of entries) {
      const nextRel = currentRel ? `${currentRel}/${entry.name}` : entry.name;
      assertSafeRelativePath(nextRel);
      const fullPath = join(currentDir, entry.name);
      const stat = lstatSafe(fullPath, nextRel);
      if (!stat) continue;
      if (stat.isDirectory()) {
        visit(fullPath, nextRel);
      } else if (stat.isFile()) {
        onFile(nextRel, fullPath);
      } else {
        throw new Error(`Unsupported file type at ${nextRel}`);
      }
    }
  };

  visit(startDir, relBase);
}

// ---------------------------------------------------------------------------
// Deterministic zero-dep YAML frontmatter parser & serializer (fail-closed)
// ---------------------------------------------------------------------------

function stripInlineComment(raw) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === "'" && !inDouble) {
      if (inSingle && raw[i + 1] === "'") {
        i += 1;
        continue;
      }
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      if (ch === '"' && raw[i - 1] === "\\") continue;
      inDouble = !inDouble;
    } else if (ch === "#" && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(raw[i - 1])) {
        return raw.slice(0, i).trimEnd();
      }
    }
  }
  return raw.trimEnd();
}

function splitTopLevelComma(inner) {
  const parts = [];
  let start = 0;
  let inSingle = false;
  let inDouble = false;
  let depthBrace = 0;
  let depthBracket = 0;

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "'" && !inDouble) {
      if (inSingle && inner[i + 1] === "'") {
        i += 1;
        continue;
      }
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      if (inner[i - 1] !== "\\") inDouble = !inDouble;
    } else if (!inSingle && !inDouble) {
      if (ch === "{") depthBrace += 1;
      else if (ch === "}") depthBrace -= 1;
      else if (ch === "[") depthBracket += 1;
      else if (ch === "]") depthBracket -= 1;
      else if (ch === "," && depthBrace === 0 && depthBracket === 0) {
        parts.push(inner.slice(start, i).trim());
        start = i + 1;
      }
    }
    if (depthBrace < 0 || depthBracket < 0) {
      throw new Error("Unbalanced brackets/braces in inline YAML");
    }
  }
  if (inSingle || inDouble || depthBrace !== 0 || depthBracket !== 0) {
    throw new Error("Unclosed quote or bracket in inline YAML");
  }
  const tail = inner.slice(start).trim();
  if (tail.length > 0) parts.push(tail);
  return parts;
}

function parseYamlScalar(raw) {
  const val = raw.trim();
  if (val === "" || val === "null" || val === "~") return null;
  if (val === "true") return true;
  if (val === "false") return false;

  if (val.startsWith("&") || val.startsWith("*") || val.startsWith("!")) {
    throw new Error(`Unsupported YAML anchor/alias/tag: ${val}`);
  }

  if (val.startsWith('"')) {
    if (!val.endsWith('"') || val.length < 2) {
      throw new Error("Unclosed double-quoted YAML string");
    }
    return JSON.parse(val);
  }

  if (val.startsWith("'")) {
    if (!val.endsWith("'") || val.length < 2) {
      throw new Error("Unclosed single-quoted YAML string");
    }
    return val.slice(1, -1).replace(/''/g, "'");
  }

  if (val.startsWith("[")) {
    if (!val.endsWith("]")) throw new Error("Unclosed inline YAML array");
    const inner = val.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevelComma(inner).map((item) => parseYamlScalar(item));
  }

  if (val.startsWith("{")) {
    if (!val.endsWith("}")) throw new Error("Unclosed inline YAML object");
    const inner = val.slice(1, -1).trim();
    if (!inner) return {};
    const obj = {};
    for (const pair of splitTopLevelComma(inner)) {
      const colonIdx = pair.indexOf(":");
      if (colonIdx <= 0) throw new Error(`Invalid inline YAML key/value: ${pair}`);
      const k = parseYamlKey(pair.slice(0, colonIdx).trim());
      const v = parseYamlScalar(pair.slice(colonIdx + 1));
      if (Object.hasOwn(obj, k)) throw new Error(`Duplicate YAML key: ${k}`);
      obj[k] = v;
    }
    return obj;
  }

  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(val)) {
    return Number(val);
  }

  return val;
}

function parseYamlKey(rawKey) {
  const k = rawKey.trim();
  if (!k) throw new Error("Empty YAML key");
  if ((k.startsWith('"') && k.endsWith('"')) || (k.startsWith("'") && k.endsWith("'"))) {
    const parsed = parseYamlScalar(k);
    if (typeof parsed !== "string" || !parsed) throw new Error("Invalid quoted YAML key");
    return parsed;
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(k)) {
    throw new Error(`Invalid YAML key "${k}"`);
  }
  return k;
}

function splitKeyValueLine(content) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (ch === "'" && !inDouble) {
      if (inSingle && content[i + 1] === "'") {
        i += 1;
        continue;
      }
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      if (content[i - 1] !== "\\") inDouble = !inDouble;
    } else if (ch === ":" && !inSingle && !inDouble) {
      const next = content[i + 1];
      if (next === undefined || next === " " || next === "\t") {
        return [content.slice(0, i), content.slice(i + 1).trim()];
      }
    }
  }
  throw new Error(`Invalid YAML mapping line: ${content}`);
}

export function parseYamlFrontmatter(yamlText) {
  const rawLines = yamlText.replace(/\r\n/g, "\n").split("\n");
  const lines = [];
  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const line = rawLines[idx];
    if (/^\t/.test(line)) {
      throw new Error(`Tabs are not allowed in YAML indentation (line ${idx + 1})`);
    }
    const stripped = stripInlineComment(line);
    if (stripped.trim() === "") continue;
    const indent = stripped.match(/^ */)[0].length;
    lines.push({ indent, content: stripped.slice(indent), lineNo: idx + 1 });
  }

  let pos = 0;

  function parseBlock(expectedIndent) {
    if (pos >= lines.length) return {};
    if (lines[pos].content.startsWith("- ") || lines[pos].content === "-") {
      return parseArray(expectedIndent);
    }
    return parseObject(expectedIndent);
  }

  function parseArray(baseIndent) {
    const arr = [];
    while (pos < lines.length) {
      const cur = lines[pos];
      if (cur.indent < baseIndent) break;
      if (cur.indent > baseIndent) {
        throw new Error(`Unexpected indentation in YAML array (line ${cur.lineNo})`);
      }
      if (!(cur.content.startsWith("- ") || cur.content === "-")) break;

      const rest = cur.content === "-" ? "" : cur.content.slice(2).trim();
      pos += 1;

      if (rest === "") {
        if (pos < lines.length && lines[pos].indent > baseIndent) {
          arr.push(parseBlock(lines[pos].indent));
        } else {
          arr.push(null);
        }
        continue;
      }

      // Inline object item inside array, e.g. `- provider: anthropic`
      if (/^[A-Za-z0-9_."'/-]+\s*:(\s|$)/.test(rest)) {
        const [rawK, rawV] = splitKeyValueLine(rest);
        const key = parseYamlKey(rawK);
        const obj = {};
        if (rawV === "") {
          if (pos < lines.length && lines[pos].indent > baseIndent) {
            obj[key] = parseBlock(lines[pos].indent);
          } else {
            obj[key] = null;
          }
        } else {
          obj[key] = parseYamlScalar(rawV);
        }
        if (pos < lines.length && lines[pos].indent > baseIndent) {
          const extra = parseObject(lines[pos].indent);
          for (const [ek, ev] of Object.entries(extra)) {
            if (Object.hasOwn(obj, ek)) throw new Error(`Duplicate YAML key: ${ek}`);
            obj[ek] = ev;
          }
        }
        arr.push(obj);
      } else {
        arr.push(parseYamlScalar(rest));
      }
    }
    return arr;
  }

  function parseObject(baseIndent) {
    const obj = {};
    while (pos < lines.length) {
      const cur = lines[pos];
      if (cur.indent < baseIndent) break;
      if (cur.indent > baseIndent) {
        throw new Error(`Unexpected indentation in YAML mapping (line ${cur.lineNo})`);
      }
      if (cur.content.startsWith("- ") || cur.content === "-") {
        throw new Error(`Unexpected array item in YAML mapping (line ${cur.lineNo})`);
      }
      const [rawK, rawV] = splitKeyValueLine(cur.content);
      const key = parseYamlKey(rawK);
      if (Object.hasOwn(obj, key)) {
        throw new Error(`Duplicate YAML key "${key}" (line ${cur.lineNo})`);
      }
      pos += 1;
      if (rawV === "") {
        if (pos < lines.length && lines[pos].indent > baseIndent) {
          obj[key] = parseBlock(lines[pos].indent);
        } else {
          obj[key] = null;
        }
      } else {
        if (rawV === "|" || rawV === ">") {
          throw new Error(`Multiline block scalars are not supported in frontmatter (line ${cur.lineNo})`);
        }
        obj[key] = parseYamlScalar(rawV);
      }
    }
    return obj;
  }

  if (lines.length === 0) return {};
  const result = parseObject(lines[0].indent);
  if (pos !== lines.length) {
    throw new Error(`Unexpected trailing YAML at line ${lines[pos].lineNo}`);
  }
  return result;
}

function serializeYamlValue(value, indent) {
  const pad = " ".repeat(indent);
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const lines = [];
    for (const item of value) {
      if (item !== null && typeof item === "object" && !Array.isArray(item)) {
        const entries = Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        if (entries.length === 0) {
          lines.push(`${pad}- {}`);
        } else {
          const [firstK, firstV] = entries[0];
          const firstStr =
            firstV !== null && typeof firstV === "object"
              ? `\n${serializeYamlValue(firstV, indent + 4)}`
              : ` ${serializeYamlValue(firstV, indent + 4)}`;
          lines.push(`${pad}- ${firstK}:${firstStr}`);
          for (let i = 1; i < entries.length; i += 1) {
            const [k, v] = entries[i];
            if (v !== null && typeof v === "object") {
              lines.push(`${pad}  ${k}:\n${serializeYamlValue(v, indent + 4)}`);
            } else {
              lines.push(`${pad}  ${k}: ${serializeYamlValue(v, indent + 4)}`);
            }
          }
        }
      } else if (Array.isArray(item)) {
        lines.push(`${pad}-\n${serializeYamlValue(item, indent + 2)}`);
      } else {
        lines.push(`${pad}- ${serializeYamlValue(item, indent + 2)}`);
      }
    }
    return lines.join("\n");
  }
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (entries.length === 0) return "{}";
  const lines = [];
  for (const [k, v] of entries) {
    if (v !== null && typeof v === "object" && (!Array.isArray(v) || v.length > 0)) {
      if (!Array.isArray(v) && Object.keys(v).length === 0) {
        lines.push(`${pad}${k}: {}`);
      } else {
        lines.push(`${pad}${k}:\n${serializeYamlValue(v, indent + 2)}`);
      }
    } else {
      lines.push(`${pad}${k}: ${serializeYamlValue(v, indent + 2)}`);
    }
  }
  return lines.join("\n");
}

// Top-level frontmatter fields whose values are dates. Astro's content schema
// declares `pubDate: z.date()` (strict) and `publishAt: z.coerce.date()`, so the
// projected YAML must emit these as UNQUOTED YAML timestamps: a quoted value
// parses back as a string and fails `z.date()` ("Expected type date, received
// string"). Nested fields (e.g. provenance.generatedAt) are intentionally NOT
// included: their schema expects strings.
const YAML_DATE_FIELD_SET = new Set(["pubDate", "updatedDate", "publishAt"]);

// Returns the unquoted YAML representation of a date-like value, or null when
// the value is not a strict date (the caller then falls back to the normal
// quoted-string serialization, preserving YAML-injection protection).
// Accepts Date objects (deterministic UTC output) and strict ISO strings
// (YYYY-MM-DD or YYYY-MM-DDTHH:mm:ss(.sss)?Z/offset), with calendar validation.
function serializeYamlDateField(value) {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return null;
    const iso = value.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ (UTC)
    return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
  }
  if (typeof value !== "string") return null;
  const str = value.trim();
  if (!DATE_ONLY_RE.test(str) && !STRICT_ISO_TZ_RE.test(str)) return null;
  if (!Number.isFinite(Date.parse(str))) return null;
  // Calendar validity for the YYYY-MM-DD prefix (reject e.g. 2026-02-30).
  const [y, m, d] = str.slice(0, 10).split("-").map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    return null;
  }
  return str;
}

export function serializeFrontmatter(frontmatter) {
  const keys = Object.keys(frontmatter).sort();
  if (keys.length === 0) return "---\n---\n";
  const lines = [];
  for (const k of keys) {
    const v = frontmatter[k];
    if (YAML_DATE_FIELD_SET.has(k)) {
      const dateYaml = serializeYamlDateField(v);
      if (dateYaml !== null) {
        lines.push(`${k}: ${dateYaml}`);
        continue;
      }
    }
    if (v !== null && typeof v === "object" && (!Array.isArray(v) || v.length > 0)) {
      if (!Array.isArray(v) && Object.keys(v).length === 0) {
        lines.push(`${k}: {}`);
      } else {
        lines.push(`${k}:\n${serializeYamlValue(v, 2)}`);
      }
    } else {
      lines.push(`${k}: ${serializeYamlValue(v, 2)}`);
    }
  }
  return `---\n${lines.join("\n")}\n---\n`;
}

export function splitFrontmatterDocument(rawContent, filePath) {
  const normalized = rawContent.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    throw new Error(`Missing opening frontmatter delimiter "---" in ${filePath}`);
  }
  const rest = normalized.slice(4);
  const closeIdx = rest.indexOf("\n---\n");
  const eofCloseIdx = rest.endsWith("\n---") ? rest.length - 4 : -1;

  let yamlBlock;
  let body;
  if (closeIdx !== -1) {
    yamlBlock = rest.slice(0, closeIdx);
    body = rest.slice(closeIdx + 5);
  } else if (eofCloseIdx !== -1) {
    yamlBlock = rest.slice(0, eofCloseIdx);
    body = "";
  } else if (rest.startsWith("---\n")) {
    yamlBlock = "";
    body = rest.slice(4);
  } else if (rest === "---") {
    yamlBlock = "";
    body = "";
  } else {
    throw new Error(`Missing closing frontmatter delimiter "---" in ${filePath}`);
  }

  let parsed;
  try {
    parsed = parseYamlFrontmatter(yamlBlock);
  } catch (err) {
    throw new Error(`Malformed frontmatter YAML in ${filePath}: ${err.message}`);
  }

  return { frontmatter: parsed, body };
}

// ---------------------------------------------------------------------------
// Editorial & date validation
// ---------------------------------------------------------------------------

function parseStrictPublishDate(raw, fieldName, filePath) {
  if (typeof raw !== "string" && typeof raw !== "number") {
    throw new Error(`Invalid ${fieldName} in ${filePath}`);
  }
  const str = String(raw).trim();
  if (!str) {
    throw new Error(`Empty ${fieldName} in ${filePath}`);
  }
  if (!DATE_ONLY_RE.test(str) && !STRICT_ISO_TZ_RE.test(str)) {
    throw new Error(`Malformed ${fieldName} "${str}" in ${filePath} (expected YYYY-MM-DD or ISO-8601 with timezone)`);
  }
  const ts = Date.parse(str);
  if (!Number.isFinite(ts)) {
    throw new Error(`Unparseable ${fieldName} "${str}" in ${filePath}`);
  }
  // Verify calendar validity for YYYY-MM-DD prefix (reject e.g. 2026-02-30)
  const [y, m, d] = str.slice(0, 10).split("-").map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    throw new Error(`Invalid calendar date in ${fieldName} "${str}" in ${filePath}`);
  }
  return ts;
}

function isTruthyFlag(value, fieldName, filePath) {
  if (value === undefined || value === false) return false;
  if (value === true) return true;
  if (typeof value === "string") {
    const norm = value.trim().toLowerCase();
    if (norm === "true") return true;
    if (norm === "false") return false;
  }
  throw new Error(`Invalid boolean value for "${fieldName}" in ${filePath}`);
}

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const REPOST_OF_KEYS = new Set([
  "kind",
  "url",
  "title",
  "author",
  "origin",
  "excerpt",
  "did",
]);

const PROVENANCE_KEYS = new Set([
  "type",
  "publisher",
  "dids",
  "agentName",
  "agentRuntime",
  "tool",
  "via",
  "agents",
  "svri",
  "generatedAt",
  "display",
  "reviewedBy",
  "source",
  "head",
]);

const PROVENANCE_AGENT_KEYS = new Set(["provider", "model", "role", "tool"]);

const CERTIFICATION_KEYS = new Set([
  "certified",
  "scoreOutOf10",
  "distinctIssuers",
]);

const APWC_KEYS = new Set([
  "code",
  "subjectDid",
  "version",
  "parentApwc",
  "previousHash",
  "contentHash",
]);

const COMPOSITE_FIELD_ALLOWLISTS = new Map([
  ["repostOf", REPOST_OF_KEYS],
  ["provenance", PROVENANCE_KEYS],
  ["certification", CERTIFICATION_KEYS],
  ["apwc", APWC_KEYS],
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPrimitiveOrPrimitiveArray(value) {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.every(
      (item) =>
        item === null ||
        typeof item === "string" ||
        typeof item === "number" ||
        typeof item === "boolean"
    );
  }
  return false;
}

function sanitizeCompositeObject(rawObj, allowedSubKeys, prefix, stripped) {
  const out = {};
  for (const [subKey, subVal] of Object.entries(rawObj)) {
    if (DANGEROUS_KEYS.has(subKey) || !allowedSubKeys.has(subKey)) {
      stripped.push(`${prefix}.${subKey}`);
      continue;
    }
    if (prefix === "provenance" && subKey === "agents") {
      if (!Array.isArray(subVal)) {
        stripped.push("provenance.agents");
        continue;
      }
      const cleanAgents = [];
      for (const agent of subVal) {
        if (!isPlainObject(agent)) {
          stripped.push("provenance.agents");
          continue;
        }
        const cleanAgent = {};
        for (const [ak, av] of Object.entries(agent)) {
          if (DANGEROUS_KEYS.has(ak) || !PROVENANCE_AGENT_KEYS.has(ak) || !isPrimitiveOrPrimitiveArray(av)) {
            stripped.push(`provenance.agents.${ak}`);
            continue;
          }
          cleanAgent[ak] = av;
        }
        if (Object.keys(cleanAgent).length > 0) {
          cleanAgents.push(cleanAgent);
        }
      }
      if (cleanAgents.length > 0) {
        out.agents = cleanAgents;
      }
      continue;
    }
    if (!isPrimitiveOrPrimitiveArray(subVal)) {
      stripped.push(`${prefix}.${subKey}`);
      continue;
    }
    out[subKey] = Array.isArray(subVal) ? [...subVal] : subVal;
  }
  return out;
}

function sanitizeTranslationsMap(rawVal, stripped) {
  if (!isPlainObject(rawVal)) {
    stripped.push("translations");
    return null;
  }
  const out = {};
  for (const [lang, slug] of Object.entries(rawVal)) {
    if (
      DANGEROUS_KEYS.has(lang) ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(lang) ||
      typeof slug !== "string" ||
      slug.trim().length === 0 ||
      slug.length > 200
    ) {
      stripped.push(`translations.${lang}`);
      continue;
    }
    out[lang] = slug;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function sanitizeFrontmatter(rawFm) {
  const sanitized = {};
  const stripped = [];
  for (const [key, value] of Object.entries(rawFm)) {
    if (DANGEROUS_KEYS.has(key) || !PUBLIC_FRONTMATTER_SET.has(key)) {
      stripped.push(key);
      continue;
    }

    if (key === "translations") {
      const cleanTranslations = sanitizeTranslationsMap(value, stripped);
      if (cleanTranslations) {
        sanitized.translations = cleanTranslations;
      }
      continue;
    }

    const compositeAllowlist = COMPOSITE_FIELD_ALLOWLISTS.get(key);
    if (compositeAllowlist) {
      if (!isPlainObject(value)) {
        stripped.push(key);
        continue;
      }
      const cleanComposite = sanitizeCompositeObject(value, compositeAllowlist, key, stripped);
      if (Object.keys(cleanComposite).length > 0) {
        sanitized[key] = cleanComposite;
      }
      continue;
    }

    if (!isPrimitiveOrPrimitiveArray(value)) {
      stripped.push(key);
      continue;
    }
    sanitized[key] = Array.isArray(value) ? [...value] : value;
  }
  stripped.sort();
  return { sanitized, stripped };
}

// ---------------------------------------------------------------------------
// Visual page JSON sanitization (site-profiles/<profile>/{home.json,pages/*.json})
// ---------------------------------------------------------------------------

export const PUBLIC_PAGE_JSON_ALLOWLIST = Object.freeze([
  "version",
  "slug",
  "title",
  "description",
  "theme",
  "lang",
  "publishAt",
  "root",
  "meta",
  "seo",
  "layout",
  "flairs",
  "tags",
  "provenance",
  "certification",
  "apwc",
]);

const PUBLIC_PAGE_JSON_SET = new Set(PUBLIC_PAGE_JSON_ALLOWLIST);

const PRIVATE_NESTED_KEY_SET = new Set([
  "draft",
  "private",
  "internalNotes",
  "author_id",
  "authorId",
  "updatedBy",
  "reviewerEmail",
  "userId",
]);

const PRIVATE_NESTED_KEY_RE = /(?:secret|token|password|privateKey)/i;

function sanitizePageJsonNested(value, prefix, stripped) {
  if (Array.isArray(value)) {
    return value.map((item, idx) => sanitizePageJsonNested(item, `${prefix}[${idx}]`, stripped));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (DANGEROUS_KEYS.has(k) || PRIVATE_NESTED_KEY_SET.has(k) || PRIVATE_NESTED_KEY_RE.test(k)) {
      stripped.push(`${prefix}.${k}`);
      continue;
    }
    out[k] = sanitizePageJsonNested(v, `${prefix}.${k}`, stripped);
  }
  return out;
}

function sanitizeVisualPageJson(rawPage) {
  const sanitized = {};
  const stripped = [];
  for (const [key, value] of Object.entries(rawPage)) {
    if (DANGEROUS_KEYS.has(key) || !PUBLIC_PAGE_JSON_SET.has(key)) {
      stripped.push(key);
      continue;
    }
    const compositeAllowlist = COMPOSITE_FIELD_ALLOWLISTS.get(key);
    if (compositeAllowlist) {
      if (!isPlainObject(value)) {
        stripped.push(key);
        continue;
      }
      const cleanComposite = sanitizeCompositeObject(value, compositeAllowlist, key, stripped);
      if (Object.keys(cleanComposite).length > 0) {
        sanitized[key] = cleanComposite;
      }
      continue;
    }
    sanitized[key] = sanitizePageJsonNested(value, key, stripped);
  }
  stripped.sort();
  return { sanitized, stripped };
}

// ---------------------------------------------------------------------------
// Media reference extraction & inert binary magic-bytes validation
// ---------------------------------------------------------------------------

const INERT_MEDIA_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".pdf",
]);

const AVIF_BRANDS = new Set(["avif", "avis", "mif1", "msf1"]);

function getLowerExtension(relPath) {
  const name = basename(relPath);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "";
  return name.slice(dot).toLowerCase();
}

function matchesInertMagicBytes(ext, buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  switch (ext) {
    case ".png":
      return (
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      );
    case ".jpg":
    case ".jpeg":
      return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case ".gif":
      return (
        buf.length >= 6 &&
        (buf.subarray(0, 6).equals(Buffer.from("GIF87a")) ||
          buf.subarray(0, 6).equals(Buffer.from("GIF89a")))
      );
    case ".webp":
      return (
        buf.length >= 12 &&
        buf.subarray(0, 4).equals(Buffer.from("RIFF")) &&
        buf.subarray(8, 12).equals(Buffer.from("WEBP"))
      );
    case ".avif":
      return (
        buf.length >= 12 &&
        buf.subarray(4, 8).equals(Buffer.from("ftyp")) &&
        AVIF_BRANDS.has(buf.subarray(8, 12).toString("ascii"))
      );
    case ".pdf":
      return buf.length >= 5 && buf.subarray(0, 5).equals(Buffer.from("%PDF-"));
    default:
      return false;
  }
}

/**
 * Validates that a projected media file under `public/{images,uploads}` has an
 * allowlisted inert extension AND matching real magic bytes. Rejects `.svg`,
 * `.html`, `.js`, `.mjs`, `.xml`, and any spoofed/polyglot header fail-closed.
 */
export function assertInertMediaBinary(relPath, buf) {
  const ext = getLowerExtension(relPath);
  if (!INERT_MEDIA_EXTENSIONS.has(ext)) {
    throw new Error(
      `Non-inert media extension rejected (fail-closed): "${relPath}" (allowed: png, jpg, jpeg, gif, webp, avif, pdf)`
    );
  }
  if (!matchesInertMagicBytes(ext, buf)) {
    throw new Error(
      `Media magic bytes mismatch rejected (fail-closed): "${relPath}" does not match valid ${ext.slice(1).toUpperCase()} header`
    );
  }
}

function collectMediaRefsFromValue(val, outSet) {
  if (typeof val === "string") {
    const matches = val.match(/(?:\/|\.\.\/)*\/?(?:images|uploads)\/[^\s"'`<>)]+/g);
    if (matches) {
      for (const m of matches) {
        if (m.startsWith("/images/") || m.startsWith("/uploads/") || m.includes("../")) {
          outSet.add(m);
        }
      }
    }
    return;
  }
  if (Array.isArray(val)) {
    for (const item of val) collectMediaRefsFromValue(item, outSet);
    return;
  }
  if (val && typeof val === "object") {
    for (const v of Object.values(val)) collectMediaRefsFromValue(v, outSet);
  }
}

function extractMediaRefsFromMarkdown(body, outSet) {
  // Markdown links & images: ![alt](/images/foo.png) or [text](/uploads/doc.pdf)
  const mdRe = /\[[^\]]*\]\(\s*([^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g;
  for (const match of body.matchAll(mdRe)) {
    const target = match[1];
    if (target.startsWith("/images/") || target.startsWith("/uploads/") || target.includes("..")) {
      if (target.includes("/images/") || target.includes("/uploads/")) {
        outSet.add(target);
      }
    }
  }
  // HTML src="/images/..." or src='/uploads/...'
  const htmlRe = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  for (const match of body.matchAll(htmlRe)) {
    const target = match[1] ?? match[2] ?? "";
    if (target.startsWith("/images/") || target.startsWith("/uploads/") || target.includes("..")) {
      if (target.includes("/images/") || target.includes("/uploads/")) {
        outSet.add(target);
      }
    }
  }
}

function normalizeMediaRefToPublicPath(rawRef, sourceContext) {
  const clean = rawRef.split(/[?#]/)[0].trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean) || clean.startsWith("//")) {
    return null; // external URL
  }
  if (clean.includes("\0") || clean.includes("\\") || clean.includes("..")) {
    throw new Error(`Unsafe media reference "${rawRef}" in ${sourceContext}`);
  }
  if (!clean.startsWith("/images/") && !clean.startsWith("/uploads/")) {
    return null;
  }
  const rel = `public${clean}`;
  assertSafeRelativePath(rel);
  return rel;
}

// ---------------------------------------------------------------------------
// Post-projection / pre-write secret & leak scanner
// ---------------------------------------------------------------------------

function isTextLikePath(relPath) {
  return /\.(?:md|mdx|json|css|txt|html|xml|svg|js|mjs|ts)$/i.test(relPath) || basename(relPath) === "CNAME";
}

function isProjectedMarkdownContentPath(relPath) {
  return (
    (relPath.startsWith("src/content/") || /^site-profiles\/[^/]+\/posts\//.test(relPath)) &&
    /\.(?:md|mdx)$/i.test(relPath)
  );
}

function isProjectedSiteProfileJsonPath(relPath) {
  return /^site-profiles\/[^/]+\/(?:home\.json|pages\/[^/]+\.json)$/.test(relPath);
}

export function scanProjectedFiles(fileMap) {
  for (const [relPath, buf] of fileMap.entries()) {
    const name = basename(relPath);
    for (const rule of FORBIDDEN_FILENAME_RULES) {
      if (rule.test(name)) {
        throw new Error(`Leak scanner blocked forbidden filename "${relPath}" (rule: ${rule.name})`);
      }
    }

    if (relPath.startsWith("public/images/") || relPath.startsWith("public/uploads/")) {
      assertInertMediaBinary(relPath, buf);
    }

    if (!isTextLikePath(relPath)) continue;
    const text = buf.toString("utf8");

    for (const rule of SECRET_RULES) {
      if (rule.pattern.test(text)) {
        throw new Error(`Leak scanner blocked secret pattern in "${relPath}" (rule: ${rule.name})`);
      }
    }

    if (isProjectedMarkdownContentPath(relPath)) {
      const { frontmatter, body } = splitFrontmatterDocument(text, relPath);
      if (frontmatter.draft === true || frontmatter.draft === "true") {
        throw new Error(`Leak scanner blocked residual draft: true in "${relPath}"`);
      }
      if (frontmatter.private === true || frontmatter.private === "true") {
        throw new Error(`Leak scanner blocked residual private: true in "${relPath}"`);
      }
      // M-20A: un post proyectado con access protegido SOLO puede llevar el
      // teaser como cuerpo (stub). Cualquier otra cosa es una fuga de cuerpo
      // pago -> fail-closed antes de escribir nada.
      if (isProtectedAccessValue(frontmatter.access)) {
        const expectedTeaser = String(frontmatter.teaser ?? "").trim();
        if (body.trim() !== expectedTeaser) {
          throw new Error(`Leak scanner blocked protected body leak in "${relPath}" (access: ${frontmatter.access})`);
        }
      }
    }

    if (isProjectedSiteProfileJsonPath(relPath)) {
      const parsed = JSON.parse(text);
      if (parsed.draft === true || parsed.draft === "true") {
        throw new Error(`Leak scanner blocked residual draft: true in "${relPath}"`);
      }
      if (parsed.private === true || parsed.private === "true") {
        throw new Error(`Leak scanner blocked residual private: true in "${relPath}"`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Main programmatic API
// ---------------------------------------------------------------------------

function resolveRealPathOrAncestor(targetPath) {
  const abs = resolve(targetPath);
  const trailing = [];
  let cursor = abs;

  while (true) {
    let stat = null;
    try {
      stat = lstatSync(cursor);
    } catch (err) {
      if (!err || err.code !== "ENOENT") throw err;
    }
    if (stat) {
      const realAncestor = realpathSync(cursor);
      return trailing.length > 0 ? join(realAncestor, ...trailing) : realAncestor;
    }
    const parent = dirname(cursor);
    if (parent === cursor) {
      return abs;
    }
    trailing.unshift(basename(cursor));
    cursor = parent;
  }
}

export async function exportPublicProjection(options = {}) {
  const sourceDir = resolve(options.sourceDir ?? process.cwd());
  const dryRun = Boolean(options.dryRun);
  const clean = Boolean(options.clean);
  const nowIso = options.now ?? new Date().toISOString();

  if (typeof nowIso !== "string" || !STRICT_ISO_TZ_RE.test(nowIso) || !Number.isFinite(Date.parse(nowIso))) {
    throw new Error(`Invalid --now timestamp "${nowIso}" (expected strict ISO-8601 with timezone)`);
  }
  const nowMs = Date.parse(nowIso);

  const sourceStat = lstatSafe(sourceDir, sourceDir);
  if (!sourceStat || !sourceStat.isDirectory()) {
    throw new Error(`Source directory does not exist or is not a directory: ${sourceDir}`);
  }
  const realSource = realpathSync(sourceDir);

  let outDir = null;
  if (options.outDir !== undefined && options.outDir !== null && String(options.outDir).length > 0) {
    const rawOut = String(options.outDir);
    if (rawOut.includes("\0")) throw new Error("Invalid outDir containing null byte");
    outDir = resolve(rawOut);
  } else if (!dryRun) {
    throw new Error("--out <dir> is required unless --dry-run is set");
  }

  if (outDir) {
    const existingOutStat = lstatSafe(outDir, outDir);
    if (existingOutStat && !existingOutStat.isDirectory()) {
      throw new Error(`outDir exists and is not a directory: ${outDir}`);
    }

    const realOut = resolveRealPathOrAncestor(outDir);
    if (parse(realOut).root === realOut) {
      throw new Error("Refusing to project into filesystem root directory");
    }
    if (realOut === realSource) {
      throw new Error("Refusing to project into sourceDir itself");
    }
    if (realSource.startsWith(`${realOut}${sep}`)) {
      throw new Error("Refusing to project into an ancestor of sourceDir");
    }
    if (realOut.startsWith(`${realSource}${sep}`)) {
      throw new Error("Refusing to project inside sourceDir (would mutate private repository)");
    }
  }

  const projected = new Map(); // relPath -> Buffer
  const rawMediaRefs = new Map(); // relPath -> Set<sourceContext>
  const addMediaRef = (ref, ctx) => {
    const norm = normalizeMediaRefToPublicPath(ref, ctx);
    if (!norm) return;
    if (!rawMediaRefs.has(norm)) rawMediaRefs.set(norm, new Set());
    rawMediaRefs.get(norm).add(ctx);
  };

  let excludedDrafts = 0;
  let excludedPrivate = 0;
  let excludedScheduled = 0;
  let stubbedProtected = 0;
  let strippedFrontmatterKeys = 0;

  const projectMarkdownFile = (relPath, fullPath) => {
    const raw = readFileSync(fullPath, "utf8");
    const { frontmatter, body } = splitFrontmatterDocument(raw, relPath);

    if (isTruthyFlag(frontmatter.draft, "draft", relPath)) {
      excludedDrafts += 1;
      return;
    }
    if (isTruthyFlag(frontmatter.private, "private", relPath)) {
      excludedPrivate += 1;
      return;
    }
    if (frontmatter.publishAt !== undefined && frontmatter.publishAt !== null && frontmatter.publishAt !== "") {
      const publishMs = parseStrictPublishDate(frontmatter.publishAt, "publishAt", relPath);
      if (publishMs > nowMs) {
        excludedScheduled += 1;
        return;
      }
    }

    const { sanitized, stripped } = sanitizeFrontmatter(frontmatter);
    strippedFrontmatterKeys += stripped.length;

    // M-20A (paywall fail-closed en Dual-Repo): un post con access protegido se
    // proyecta como STUB — frontmatter publico + teaser como unico cuerpo. Cero
    // bytes del cuerpo original cruzan al repositorio publico.
    const protectedPost = isProtectedAccessValue(frontmatter.access);
    const projectedBody = protectedPost
      ? String(frontmatter.teaser ?? "")
      : body;
    if (protectedPost) stubbedProtected += 1;

    const fmRefs = new Set();
    collectMediaRefsFromValue(sanitized, fmRefs);
    if (!protectedPost) extractMediaRefsFromMarkdown(body, fmRefs);
    for (const ref of fmRefs) addMediaRef(ref, relPath);

    const outContent = `${serializeFrontmatter(sanitized)}${projectedBody.replace(/^\n+/, "")}`;
    projected.set(relPath, Buffer.from(outContent, "utf8"));
  };

  const projectVisualPageJsonFile = (relPath, fullPath) => {
    const raw = readFileSync(fullPath, "utf8");
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`Invalid JSON in site profile page ${relPath}`);
    }
    if (!isPlainObject(parsed)) {
      throw new Error(`Expected JSON object in site profile page ${relPath}`);
    }

    if (isTruthyFlag(parsed.draft, "draft", relPath)) {
      excludedDrafts += 1;
      return;
    }
    if (isTruthyFlag(parsed.private, "private", relPath)) {
      excludedPrivate += 1;
      return;
    }
    if (parsed.publishAt !== undefined && parsed.publishAt !== null && parsed.publishAt !== "") {
      const publishMs = parseStrictPublishDate(parsed.publishAt, "publishAt", relPath);
      if (publishMs > nowMs) {
        excludedScheduled += 1;
        return;
      }
    }

    const { sanitized, stripped } = sanitizeVisualPageJson(parsed);
    strippedFrontmatterKeys += stripped.length;

    const pageRefs = new Set();
    collectMediaRefsFromValue(sanitized, pageRefs);
    for (const ref of pageRefs) addMediaRef(ref, relPath);

    projected.set(relPath, Buffer.from(`${JSON.stringify(sanitized, null, 2)}\n`, "utf8"));
  };

  // 1a. Content collections under src/content/**
  walkDirectorySafe(sourceDir, "src/content", (relPath, fullPath) => {
    if (!/\.(?:md|mdx)$/i.test(relPath)) return;
    projectMarkdownFile(relPath, fullPath);
  });

  // 1b. Site profiles under site-profiles/<profile>/{home.json,pages/*.json,posts/*.{md,mdx}}
  walkDirectorySafe(sourceDir, "site-profiles", (relPath, fullPath) => {
    if (/^site-profiles\/[^/]+\/posts\/[^/]+\.(?:md|mdx)$/i.test(relPath)) {
      projectMarkdownFile(relPath, fullPath);
      return;
    }
    if (/^site-profiles\/[^/]+\/(?:home\.json|pages\/[^/]+\.json)$/.test(relPath)) {
      projectVisualPageJsonFile(relPath, fullPath);
    }
  });

  // 2. Exact allowlisted config files (src/config/{header,site-skin,redirects}.json)
  for (const relPath of ALLOWLISTED_CONFIG_FILES) {
    const fullPath = join(sourceDir, relPath);
    const stat = lstatSafe(fullPath, relPath);
    if (!stat) continue;
    if (!stat.isFile()) {
      throw new Error(`Expected regular file at ${relPath}`);
    }
    const raw = readFileSync(fullPath, "utf8");
    let parsedJson;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      throw new Error(`Invalid JSON in allowlisted config ${relPath}`);
    }
    if (relPath === "src/config/header.json") {
      const cfgRefs = new Set();
      collectMediaRefsFromValue(parsedJson, cfgRefs);
      for (const ref of cfgRefs) addMediaRef(ref, relPath);
    }
    projected.set(relPath, Buffer.from(raw, "utf8"));
  }

  // 3. Exact allowlisted static files (src/styles/custom.css, CNAME)
  for (const relPath of ALLOWLISTED_STATIC_FILES) {
    const fullPath = join(sourceDir, relPath);
    const stat = lstatSafe(fullPath, relPath);
    if (!stat) continue;
    if (!stat.isFile()) {
      throw new Error(`Expected regular file at ${relPath}`);
    }
    projected.set(relPath, readFileSync(fullPath));
  }

  // 4. Media resolution under public/images/** and public/uploads/**
  // Restrict projected attachments to allowlisted inert binaries validated by magic bytes.
  const existingMedia = new Map(); // relPath -> fullPath
  for (const mediaDir of ["public/images", "public/uploads"]) {
    walkDirectorySafe(sourceDir, mediaDir, (relPath, fullPath) => {
      existingMedia.set(relPath, fullPath);
    });
  }

  let referencedMediaCopied = 0;
  for (const relPath of [...rawMediaRefs.keys()].sort()) {
    const fullPath = existingMedia.get(relPath);
    if (fullPath) {
      const buf = readFileSync(fullPath);
      assertInertMediaBinary(relPath, buf);
      projected.set(relPath, buf);
      referencedMediaCopied += 1;
    }
  }

  const skippedUnreferencedMedia = [...existingMedia.keys()]
    .filter((relPath) => !projected.has(relPath))
    .sort();

  // 5. Post-projection / pre-write leak & secret scanner
  scanProjectedFiles(projected);

  // 6. Build deterministic report
  const sortedPaths = [...projected.keys()].sort();
  const files = sortedPaths.map((relPath) => {
    const buf = projected.get(relPath);
    const sha256 = createHash("sha256").update(buf).digest("hex");
    return { path: relPath, sha256, bytes: buf.length };
  });

  // 7. Write to outDir only after all checks & scans pass
  if (!dryRun && outDir) {
    if (clean) {
      rmSync(outDir, { recursive: true, force: true });
    }
    mkdirSync(outDir, { recursive: true });
    for (const relPath of sortedPaths) {
      const target = join(outDir, relPath);
      const targetDir = dirname(target);
      mkdirSync(targetDir, { recursive: true });
      // Ensure no symlink exists at destination path
      lstatSafe(target, relPath);
      writeFileSync(target, projected.get(relPath));
    }
  }

  return {
    ok: true,
    dryRun,
    now: nowIso,
    summary: {
      includedFiles: files.length,
      excludedDrafts,
      excludedPrivate,
      excludedScheduled,
      stubbedProtected,
      strippedFrontmatterKeys,
      referencedMediaCopied,
      skippedUnreferencedMedia,
    },
    files,
  };
}
