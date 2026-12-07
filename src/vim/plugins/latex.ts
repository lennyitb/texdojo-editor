// LaTeX structure finders shared by the text objects (ie/ae, ic/ac, i$/a$) and surround.

import type { MotionCtx, Range, VimEngine } from "../engine.js";
import { allText, fromOffset, toOffset } from "../core.js";
import type { Pos } from "../types.js";

export interface Span {
  /** Offsets into the whole text, end exclusive. */
  open: [number, number];
  close: [number, number];
  name?: string;
}

/** Strips comments to spaces so offsets stay the same. */
function blankComments(text: string): string {
  return text.replace(/(^|[^\\])(%[^\n]*)/g, (_m, pre, c) => pre + " ".repeat(c.length));
}

/** Enclosing \begin{X}...\end{X} around offset, count levels out. */
export function findEnvironment(text: string, off: number, count = 1): Span | null {
  const src = blankComments(text);
  const re = /\\(begin|end)\{([^}]*)\}/g;
  const stack: { name: string; start: number; end: number }[] = [];
  const pairs: Span[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (m[1] === "begin") stack.push({ name: m[2], start: m.index, end: m.index + m[0].length });
    else {
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].name === m[2]) {
          const o = stack[k];
          stack.length = k;
          pairs.push({ open: [o.start, o.end], close: [m.index, m.index + m[0].length], name: o.name });
          break;
        }
      }
    }
  }
  const around = pairs.filter((p) => p.open[0] <= off && off < p.close[1]).sort((a, b) => b.open[0] - a.open[0]);
  return around[count - 1] ?? null;
}

/** Enclosing \command[...]{...} around offset: open = "\cmd[..]{", close = "}". */
export function findCommand(text: string, off: number, count = 1): Span | null {
  const src = blankComments(text);
  // cursor on the command name itself: move into its first brace group
  const nameAt = /\\[A-Za-z@]+\*?(\[[^\]]*\])?\{/g;
  let m: RegExpExecArray | null;
  while ((m = nameAt.exec(src))) {
    if (m.index <= off && off < m.index + m[0].length) {
      off = m.index + m[0].length;
      break;
    }
    if (m.index > off) break;
  }
  let found = 0;
  let depth = 0;
  for (let i = off - 1; i >= 0; i--) {
    const c = src[i];
    if (c === "}" && src[i - 1] !== "\\") depth++;
    else if (c === "{" && src[i - 1] !== "\\") {
      if (depth > 0) {
        depth--;
        continue;
      }
      // is it a command's argument?
      const before = src.slice(0, i);
      const cm = /\\([A-Za-z@]+\*?)((?:\[[^\]]*\]|\{[^{}]*\})*)$/.exec(before);
      if (!cm) continue;
      found++;
      if (found < count) continue;
      const close = matchBrace(src, i);
      if (close < 0) return null;
      return { open: [cm.index, i + 1], close: [close, close + 1], name: cm[1] };
    }
  }
  return null;
}

function matchBrace(src: string, i: number): number {
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "\\") {
      j++;
      continue;
    }
    if (src[j] === "{") depth++;
    else if (src[j] === "}") {
      depth--;
      if (depth === 0) return j;
    }
  }
  return -1;
}

/** Inline or display math around offset: $..$, $$..$$, \(..\), \[..\]. */
export function findMath(text: string, off: number): Span | null {
  const src = blankComments(text);
  const re = /\$\$|\$|\\\(|\\\)|\\\[|\\\]/g;
  const spans: Span[] = [];
  let openTok: { tok: string; start: number; end: number } | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (m.index > 0 && src[m.index - 1] === "\\" && m[0][0] === "$") continue;
    const tok = m[0];
    if (!openTok) {
      if (tok === "$" || tok === "$$" || tok === "\\(" || tok === "\\[") openTok = { tok, start: m.index, end: m.index + tok.length };
      continue;
    }
    const closes = openTok.tok === "\\(" ? "\\)" : openTok.tok === "\\[" ? "\\]" : openTok.tok;
    if (tok === closes) {
      spans.push({ open: [openTok.start, openTok.end], close: [m.index, m.index + tok.length] });
      openTok = null;
    }
  }
  return spans.find((s) => s.open[0] <= off && off < s.close[1]) ?? null;
}

/** A Span to a text-object Range; linewise when both delimiters sit on their own lines. */
export function spanToRange(e: VimEngine, s: Span, inner: boolean, allowLinewise = true): Range {
  const a = fromOffset(e, inner ? s.open[1] : s.open[0]);
  const b = fromOffset(e, inner ? s.close[0] : s.close[1]);
  if (allowLinewise) {
    const openPos = fromOffset(e, s.open[0]);
    const openEnd = fromOffset(e, s.open[1]);
    const closePos = fromOffset(e, s.close[0]);
    const closeEnd = fromOffset(e, s.close[1]);
    const onOwnLine = (p: Pos, q: Pos) => /^\s*$/.test(e.doc.line(p.line).slice(0, p.ch)) && /^\s*$/.test(e.doc.line(q.line).slice(q.ch)) && p.line === q.line;
    // \begin{x}[opt] followed by nothing on its line, \end{x} alone on its line
    if (onOwnLine(openPos, openEnd) && onOwnLine(closePos, closeEnd)) {
      if (inner) {
        if (closePos.line - openPos.line < 2) return { from: a, to: b, linewise: false };
        return { from: { line: openPos.line + 1, ch: 0 }, to: { line: closePos.line - 1, ch: 0 }, linewise: true };
      }
      return { from: { line: openPos.line, ch: 0 }, to: { line: closePos.line, ch: 0 }, linewise: true };
    }
  }
  return { from: a, to: b, linewise: false };
}

export function installLatexObjects(e: VimEngine) {
  const env = (c: MotionCtx & { inner: boolean }) => {
    const text = allText(e);
    const s = findEnvironment(text, toOffset(e, e.cursor), c.count);
    if (!s) return null;
    // ie skips an optional [..] argument right after \begin{x}
    if (c.inner) {
      const after = text.slice(s.open[1]);
      const opt = /^\[[^\]\n]*\]/.exec(after);
      if (opt) s.open = [s.open[0], s.open[1] + opt[0].length];
    }
    return spanToRange(e, s, c.inner);
  };
  e.defineTextObject("ie", env);
  e.defineTextObject("ae", env);
  const cmd = (c: MotionCtx & { inner: boolean }) => {
    const s = findCommand(allText(e), toOffset(e, e.cursor), c.count);
    return s ? spanToRange(e, s, c.inner, false) : null;
  };
  e.defineTextObject("ic", cmd);
  e.defineTextObject("ac", cmd);
  const math = (c: MotionCtx & { inner: boolean }) => {
    const s = findMath(allText(e), toOffset(e, e.cursor));
    return s ? spanToRange(e, s, c.inner, false) : null;
  };
  e.defineTextObject("i$", math);
  e.defineTextObject("a$", math);
}
