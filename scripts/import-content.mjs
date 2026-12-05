#!/usr/bin/env node
// v0.10.0 (Fase 1A — E2): `portaless import` — importadores CLI para
// WordPress (WXR .xml) y Ghost (export .json).
//
//   node scripts/import-content.mjs --from wordpress --input wxr.xml --out posts/ [--dry-run] [--force] [--lang es]
//   node scripts/import-content.mjs --from ghost      --input ghost.json --out posts/ [--dry-run] [--force] [--lang es]
//
// Cero dependencias (solo node:*), 0 bytes en el sitio desplegado: este
// script vive en la CLI y nunca es importado por src/ ni por el bundle de
// Astro. Salida: un archivo Markdown por publicacion con frontmatter valido
// de Portaless (title, pubDate, draft, lang, flairs/tags, provenance
// { type: "manual", source: "import:wordpress" | "import:ghost" }) y un mapa
// SUGERIDO de redirects (solo informativo; no se aplica automaticamente).
//
// Seguridad: slugs saneados contra path traversal, nunca sobrescribe archivos
// existentes sin --force, HTML convertido a Markdown limpio sin <script>,
// sin atributos on*= y sin style= inline.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PROG = "[portaless import]";

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function fail(message) {
  console.error(`${PROG} ERROR: ${message}`);
  process.exit(1);
}

export function parseArgs(argv) {
  const opts = { from: "", input: "", out: "", dryRun: false, force: false, lang: "es" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--force") opts.force = true;
    else if (arg === "--from") opts.from = String(argv[++i] ?? "");
    else if (arg === "--input") opts.input = String(argv[++i] ?? "");
    else if (arg === "--out") opts.out = String(argv[++i] ?? "");
    else if (arg === "--lang") opts.lang = String(argv[++i] ?? "es");
    else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else {
      fail(`flag desconocido: ${arg}`);
    }
  }
  return opts;
}

/** Slug seguro: [a-z0-9-], sin traversal, sin puntos. */
export function sanitizeSlug(raw) {
  const base = String(raw ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96);
  if (!base || base === "." || base === ".." || base.includes("/") || base.includes("\\")) {
    return "";
  }
  return base;
}

/** True si `slug` puede escribirse dentro de `outDir` sin salir de el. */
export function isSafeSlugForDir(slug, outDir) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) return false;
  const target = resolve(outDir, `${slug}.md`);
  const root = resolve(outDir);
  return target === root || target.startsWith(root + "/");
}

function isoUtc(dateLike) {
  const d = dateLike instanceof Date ? dateLike : new Date(dateLike);
  if (Number.isNaN(d.getTime())) return new Date(0).toISOString();
  return d.toISOString();
}

function yamlQuote(value) {
  const s = String(value ?? "");
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function frontmatterBlock(fields) {
  const lines = ["---"];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      if (!value.length) continue;
      lines.push(`${key}:`);
      for (const item of value) lines.push(`  - ${yamlQuote(item)}`);
      continue;
    }
    if (typeof value === "object") {
      lines.push(`${key}:`);
      for (const [k, v] of Object.entries(value)) lines.push(`  ${k}: ${yamlQuote(v)}`);
      continue;
    }
    lines.push(`${key}: ${typeof value === "boolean" || typeof value === "number" ? value : yamlQuote(value)}`);
  }
  lines.push("---");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// HTML -> Markdown limpio (sin <script>, sin on*=, sin style=)
// ---------------------------------------------------------------------------

/** Elimina todo lo que CSP A-07 no permite en contenido importado. */
export function sanitizeHtml(html) {
  return String(html ?? "")
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*\/>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, "")
    .replace(/<iframe\b[\s\S]*?<\/iframe\s*>/gi, "")
    .replace(/<object\b[\s\S]*?<\/object\s*>/gi, "")
    .replace(/<embed\b[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, "")
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, "")
    .replace(/\sstyle\s*=\s*"[^"]*"/gi, "")
    .replace(/\sstyle\s*=\s*'[^']*'/gi, "");
}

/** URL segura para Markdown importado: http(s), relativa o ancla; nada mas. */
export function safeImportUrl(raw) {
  const url = String(raw ?? "").trim().replace(/[\u0000-\u0020\u007f]/g, "");
  if (!url) return null;
  if (/^(javascript|data|vbscript|file):/i.test(url)) return null;
  if (url.startsWith("//")) return null;
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith("/") || url.startsWith("./") || url.startsWith("../") || url.startsWith("#")) return url;
  return null;
}

