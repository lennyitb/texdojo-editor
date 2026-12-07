// Word checks on top of SyncTeX.
//
// SyncTeX has no reliable column, so after picking a line we look for the clicked word
// (with its neighbours from the PDF text layer) in the source around that line. When it is
// found we land on the exact word; when it is not (math, TikZ), the SyncTeX line stands.

export interface SourceToken {
  norm: string;
  line: number; // 1-based
  col: number; // 0-based UTF-16 offset in the line
  len: number;
}

export interface WordContext {
  /** Words before the clicked word, nearest last. */
  before: string[];
  word: string;
  /** Words after the clicked word. */
  after: string[];
}

export interface WordHit {
  line: number;
  col: number;
  len: number;
  /** Matched context words, including the clicked word. */
  score: number;
  /** True when the clicked word and at least one neighbour matched. */
  confident: boolean;
}

export function norm(w: string): string {
  return w
    .normalize("NFKD")
    .toLowerCase()
    .replace(/ﬁ/g, "fi")
    .replace(/ﬂ/g, "fl")
    .replace(/ﬀ/g, "ff")
    .replace(/[^a-z0-9]/g, "");
}

/** Tokenizes TeX source into words with positions, skipping comments and command names. */
export function tokenizeSource(lines: string[], from = 1, to = lines.length): SourceToken[] {
  const out: SourceToken[] = [];
  for (let i = Math.max(1, from); i <= Math.min(lines.length, to); i++) {
    const raw = lines[i - 1];
    const code = stripComment(raw);
    const re = /\\[A-Za-z@]+\*?|[A-Za-z0-9À-ɏ]+(?:['’][A-Za-z]+)?/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(code))) {
      if (m[0][0] === "\\") continue;
      const n = norm(m[0]);
      if (n.length) out.push({ norm: n, line: i, col: m.index, len: m[0].length });
    }
  }
  return out;
}

export function stripComment(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") {
      i++;
      continue;
    }
    if (line[i] === "%") return line.slice(0, i);
  }
  return line;
}

function same(a: string, b: string): boolean {
  if (a === b) return true;
  // Hyphenation at a line break leaves a prefix in the PDF text layer.
  if (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) return true;
  return false;
}

/**
 * Finds the clicked word near `line`. Searches `window` lines either side first and the whole
 * file second; ties go to the candidate nearest the SyncTeX line.
 */
export function refineWithWords(lines: string[], line: number, ctx: WordContext, window = 15): WordHit | null {
  const word = norm(ctx.word);
  if (!word) return null;
  const before = ctx.before.map(norm).filter(Boolean);
  const after = ctx.after.map(norm).filter(Boolean);

  const near = best(tokenizeSource(lines, line - window, line + window));
  if (near && near.confident) return near;
  const all = best(tokenizeSource(lines));
  if (all && all.confident && (!near || all.score > near.score)) return all;
  return near;

  function best(toks: SourceToken[]): WordHit | null {
    let top: WordHit | null = null;
    let topDist = Infinity;
    for (let i = 0; i < toks.length; i++) {
      if (!same(toks[i].norm, word)) continue;
      let score = 1;
      for (let k = 1; k <= before.length; k++) {
        const t = toks[i - k];
        if (t && same(t.norm, before[before.length - k])) score++;
        else break;
      }
      for (let k = 1; k <= after.length; k++) {
        const t = toks[i + k];
        if (t && same(t.norm, after[k - 1])) score++;
        else break;
      }
      const dist = Math.abs(toks[i].line - line);
      if (!top || score > top.score || (score === top.score && dist < topDist)) {
        // Moving far from the SyncTeX line needs more evidence than confirming it.
        const confident: boolean = score >= 3 || (score === 2 && dist <= 2);
        top = { line: toks[i].line, col: toks[i].col, len: toks[i].len, score, confident };
        topDist = dist;
      }
    }
    return top;
  }
}

/** A run of text from the PDF text layer, in PDF points (top-left origin). */
export interface TextRun {
  str: string;
  x: number;
  y: number; // top
  w: number;
  h: number;
}

export interface PdfWord {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  run: number;
}

/** Splits text runs into words, spreading each run's width by character count. */
export function runsToWords(runs: TextRun[]): PdfWord[] {
  const out: PdfWord[] = [];
  runs.forEach((r, ri) => {
    const n = r.str.length;
    if (!n) return;
    const cw = r.w / n;
    const re = /\S+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(r.str))) {
      out.push({ text: m[0], x: r.x + m.index * cw, y: r.y, w: m[0].length * cw, h: r.h, run: ri });
    }
  });
  return out;
}

/** The word under (x, y) and up to `k` neighbours on each side, in reading order. */
export function contextAt(words: PdfWord[], x: number, y: number, k = 3): WordContext | null {
  let idx = -1;
  let bestD = Infinity;
  words.forEach((w, i) => {
    const dx = x < w.x ? w.x - x : x > w.x + w.w ? x - (w.x + w.w) : 0;
    const dy = y < w.y ? w.y - y : y > w.y + w.h ? y - (w.y + w.h) : 0;
    const d = dx + dy * 4;
    if (d < bestD) {
      bestD = d;
      idx = i;
    }
  });
  if (idx < 0 || bestD > 12) return null;
  return {
    before: words.slice(Math.max(0, idx - k), idx).map((w) => w.text),
    word: words[idx].text,
    after: words.slice(idx + 1, idx + 1 + k).map((w) => w.text),
  };
}

/**
 * Forward, word level: inside the rect SyncTeX gave, find the source word at the cursor
 * (with its neighbours) among the PDF words. Returns the word's box or null.
 */
export function locateWord(words: PdfWord[], rect: { x: number; y: number; w: number; h: number }, ctx: WordContext): PdfWord | null {
  const target = norm(ctx.word);
  if (!target) return null;
  const pad = 4;
  const inRect = (w: PdfWord) =>
    w.x + w.w >= rect.x - pad && w.x <= rect.x + rect.w + pad && w.y + w.h >= rect.y - pad && w.y <= rect.y + rect.h + pad;
  let best: PdfWord | null = null;
  let bestScore = 0;
  words.forEach((w, i) => {
    if (!same(norm(w.text), target)) return;
    let score = inRect(w) ? 2 : 0;
    for (let k = 1; k <= ctx.before.length; k++) {
      const o = words[i - k];
      if (o && same(norm(o.text), norm(ctx.before[ctx.before.length - k]))) score++;
      else break;
    }
    for (let k = 1; k <= ctx.after.length; k++) {
      const o = words[i + k];
      if (o && same(norm(o.text), norm(ctx.after[k - 1]))) score++;
      else break;
    }
    if (score > bestScore) {
      bestScore = score;
      best = w;
    }
  });
  return bestScore >= 2 ? best : null;
}

/** The source word at a cursor position with neighbours, for word-level forward search. */
export function sourceContextAt(lines: string[], line: number, col: number, k = 3): WordContext | null {
  const toks = tokenizeSource(lines, line - 3, line + 3);
  let idx = toks.findIndex((t) => t.line === line && t.col <= col && col <= t.col + t.len);
  if (idx < 0) idx = toks.findIndex((t) => t.line === line && t.col >= col);
  if (idx < 0) idx = toks.findIndex((t) => t.line === line);
  if (idx < 0) return null;
  return {
    before: toks.slice(Math.max(0, idx - k), idx).map((t) => t.norm),
    word: toks[idx].norm,
    after: toks.slice(idx + 1, idx + 1 + k).map((t) => t.norm),
  };
}
