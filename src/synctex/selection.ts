// Text selected in the PDF preview: clean text for the clipboard, and the pieces that map a
// selection back to a range in the source.
//
// Each end of a selection is mapped on its own, the same way a ⌘-click is: SyncTeX gives the
// line, then the word and its neighbours are found in the source for the column. A check of
// the words in between catches one end landing on the wrong copy of a phrase.

import { norm, tokenizeSource, type PdfWord, type WordContext } from "./words.js";

/** A piece of selected text and its box on the page as shown, in points (top-left origin). */
export interface SelRun {
  text: string;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

const LIGATURES: Record<string, string> = { "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st" };

/** Expands typographic ligatures, drops soft hyphens and normalizes to NFC. */
export function plainText(s: string): string {
  return s
    .replace(/[ﬀ-ﬆ]/g, (c) => LIGATURES[c] ?? c)
    .replace(/­/g, "")
    .normalize("NFC");
}

interface Line {
  page: number;
  text: string;
  left: number;
  right: number;
  /** Vertical centre. */
  mid: number;
  h: number;
}

/** Groups runs, in reading order, into the lines they sit on. */
function toLines(runs: SelRun[]): Line[] {
  const lines: Line[] = [];
  for (const r of runs) {
    const t = plainText(r.text);
    if (!t) continue;
    const mid = r.y + r.h / 2;
    const cur = lines[lines.length - 1];
    if (cur && cur.page === r.page && Math.abs(mid - cur.mid) < Math.max(cur.h, r.h) * 0.5) {
      // same line: a space where the runs don't touch and neither brings one
      const gap = r.x - cur.right;
      if (gap > Math.min(cur.h, r.h) * 0.12 && !/\s$/.test(cur.text) && !/^\s/.test(t)) cur.text += " ";
      cur.text += t;
      cur.right = Math.max(cur.right, r.x + r.w);
      cur.left = Math.min(cur.left, r.x);
      continue;
    }
    lines.push({ page: r.page, text: t, left: r.x, right: r.x + r.w, mid, h: r.h });
  }
  for (const l of lines) l.text = l.text.replace(/\s+/g, " ").trim();
  return lines.filter((l) => l.text);
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
}

/**
 * The selection as text to paste: lines of a paragraph joined with spaces, words hyphenated at
 * a line end put back together, paragraphs separated by a blank line, ligatures expanded.
 * `keepHyphen("well", "known")` says whether "well-known" is a real hyphen (it is in the source).
 */
export function copyText(runs: SelRun[], keepHyphen: (a: string, b: string) => boolean = () => false): string {
  const lines = toLines(runs);
  if (!lines.length) return "";
  // line spacing on each page, and how far right a full line reaches
  const steps: number[] = [];
  const rightOf = new Map<number, number>();
  lines.forEach((l, i) => {
    const p = lines[i - 1];
    if (p && p.page === l.page && l.mid > p.mid) steps.push(l.mid - p.mid);
    rightOf.set(l.page, Math.max(rightOf.get(l.page) ?? 0, l.right));
  });
  const step = median(steps);
  let out = lines[0].text;
  for (let i = 1; i < lines.length; i++) {
    const p = lines[i - 1];
    const l = lines[i];
    let para = false;
    if (p.page === l.page) {
      const gap = l.mid - p.mid;
      if (step > 0 && gap > step * 1.45) para = true;
      // a line that stops well short of the others ends its paragraph
      else if (steps.length >= 1 && p.right < (rightOf.get(p.page) ?? p.right) - p.h * 2.5) para = true;
      // a new column or a line above: not the same paragraph
      else if (gap < 0 || l.left > p.right) para = true;
    }
    if (para) {
      out += "\n\n" + l.text;
      continue;
    }
    const m = /([A-Za-zÀ-ɏ]+)-$/.exec(out);
    const n = /^([a-zà-ɏ][A-Za-zÀ-ɏ]*)/.exec(l.text);
    if (m && n) {
      out = keepHyphen(m[1], n[1]) ? out + l.text : out.slice(0, -1) + l.text;
      continue;
    }
    out += " " + l.text;
  }
  return out;
}

/**
 * The word at `i` with up to `k` neighbours each side, as a ⌘-click uses them. Words split by
 * hyphenation at a line end ("Ref-", "erence") are put back together, since the source has them
 * whole.
 */
export function endContext(words: PdfWord[], i: number, k = 3): WordContext {
  const merged: string[] = [];
  let at = 0;
  for (let j = 0; j < words.length; j++) {
    const t = words[j].text;
    const next = words[j + 1]?.text;
    if (next && /\p{L}-$/u.test(t) && /^\p{Ll}/u.test(next)) {
      if (j === i || j + 1 === i) at = merged.length;
      merged.push(t.slice(0, -1) + next);
      j++;
      continue;
    }
    if (j === i) at = merged.length;
    merged.push(t);
  }
  return {
    before: merged.slice(Math.max(0, at - k), at),
    word: merged[at],
    after: merged.slice(at + 1, at + 1 + k),
  };
}

/** A box on the page as shown. */
export interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The word at one end of a selection, from where its caret sits on the page as shown: its
 * index and how many characters of it lie before the caret. `boxes[i]` is words[i] as shown.
 * A caret in a gap belongs to the next word for a start and to the previous one for an end.
 */
export function wordAtCaret(words: PdfWord[], boxes: ViewBox[], x: number, y: number, side: "start" | "end"): { idx: number; offset: number } | null {
  const onLine: number[] = [];
  boxes.forEach((b, i) => {
    if (y >= b.y - b.h * 0.15 && y <= b.y + b.h * 1.15) onLine.push(i);
  });
  const charsBefore = (i: number) => {
    const b = boxes[i];
    const n = words[i].text.length;
    return Math.max(0, Math.min(n, Math.round(((x - b.x) / Math.max(b.w, 1e-6)) * n)));
  };
  if (onLine.length) {
    const inside = onLine.find((i) => x >= boxes[i].x && x <= boxes[i].x + boxes[i].w);
    if (inside !== undefined) return { idx: inside, offset: charsBefore(inside) };
    if (side === "start") {
      const next = onLine.filter((i) => boxes[i].x >= x).sort((a, b) => boxes[a].x - boxes[b].x)[0];
      if (next !== undefined) return { idx: next, offset: 0 };
      const last = onLine.sort((a, b) => boxes[b].x - boxes[a].x)[0];
      return last + 1 < words.length ? { idx: last + 1, offset: 0 } : { idx: last, offset: words[last].text.length };
    }
    const prev = onLine.filter((i) => boxes[i].x + boxes[i].w <= x).sort((a, b) => boxes[b].x - boxes[a].x)[0];
    if (prev !== undefined) return { idx: prev, offset: words[prev].text.length };
    const first = onLine.sort((a, b) => boxes[a].x - boxes[b].x)[0];
    return first > 0 ? { idx: first - 1, offset: words[first - 1].text.length } : { idx: first, offset: 0 };
  }
  // off any line: the nearest word
  let best = -1;
  let bd = Infinity;
  boxes.forEach((b, i) => {
    const dx = x < b.x ? b.x - x : x > b.x + b.w ? x - (b.x + b.w) : 0;
    const dy = y < b.y ? b.y - y : y > b.y + b.h ? y - (b.y + b.h) : 0;
    const d = dx + dy * 4;
    if (d < bd) {
      bd = d;
      best = i;
    }
  });
  if (best < 0 || bd > 24) return null;
  return { idx: best, offset: side === "start" ? 0 : words[best].text.length };
}

export interface SrcPos {
  /** 1-based. */
  line: number;
  /** 0-based. */
  col: number;
}

/**
 * The source column where a selection end falls inside a matched word. The PDF word can carry
 * punctuation the source token leaves out ("(word," against `word`): characters before the
 * token are taken only when the source has them too.
 */
export function endColumn(lines: string[], tok: { line: number; col: number; len: number }, pdfWord: string, offset: number, side: "start" | "end"): number {
  const src = lines[tok.line - 1] ?? "";
  const lead = pdfWord.length - pdfWord.replace(/^[^\p{L}\p{N}]+/u, "").length;
  const trail = pdfWord.length - pdfWord.replace(/[^\p{L}\p{N}]+$/u, "").length;
  const core = pdfWord.length - lead - trail;
  if (side === "start") {
    if (offset <= lead) {
      // take leading punctuation the source has right before the token
      let c = tok.col;
      for (let k = lead - 1; k >= offset && c > 0 && src[c - 1] === pdfWord[k]; k--) c--;
      return c;
    }
    return tok.col + Math.min(tok.len, offset - lead);
  }
  // end: an exclusive column
  if (offset >= lead + core) {
    let c = tok.col + tok.len;
    for (let k = lead + core; k < offset && src[c] === pdfWord[k]; k++) c++;
    return c;
  }
  return tok.col + Math.max(1, Math.min(tok.len, offset - lead));
}

/**
 * How much of the selected PDF text the source between two positions accounts for: the
 * longest common run of letters and digits (in order) over those of the PDF text, 0 to 1.
 * Comparing characters, not words, lets "R8" match `R_{8}` and "de- tector" match `detector`.
 * Very short and very long selections are not checked (1).
 */
export function agreement(lines: string[], from: SrcPos, to: SrcPos, pdfText: string): number {
  const pdf = plainText(pdfText).split(/\s+/).map(norm).join("");
  if (pdf.length < 4) return 1;
  const part = lines.slice(from.line - 1, to.line);
  if (!part.length) return 0;
  if (part.length === 1) part[0] = part[0].slice(from.col, to.col);
  else {
    part[0] = part[0].slice(from.col);
    part[part.length - 1] = part[part.length - 1].slice(0, to.col);
  }
  const src = tokenizeSource(part)
    .map((t) => t.norm)
    .join("");
  if (!src.length) return 0;
  if (pdf.length * src.length > 9_000_000) return 1;
  let prev = new Uint16Array(src.length + 1);
  for (let i = 1; i <= pdf.length; i++) {
    const cur = new Uint16Array(src.length + 1);
    for (let j = 1; j <= src.length; j++) cur[j] = pdf[i - 1] === src[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return prev[src.length] / pdf.length;
}