function decodeEntities(text) {
  return String(text ?? "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

/** Conversión HTML -> Markdown básica y segura (sin dependencias). */
export function htmlToMarkdown(html) {
  let text = sanitizeHtml(html);
  // Bloques de código primero (no interpretar su interior).
  const codeBlocks = [];
  text = text.replace(/<pre[^>]*>([\s\S]*?)<\/pre\s*>/gi, (_m, inner) => {
    const idx = codeBlocks.length;
    codeBlocks.push(inner.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(div|p)>/gi, "\n").replace(/<[^>]+>/g, ""));
    return `\u0000PRE${idx}\u0000`;
  });
  text = text.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_m, level, inner) => {
    const hashes = "#".repeat(Number(level));
    return `\n\n${hashes} ${inner.replace(/<[^>]+>/g, "").trim()}\n\n`;
  });
  text = text.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote\s*>/gi, (_m, inner) => {
    const body = inner
      .replace(/<p[^>]*>/gi, "\n")
      .replace(/<\/p\s*>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .trim();
    return `\n\n${body.split("\n").map((l) => `> ${l}`.trim()).join("\n")}\n\n`;
  });
  text = text.replace(/<img\b[^>]*>/gi, (img) => {
    const src = (img.match(/\bsrc\s*=\s*["']([^"']+)["']/i) || [])[1];
    const alt = (img.match(/\balt\s*=\s*["']([^"']*)["']/i) || [])[1] ?? "";
    const safe = safeImportUrl(src);
    return safe ? `![${decodeEntities(alt)}](${safe})` : "";
  });
  text = text.replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi, (_m, href, label) => {
    const safe = safeImportUrl(href);
    const cleanLabel = label.replace(/<[^>]+>/g, "").trim();
    if (!safe) return cleanLabel;
    return `[${cleanLabel}](${safe})`;
  });
  text = text.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi, (_m, _t, inner) => `**${inner.trim()}**`);
  text = text.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi, (_m, _t, inner) => `*${inner.trim()}*`);
  text = text.replace(/<code\b[^>]*>([\s\S]*?)<\/code\s*>/gi, (_m, inner) => `\`${inner.replace(/<[^>]+>/g, "")}\``);
  text = text.replace(/<li\b[^>]*>([\s\S]*?)<\/li\s*>/gi, (_m, inner) => `\n- ${inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()}`);
  text = text.replace(/<\/(p|div|section|article|li|ul|ol|h1|h2|h3|h4|h5|h6)\s*>/gi, "\n\n");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  // Listas numeradas: los <li> ya llevan "- "; suficiente para la conversión básica.
  text = text.replace(/<hr\s*\/?>/gi, "\n\n---\n\n");
  text = text.replace(/<[^>]+>/g, "");
  text = text.replace(/\u0000PRE(\d+)\u0000/g, (_m, idx) => {
    const body = decodeEntities(codeBlocks[Number(idx)] ?? "").trim();
    return `\n\n\`\`\`\n${body}\n\`\`\`\n\n`;
  });
  text = decodeEntities(text);
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---------------------------------------------------------------------------
// WordPress WXR
// ---------------------------------------------------------------------------

