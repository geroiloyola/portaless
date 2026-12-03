/**
 * Safe Markdown -> AST -> DOM renderer.
 * Security invariants:
 * - Zero unsafe HTML string sinks or inline style attributes.
 * - Strict tag allowlist: p, h2, h3, h4, ul, ol, li, blockquote, pre, code, em, strong, a, img, hr.
 * - Strict URL filter: only http:, https:, mailto:, and safe relative paths.
 * - Raw HTML tags are rendered as inert plain text nodes, never interpreted.
 */

const SAFE_RELATIVE_RE = /^(\/[^/]|#|\.\.?\/|[a-zA-Z0-9._~-])/i;
const CONTROL_OR_SPACE_RE = /[\u0000-\u001f\u007f]/;

export function isSafeUrl(raw: string): boolean {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_OR_SPACE_RE.test(trimmed)) return false;

  // Check for explicit scheme
  const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    return scheme === "http" || scheme === "https" || scheme === "mailto";
  }

  // Reject protocol-relative //evil.example
  if (trimmed.startsWith("//")) return false;
  return SAFE_RELATIVE_RE.test(trimmed);
}

export function isExternalHttpUrl(raw: string): boolean {
  return /^https?:\/\//i.test(raw.trim());
}

type InlineNode =
  | { type: "text"; value: string }
  | { type: "strong"; children: InlineNode[] }
  | { type: "em"; children: InlineNode[] }
  | { type: "code"; value: string }
  | { type: "link"; href: string; children: InlineNode[] }
  | { type: "image"; src: string; alt: string };

type BlockNode =
  | { type: "heading"; level: 2 | 3 | 4; children: InlineNode[] }
  | { type: "paragraph"; children: InlineNode[] }
  | { type: "blockquote"; children: BlockNode[] }
  | { type: "code"; value: string }
  | { type: "list"; ordered: boolean; items: InlineNode[][] }
  | { type: "hr" };

