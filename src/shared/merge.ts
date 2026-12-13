// Line diffs and a three-way merge, for taking in the server's changes (an MCP edit, another
// Claude, the CLI) while the editor holds unsaved edits of the same file.

/** Lines `a0..a1` of the old text became lines `b0..b1` of the new one (end exclusive). */
export interface Hunk {
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

/** Above this many cells, the middle of a diff is one hunk instead of a line-by-line match. */
const MAX_CELLS = 4_000_000;

/** The hunks that turn lines `a` into lines `b`, in order. */
export function diffLines(a: string[], b: string[]): Hunk[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const n = a.length - pre - suf;
  const m = b.length - pre - suf;
  if (n === 0 && m === 0) return [];
  if (n === 0 || m === 0 || n * m > MAX_CELLS) return [{ a0: pre, a1: pre + n, b0: pre, b1: pre + m }];
  // longest common subsequence of the middle, lengths from the end
  const w = m + 1;
  const L = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      L[i * w + j] = a[pre + i] === b[pre + j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
  const out: Hunk[] = [];
  let i = 0;
  let j = 0;
  let open: Hunk | null = null;
  const close = () => {
    if (open) out.push(open);
    open = null;
  };
  while (i < n || j < m) {
    if (i < n && j < m && a[pre + i] === b[pre + j]) {
      close();
      i++;
      j++;
      continue;
    }
    open ??= { a0: pre + i, a1: pre + i, b0: pre + j, b1: pre + j };
    if (j < m && (i === n || L[i * w + j + 1] >= L[(i + 1) * w + j])) open.b1 = pre + ++j;
    else open.a1 = pre + ++i;
  }
  close();
  return out;
}

/** Where old line `line` is after the hunks: moved with the lines around it, or kept inside a replaced block. */
export function mapLine(hunks: Hunk[], line: number): number {
  let shift = 0;
  for (const h of hunks) {
    if (line >= h.a1 && !(h.a0 === h.a1 && line < h.a0)) shift += h.b1 - h.b0 - (h.a1 - h.a0);
    else if (line >= h.a0) return h.b0 + Math.min(line - h.a0, Math.max(0, h.b1 - h.b0 - 1));
    else break;
  }
  return line + shift;
}

export interface Merged {
  text: string;
  /** How many places both sides changed differently; each is marked in `text`. */
  conflicts: number;
}

export const MARK_OURS = "<<<<<<< your unsaved edits";
export const MARK_SEP = "=======";
export const MARK_THEIRS = ">>>>>>> the server";

/**
 * Merges `ours` (unsaved edits) and `theirs` (the server's new text), both changed from
 * `base`. Where both changed the same lines differently, both versions stay, between git
 * style markers, so nothing is lost.
 */
export function merge3(base: string, ours: string, theirs: string): Merged {
  if (ours === theirs || theirs === base) return { text: ours, conflicts: 0 };
  if (ours === base) return { text: theirs, conflicts: 0 };
  const B = base.split("\n");
  const O = ours.split("\n");
  const T = theirs.split("\n");
  const hs = [...diffLines(B, O).map((h) => ({ ...h, side: 0 })), ...diffLines(B, T).map((h) => ({ ...h, side: 1 }))].sort((x, y) => x.a0 - y.a0 || x.side - y.side);
  const out: string[] = [];
  let conflicts = 0;
  let pos = 0; // in base
  const delta = [0, 0]; // each side's line offset from base, before `pos`
  let k = 0;
  while (k < hs.length) {
    // a group: hunks that overlap or touch, from either side
    const g0 = hs[k].a0;
    let g1 = hs[k].a1;
    const group = [hs[k++]];
    while (k < hs.length && hs[k].a0 <= g1) {
      g1 = Math.max(g1, hs[k].a1);
      group.push(hs[k++]);
    }
    out.push(...B.slice(pos, g0));
    const region = (side: number) => {
      const own = group.filter((h) => h.side === side);
      const d = own.reduce((s, h) => s + (h.b1 - h.b0) - (h.a1 - h.a0), 0);
      const lines = side === 0 ? O : T;
      const r = lines.slice(g0 + delta[side], g1 + delta[side] + d);
      delta[side] += d;
      return { r, touched: own.length > 0 };
    };
    const o = region(0);
    const t = region(1);
    if (!t.touched) out.push(...o.r);
    else if (!o.touched) out.push(...t.r);
    else if (o.r.join("\n") === t.r.join("\n")) out.push(...o.r);
    else {
      conflicts++;
      out.push(MARK_OURS, ...o.r, MARK_SEP, ...t.r, MARK_THEIRS);
    }
    pos = g1;
  }
  out.push(...B.slice(pos));
  return { text: out.join("\n"), conflicts };
}

/** The first line (0-based) holding a conflict marker this merge writes, or -1. */
export function firstConflict(text: string): number {
  return text.split("\n").findIndex((l) => l === MARK_OURS);
}

/** A conflict block a reload left: its lines (0-based, `end` is the `>>>>>>>` line) and both sides. */
export interface ConflictBlock {
  start: number;
  end: number;
  ours: string[];
  theirs: string[];
}

/** The conflict block holding `line` (0-based), or the next one after it; null when none. */
export function conflictAt(text: string, line: number): ConflictBlock | null {
  const lines = text.split("\n");
  const blocks: ConflictBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== MARK_OURS) continue;
    const sep = lines.indexOf(MARK_SEP, i + 1);
    const end = sep < 0 ? -1 : lines.indexOf(MARK_THEIRS, sep + 1);
    if (end < 0) break;
    blocks.push({ start: i, end, ours: lines.slice(i + 1, sep), theirs: lines.slice(sep + 1, end) });
    i = end;
  }
  return blocks.find((b) => line >= b.start && line <= b.end) ?? blocks.find((b) => b.start > line) ?? null;
}

/** The text with one conflict block replaced by your side, the server's, or both (yours first). */
export function pickSide(text: string, b: ConflictBlock, side: "ours" | "theirs" | "both"): string {
  const lines = text.split("\n");
  const keep = side === "ours" ? b.ours : side === "theirs" ? b.theirs : [...b.ours, ...b.theirs];
  lines.splice(b.start, b.end - b.start + 1, ...keep);
  return lines.join("\n");
}