function extractTag(block, tag) {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}\\s*>`, "i");
  const m = block.match(re);
  if (!m) return "";
  let value = m[1];
  const cdata = value.match(/^<!\[CDATA\[([\s\S]*)\]\]>$/);
  if (cdata) value = cdata[1];
  return value.trim();
}

export function parseWxr(xml) {
  const items = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item\s*>/gi;
  let m;
  while ((m = itemRe.exec(xml)) !== null) {
    const block = m[1];
    const postType = extractTag(block, "wp:post_type");
    const status = extractTag(block, "wp:status");
    if (postType !== "post" && postType !== "page") continue;
    if (status === "trash" || status === "auto-draft") continue;
    const title = decodeEntities(extractTag(block, "title"));
    const postName = extractTag(block, "wp:post_name");
    const content = extractTag(block, "content:encoded");
    const pubDate = extractTag(block, "pubDate");
    const categories = [];
    const tags = [];
    const catRe = /<category\b([^>]*)>([\s\S]*?)<\/category\s*>/gi;
    let cm;
    while ((cm = catRe.exec(block)) !== null) {
      const attrs = cm[1];
      const name = (() => {
        const cdata = cm[2].match(/^<!\[CDATA\[([\s\S]*)\]\]>$/);
        return decodeEntities((cdata ? cdata[1] : cm[2]).trim());
      })();
      if (!name) continue;
      if (/\bdomain\s*=\s*["']post_tag["']/i.test(attrs)) {
        tags.push(name);
      } else if (/\bdomain\s*=\s*["']category["']/i.test(attrs)) {
        if (name.toLowerCase() !== "uncategorized") categories.push(name);
      }
    }
    items.push({
      type: postType,
      title,
      rawSlug: postName,
      content,
      pubDate,
      status,
      categories,
      tags,
    });
  }
  return items;
}

// ---------------------------------------------------------------------------
// Ghost JSON
// ---------------------------------------------------------------------------

export function parseGhost(json) {
  const db = Array.isArray(json?.db) ? json.db : [];
  const data = db[0]?.data ?? {};
  const posts = Array.isArray(data.posts) ? data.posts : [];
  const tagsById = new Map();
  for (const tag of Array.isArray(data.tags) ? data.tags : []) {
    if (tag && typeof tag.id !== "undefined") tagsById.set(String(tag.id), String(tag.name ?? ""));
  }
  const postsTags = Array.isArray(data.posts_tags) ? data.posts_tags : [];
  const tagsByPost = new Map();
  for (const rel of postsTags) {
    const list = tagsByPost.get(String(rel.post_id)) ?? [];
    list.push(String(rel.tag_id));
    tagsByPost.set(String(rel.post_id), list);
  }
  return posts.map((post) => {
    const tagNames = (tagsByPost.get(String(post.id)) ?? [])
      .map((id) => tagsById.get(id))
      .filter((name) => name && name.toLowerCase() !== "#ghost");
    // Ghost: internal tags empiezan con "#"; visibles, el resto.
    const visible = tagNames.filter((name) => !name.startsWith("#"));
    return {
      type: post.type === "page" ? "page" : "post",
      title: decodeEntities(String(post.title ?? "")),
      rawSlug: String(post.slug ?? ""),
      content: post.html ?? null,
      lexical: post.lexical ?? null,
      mobiledoc: post.mobiledoc ?? null,
      pubDate: post.published_at ?? post.created_at ?? null,
      status: post.status,
      categories: [],
      tags: visible,
    };
  });
}

/** Lexical (Ghost >= 5) -> Markdown basico. */
export function lexicalToMarkdown(lexicalJson) {
  let root;
  try {
    root = typeof lexicalJson === "string" ? JSON.parse(lexicalJson) : lexicalJson;
  } catch {
    return "";
  }
  const out = [];
  const walkText = (node) => {
    if (!node) return "";
    if (node.text !== undefined) {
      let text = String(node.text);
      for (const format of node.format ?? []) {
        if (format === "bold") text = `**${text}**`;
        else if (format === "italic") text = `*${text}*`;
        else if (format === "code") text = `\`${text}\``;
      }
      return text;
    }
    if (Array.isArray(node.children)) return node.children.map(walkText).join("");
    return "";
  };
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    const children = Array.isArray(node.children) ? node.children : [];
    if (node.type === "heading") {
      const level = Math.min(Math.max(Number(node.tag?.replace("h", "")) || 2, 1), 6);
      out.push(`\n\n${"#".repeat(level)} ${children.map(walkText).join("").trim()}\n\n`);
      return;
    }
    if (node.type === "paragraph" || node.type === "quote") {
      const text = children.map(walkText).join("").trim();
      if (text) out.push(node.type === "quote" ? `\n\n> ${text}\n\n` : `\n\n${text}\n\n`);
      return;
    }
    if (node.type === "list") {
      for (const item of children) {
        const itemText = (Array.isArray(item.children) ? item.children : []).map(walkText).join("").trim();
        if (itemText) out.push(`\n- ${itemText}`);
      }
      out.push("\n\n");
      return;
    }
    if (node.type === "code") {
      out.push(`\n\n\`\`\`\n${children.map(walkText).join("")}\n\`\`\`\n\n`);
      return;
    }
    children.forEach(walk);
  };
  walk(root?.root ?? root);
  return htmlToMarkdown(out.join("") || "");
}