function parseInline(text: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let i = 0;

  function pushText(val: string) {
    if (!val) return;
    const last = nodes[nodes.length - 1];
    if (last && last.type === "text") {
      last.value += val;
    } else {
      nodes.push({ type: "text", value: val });
    }
  }

  while (i < text.length) {
    // Inline code `...`
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        nodes.push({ type: "code", value: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Image ![alt](src)
    if (text[i] === "!" && text[i + 1] === "[") {
      const closeBracket = text.indexOf("]", i + 2);
      if (closeBracket > -1 && text[closeBracket + 1] === "(") {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen > -1) {
          const alt = text.slice(i + 2, closeBracket);
          const src = text.slice(closeBracket + 2, closeParen).trim();
          if (isSafeUrl(src)) {
            nodes.push({ type: "image", src, alt });
          } else {
            pushText(alt || text.slice(i, closeParen + 1));
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Link [label](href)
    if (text[i] === "[") {
      const closeBracket = text.indexOf("]", i + 1);
      if (closeBracket > -1 && text[closeBracket + 1] === "(") {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen > -1) {
          const label = text.slice(i + 1, closeBracket);
          const href = text.slice(closeBracket + 2, closeParen).trim();
          if (isSafeUrl(href)) {
            nodes.push({ type: "link", href, children: parseInline(label) });
          } else {
            pushText(label);
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bold **...**
    if (text[i] === "*" && text[i + 1] === "*") {
      const end = text.indexOf("**", i + 2);
      if (end > i + 2) {
        nodes.push({ type: "strong", children: parseInline(text.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }

    // Italic *...*
    if (text[i] === "*" && text[i + 1] !== "*") {
      const end = text.indexOf("*", i + 1);
      if (end > i + 1) {
        nodes.push({ type: "em", children: parseInline(text.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }

    pushText(text[i]);
    i += 1;
  }

  return nodes;
}

function parseBlocks(markdown: string): BlockNode[] {
  const lines = String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block ```
    if (line.trim().startsWith("```")) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing ```
      blocks.push({ type: "code", value: codeLines.join("\n") });
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    // Heading (# -> h2 to preserve single h1 on page, ## -> h2, ### -> h3, ####+ -> h4)
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const rawLevel = headingMatch[1].length;
      const level: 2 | 3 | 4 = rawLevel <= 2 ? 2 : rawLevel === 3 ? 3 : 4;
      blocks.push({ type: "heading", level, children: parseInline(headingMatch[2].trim()) });
      i += 1;
      continue;
    }

    // Blockquote
    if (line.trimStart().startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trimStart().startsWith(">")) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push({ type: "blockquote", children: parseBlocks(quoteLines.join("\n")) });
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: InlineNode[][] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(parseInline(lines[i].replace(/^\s*[-*+]\s+/, "").trim()));
        i += 1;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: InlineNode[][] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(parseInline(lines[i].replace(/^\s*\d+\.\s+/, "").trim()));
        i += 1;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    // Paragraph (collect consecutive non-special lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].trim().startsWith("```") &&
      !/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(lines[i]) &&
      !/^#{1,6}\s+/.test(lines[i]) &&
      !lines[i].trimStart().startsWith(">") &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: "paragraph", children: parseInline(paraLines.join(" ").trim()) });
  }

  return blocks;
}

function renderInlineNodes(nodes: readonly InlineNode[], parent: Node, doc: Document): void {
  for (const node of nodes) {
    if (node.type === "text") {
      parent.appendChild(doc.createTextNode(node.value));
    } else if (node.type === "code") {
      const el = doc.createElement("code");
      el.textContent = node.value;
      parent.appendChild(el);
    } else if (node.type === "strong") {
      const el = doc.createElement("strong");
      renderInlineNodes(node.children, el, doc);
      parent.appendChild(el);
    } else if (node.type === "em") {
      const el = doc.createElement("em");
      renderInlineNodes(node.children, el, doc);
      parent.appendChild(el);
    } else if (node.type === "link") {
      const a = doc.createElement("a");
      a.setAttribute("href", node.href);
      if (isExternalHttpUrl(node.href)) {
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
      }
      renderInlineNodes(node.children, a, doc);
      parent.appendChild(a);
    } else if (node.type === "image") {
      const img = doc.createElement("img");
      img.setAttribute("src", node.src);
      img.setAttribute("alt", node.alt);
      img.setAttribute("loading", "lazy");
      parent.appendChild(img);
    }
  }
}

function renderBlockNodes(blocks: readonly BlockNode[], parent: Node, doc: Document): void {
  for (const block of blocks) {
    if (block.type === "hr") {
      parent.appendChild(doc.createElement("hr"));
    } else if (block.type === "heading") {
      const el = doc.createElement(`h${block.level}`);
      renderInlineNodes(block.children, el, doc);
      parent.appendChild(el);
    } else if (block.type === "paragraph") {
      const p = doc.createElement("p");
      renderInlineNodes(block.children, p, doc);
      parent.appendChild(p);
    } else if (block.type === "code") {
      const pre = doc.createElement("pre");
      const code = doc.createElement("code");
      code.textContent = block.value;
      pre.appendChild(code);
      parent.appendChild(pre);
    } else if (block.type === "blockquote") {
      const bq = doc.createElement("blockquote");
      renderBlockNodes(block.children, bq, doc);
      parent.appendChild(bq);
    } else if (block.type === "list") {
      const list = doc.createElement(block.ordered ? "ol" : "ul");
      for (const item of block.items) {
        const li = doc.createElement("li");
        renderInlineNodes(item, li, doc);
        list.appendChild(li);
      }
      parent.appendChild(list);
    }
  }
}

/**
 * Renders Markdown safely into a DocumentFragment using only DOM APIs.
 */
export function renderMarkdownToDom(markdown: string, doc: Document = document): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const ast = parseBlocks(markdown);
  renderBlockNodes(ast, frag, doc);
  return frag;
}
