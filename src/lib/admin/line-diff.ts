export interface DiffLine {
  kind: "add" | "del" | "ctx";
  text: string;
  oldLine?: number;
  newLine?: number;
}

export type DiffHunk =
  | { kind: "changes"; lines: DiffLine[] }
  | { kind: "collapsed"; count: number; lines: DiffLine[] };

export interface DiffSummary {
  added: number;
  removed: number;
  lines: DiffLine[];
  hunks: DiffHunk[];
}

function splitLines(text: string): string[] {
  const norm = String(text ?? "").replace(/\r\n?/g, "\n");
  if (norm === "") return [];
  return norm.split("\n");
}

/**
 * Myers O((N+M)D) line diff (zero dependencies).
 * Falls back to linear prefix/suffix trim for very large inputs (> 3000 lines).
 */
function myersDiffLines(a: string[], b: string[]): DiffLine[] {
  const n = a.length;
  const m = b.length;

  if (n === 0 && m === 0) return [];
  if (n === 0) {
    return b.map((text, idx) => ({ kind: "add", text, newLine: idx + 1 }));
  }
  if (m === 0) {
    return a.map((text, idx) => ({ kind: "del", text, oldLine: idx + 1 }));
  }

  // Fast common prefix / suffix trim
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    a[n - 1 - suffix] === b[m - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, n - suffix);
  const bMid = b.slice(prefix, m - suffix);
  const midN = aMid.length;
  const midM = bMid.length;
  const max = midN + midM;

  let midLines: DiffLine[];
  if (midN === 0 && midM === 0) {
    midLines = [];
  } else if (max > 3000) {
    // Bounded fallback to avoid quadratic memory on huge binary/minified blobs
    midLines = [
      ...aMid.map((text, i) => ({ kind: "del" as const, text, oldLine: prefix + i + 1 })),
      ...bMid.map((text, i) => ({ kind: "add" as const, text, newLine: prefix + i + 1 })),
    ];
  } else {
    const offset = max;
    const v = new Int32Array(2 * max + 1);
    const trace: Int32Array[] = [];

    let foundD = 0;
    outer: for (let d = 0; d <= max; d++) {
      trace.push(v.slice());
      for (let k = -d; k <= d; k += 2) {
        let x: number;
        if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
          x = v[offset + k + 1];
        } else {
          x = v[offset + k - 1] + 1;
        }
        let y = x - k;
        while (x < midN && y < midM && aMid[x] === bMid[y]) {
          x++;
          y++;
        }
        v[offset + k] = x;
        if (x >= midN && y >= midM) {
          foundD = d;
          break outer;
        }
      }
    }

    // Backtrack shortest edit script
    const rev: DiffLine[] = [];
    let x = midN;
    let y = midM;
    for (let d = foundD; d > 0; d--) {
      const prevV = trace[d];
      const k = x - y;
      let prevK: number;
      if (k === -d || (k !== d && prevV[offset + k - 1] < prevV[offset + k + 1])) {
        prevK = k + 1;
      } else {
        prevK = k - 1;
      }
      const prevX = prevV[offset + prevK];
      const prevY = prevX - prevK;

      while (x > prevX && y > prevY) {
        rev.push({
          kind: "ctx",
          text: aMid[x - 1],
          oldLine: prefix + x,
          newLine: prefix + y,
        });
        x--;
        y--;
      }
      if (x === prevX) {
        rev.push({ kind: "add", text: bMid[y - 1], newLine: prefix + y });
        y--;
      } else {
        rev.push({ kind: "del", text: aMid[x - 1], oldLine: prefix + x });
        x--;
      }
    }
    while (x > 0 && y > 0) {
      rev.push({
        kind: "ctx",
        text: aMid[x - 1],
        oldLine: prefix + x,
        newLine: prefix + y,
      });
      x--;
      y--;
    }
    midLines = rev.reverse();
  }

  const out: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    out.push({ kind: "ctx", text: a[i], oldLine: i + 1, newLine: i + 1 });
  }
  out.push(...midLines);
  for (let i = 0; i < suffix; i++) {
    out.push({
      kind: "ctx",
      text: a[n - suffix + i],
      oldLine: n - suffix + i + 1,
      newLine: m - suffix + i + 1,
    });
  }
  return out;
}

function collapseContext(lines: DiffLine[], contextLines: number): DiffHunk[] {
  if (lines.length === 0) return [];
  const hasChanges = lines.some((l) => l.kind !== "ctx");
  if (!hasChanges) {
    if (lines.length > contextLines * 2 + 1) {
      return [{ kind: "collapsed", count: lines.length, lines }];
    }
    return [{ kind: "changes", lines }];
  }

  const keep = new Uint8Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].kind !== "ctx") {
      const start = Math.max(0, i - contextLines);
      const end = Math.min(lines.length - 1, i + contextLines);
      for (let j = start; j <= end; j++) keep[j] = 1;
    }
  }

  const hunks: DiffHunk[] = [];
  let i = 0;
  while (i < lines.length) {
    if (keep[i]) {
      const chunk: DiffLine[] = [];
      while (i < lines.length && keep[i]) {
        chunk.push(lines[i++]);
      }
      hunks.push({ kind: "changes", lines: chunk });
    } else {
      const skipped: DiffLine[] = [];
      while (i < lines.length && !keep[i]) {
        skipped.push(lines[i++]);
      }
      if (skipped.length <= 2) {
        const last = hunks[hunks.length - 1];
        if (last && last.kind === "changes") {
          last.lines.push(...skipped);
        } else {
          hunks.push({ kind: "changes", lines: skipped });
        }
      } else {
        hunks.push({ kind: "collapsed", count: skipped.length, lines: skipped });
      }
    }
  }
  return hunks;
}

export function computeLineDiff(
  before: string,
  after: string,
  contextLines = 3
): DiffSummary {
  const a = splitLines(before);
  const b = splitLines(after);
  const lines = myersDiffLines(a, b);

  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.kind === "add") added++;
    else if (line.kind === "del") removed++;
  }

  return {
    added,
    removed,
    lines,
    hunks: collapseContext(lines, Math.max(0, contextLines)),
  };
}

export function formatUnifiedPatch(
  filePath: string,
  before: string,
  after: string,
  contextLines = 3
): string {
  const diff = computeLineDiff(before, after, contextLines);
  const header = [`--- a/${filePath}`, `+++ b/${filePath}`];
  const body: string[] = [];

  for (const hunk of diff.hunks) {
    if (hunk.kind !== "changes") continue;
    const oldStart =
      hunk.lines.find((l) => l.oldLine !== undefined)?.oldLine ?? 0;
    const newStart =
      hunk.lines.find((l) => l.newLine !== undefined)?.newLine ?? 0;
    const oldCount = hunk.lines.filter((l) => l.kind !== "add").length;
    const newCount = hunk.lines.filter((l) => l.kind !== "del").length;
    body.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const line of hunk.lines) {
      const prefix = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
      body.push(`${prefix}${line.text}`);
    }
  }

  return `${[...header, ...body].join("\n")}\n`;
}