/** Mobiledoc (Ghost < 5) -> Markdown basico. */
export function mobiledocToMarkdown(mobiledocJson) {
  let doc;
  try {
    doc = typeof mobiledocJson === "string" ? JSON.parse(mobiledocJson) : mobiledocJson;
  } catch {
    return "";
  }
  const markups = Array.isArray(doc?.markups) ? doc.markups : [];
  const renderMarkers = (markers) => {
    let out = "";
    for (const marker of Array.isArray(markers) ? markers : []) {
      const [type, openCount, closeCount, textValue] = marker;
      for (let i = 0; i < openCount; i++) {
        const markup = markups[type];
        if (markup?.[0] === "strong" || markup?.[0] === "b") out += "**";
        else if (markup?.[0] === "em" || markup?.[0] === "i") out += "*";
        else if (markup?.[0] === "a") out += "[";
        else if (markup?.[0] === "code") out += "`";
      }
      out += String(textValue ?? "");
      for (let i = 0; i < closeCount; i++) {
        const markup = markups[type];
        if (markup?.[0] === "strong" || markup?.[0] === "b") out += "**";
        else if (markup?.[0] === "em" || markup?.[0] === "i") out += "*";
        else if (markup?.[0] === "a") out += `](${safeImportUrl(markup?.[1]?.href) ?? ""})`;
        else if (markup?.[0] === "code") out += "`";
      }
    }
    return out;
  };
  const out = [];
  const renderSection = (section) => {
    if (!Array.isArray(section)) return;
    const [markerType] = section;
    if (markerType === 1) {
      // Markup section: [1, tagName, [markers]].
      const tagName = String(section[1] ?? "p");
      const text = renderMarkers(section[2]);
      if (/^h[1-6]$/.test(tagName)) {
        if (text.trim()) out.push(`\n\n${"#".repeat(Number(tagName[1]))} ${text.trim()}\n\n`);
      } else if (tagName === "blockquote") {
        if (text.trim()) out.push(`\n\n> ${text.trim()}\n\n`);
      } else if (text.trim()) {
        out.push(`\n\n${text.trim()}\n\n`);
      }
      return;
    }
    if (markerType === 3) {
      // List section: [3, "ul"|"ol", [[1, "li", markers], ...]].
      const ordered = String(section[1] ?? "ul") === "ol";
      const items = Array.isArray(section[2]) ? section[2] : [];
      items.forEach((item, idx) => {
        const text = renderMarkers(item?.[2]);
        if (text.trim()) out.push(`\n${ordered ? `${idx + 1}.` : "-"} ${text.trim()}`);
      });
      out.push("\n\n");
      return;
    }
    if (markerType === 10) out.push("\n\n---\n\n");
  };
  for (const section of Array.isArray(doc?.sections) ? doc.sections : []) renderSection(section);
  return htmlToMarkdown(out.join("") || "");
}

// ---------------------------------------------------------------------------
// Import comun
// ---------------------------------------------------------------------------

export function buildImportedPost(entry, source) {
  const slug = sanitizeSlug(entry.rawSlug) || sanitizeSlug(entry.title);
  const published = entry.status === "publish" || entry.status === "published";
  const markdown = entry.content
    ? htmlToMarkdown(entry.content)
    : entry.lexical
      ? lexicalToMarkdown(entry.lexical)
      : entry.mobiledoc
        ? mobiledocToMarkdown(entry.mobiledoc)
        : "";
  const flairs = (entry.categories ?? []).map((c) => sanitizeSlug(c)).filter(Boolean);
  const tags = (entry.tags ?? []).map((t) => sanitizeSlug(t)).filter(Boolean);
  const pubDateIso = entry.pubDate ? isoUtc(entry.pubDate) : isoUtc(new Date());
  const frontmatter = {
    title: entry.title || slug,
    lang: entry.lang ?? "es",
    pubDate: pubDateIso.slice(0, 10),
    draft: !published,
    ...(flairs.length ? { flairs } : {}),
    ...(tags.length ? { tags } : {}),
    provenance: { type: "manual", source: `import:${source}` },
  };
  const body = markdown || `<!-- ${PROG} contenido vacio tras la conversion -->`;
  return { slug, type: entry.type, frontmatter, body, published };
}

export function suggestedRedirect(oldPath, newPath) {
  return { from: oldPath, to: newPath };
}

export function importContent({ from, input, out, dryRun, force, lang }) {
  if (from !== "wordpress" && from !== "ghost") {
    fail(`--from invalido: "${from}". Usa "wordpress" o "ghost".`);
  }
  if (!input) fail("--input es obligatorio (ruta al archivo exportado).");
  if (!out) fail("--out es obligatorio (directorio de posts destino).");

  let raw;
  try {
    raw = readFileSync(input, "utf8");
  } catch (err) {
    fail(`no se pudo leer ${input}: ${err.message}`);
  }

  let entries;
  if (from === "wordpress") {
    entries = parseWxr(raw);
  } else {
    let json;
    try {
      json = JSON.parse(raw);
    } catch (err) {
      fail(`JSON de Ghost invalido: ${err.message}`);
    }
    entries = parseGhost(json);
  }
  if (lang) entries = entries.map((e) => ({ ...e, lang }));

  const outDir = resolve(out);
  const written = [];
  const skipped = [];
  const redirects = [];

  for (const entry of entries) {
    const post = buildImportedPost(entry, from);
    if (!post.slug) {
      skipped.push({ title: entry.title, reason: "slug vacio tras saneado" });
      continue;
    }
    if (!isSafeSlugForDir(post.slug, outDir)) {
      skipped.push({ title: entry.title, reason: "slug inseguro (path traversal)" });
      continue;
    }
    const target = join(outDir, `${post.slug}.md`);
    if (!dryRun && existsSync(target) && !force) {
      skipped.push({ title: entry.title, reason: `ya existe ${post.slug}.md (usa --force)` });
      continue;
    }
    const fileBody = `${frontmatterBlock(post.frontmatter)}\n\n${post.body}\n`;
    written.push({
      slug: post.slug,
      type: post.type,
      target,
      draft: post.frontmatter.draft,
      bytes: Buffer.byteLength(fileBody, "utf8"),
      content: fileBody,
    });
    // Mapa sugerido: la URL legada del CMS -> la ruta canonica de Portaless.
    if (entry.rawSlug) {
      const newPath = post.type === "page" ? `/pages/${post.slug}/` : `/blog/${post.slug}/`;
      redirects.push(suggestedRedirect(`/${String(entry.rawSlug).replace(/^\/+|\/+$/g, "")}/`, newPath));
    }
  }

  if (!dryRun) {
    mkdirSync(outDir, { recursive: true });
    for (const file of written) {
      mkdirSync(dirname(file.target), { recursive: true });
      writeFileSync(file.target, file.content, "utf8");
    }
  }

  return { from, outDir, written, skipped, redirects, dryRun };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export function printSummary(result) {
  const { from, outDir, written, skipped, redirects, dryRun } = result;
  console.log(`${PROG} origen: ${from}${dryRun ? " (dry-run: nada se escribe en disco)" : ""}`);
  console.log(`${PROG} destino: ${outDir}`);
  console.log(`${PROG} publicaciones a importar: ${written.length}`);
  for (const file of written) {
    console.log(`  - ${file.slug}.md [${file.type}${file.draft ? ", draft" : ", publicado"}] (${file.bytes} bytes)`);
  }
  if (skipped.length) {
    console.log(`${PROG} omitidas: ${skipped.length}`);
    for (const s of skipped) console.log(`  - "${s.title}": ${s.reason}`);
  }
  if (redirects.length) {
    console.log(`${PROG} mapa de redirects SUGERIDO (no aplicado; revisalo y colocalo en src/config/redirects.json):`);
    for (const r of redirects.slice(0, 50)) console.log(`  - ${r.from} -> ${r.to}`);
    if (redirects.length > 50) console.log(`  - ... y ${redirects.length - 50} mas`);
  }
  console.log(`${PROG} ${dryRun ? "dry-run completado" : "importacion completada"}: ${written.length} archivos, ${skipped.length} omitidos.`);
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.from) {
    console.log(`Uso: node scripts/import-content.mjs --from wordpress|ghost --input <archivo> --out <dir> [--dry-run] [--force] [--lang es]`);
    process.exit(opts.from ? 0 : 1);
  }
  const result = importContent(opts);
  printSummary(result);
  if (!result.written.length) process.exit(2);
}
