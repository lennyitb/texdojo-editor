// surround: ys{motion}{target}, yss, ds{target}, cs{old}{new}, S{target} in visual.
// Targets follow vim-surround: ( { [ add inner spaces, ) } ] b B r a > do not, t/< ask for a
// tag, f for a function. LaTeX additions: e asks for an environment, c for a command.

import type { Range, VimEngine } from "../engine.js";
import { allText, fromOffset, toOffset } from "../core.js";
import { findCommand, findEnvironment, findMath, type Span } from "./latex.js";
import type { Pos } from "../types.js";

const PROMPT = new Set(["t", "<", "T", "e", "c", "f", "F"]);

/** Arg spec for one target: a char, or a prompt char followed by text and <CR>. */
function targetDone(a: string[], from = 0): boolean | null {
  if (a.length <= from) return false;
  const t = a[from];
  if (t === "<Esc>") return null;
  if (!PROMPT.has(t)) return true;
  const last = a[a.length - 1];
  if (a.length > from + 1 && (last === "<CR>" || last === "<Esc>")) return true;
  if (a.length > from + 1 && (t === "<" || t === "t" || t === "T") && last === ">") return true;
  return false;
}

function promptText(keys: string[]): string | null {
  let out = "";
  for (const k of keys) {
    if (k === "<Esc>") return null;
    if (k === "<CR>") break;
    if (k === "<BS>") out = out.slice(0, -1);
    else if (k.length === 1) out += k;
  }
  return out;
}

/** Left and right delimiters for a target. */
export function wrapFor(target: string, typed: string): [string, string] | null {
  switch (target) {
    case "(":
      return ["( ", " )"];
    case ")":
    case "b":
      return ["(", ")"];
    case "{":
      return ["{ ", " }"];
    case "}":
    case "B":
      return ["{", "}"];
    case "[":
      return ["[ ", " ]"];
    case "]":
    case "r":
      return ["[", "]"];
    case ">":
    case "a":
      return ["<", ">"];
    case "t":
    case "<":
    case "T": {
      const name = typed.replace(/>$/, "");
      if (!name) return null;
      const tag = name.split(/\s/)[0];
      return [`<${name}>`, `</${tag}>`];
    }
    case "e":
      return typed ? [`\\begin{${typed}}`, `\\end{${typed}}`] : null;
    case "c":
      return typed ? [`\\${typed.replace(/^\\/, "")}{`, "}"] : null;
    case "f":
      return typed ? [`${typed}(`, ")"] : null;
    case "F":
      return typed ? [`${typed}( `, " )"] : null;
    default:
      if (target.length === 1 && !/[A-Za-z0-9\s]/.test(target)) return [target, target];
      return null;
  }
}

export function installSurround(e: VimEngine) {
  const showPrompt = (label: string) => (e2: VimEngine, args: string[]) => {
    const i = args.findIndex((k) => PROMPT.has(k));
    if (i >= 0 && args.length > i) {
      const what = args[i] === "e" ? "\\begin{" : args[i] === "c" ? "\\" : args[i] === "f" || args[i] === "F" ? "function: " : "<";
      e2.setMessage(`${label}${what}${promptText(args.slice(i + 1)) ?? ""}`);
    }
  };

  // ys{motion}{target} and yss
  e.defineOperator(
    "ys",
    (e2, r, c) => {
      const t = c.args[0];
      const w = wrapFor(t, promptText(c.args.slice(1)) ?? "");
      if (!w) return;
      return wrap(e2, r, w, c.visualMode === "visual-line" || (r.linewise && !r.doubled), !!r.doubled);
    },
    { visual: false, lineKeys: ["yss"], argsAfterMotion: (a) => targetDone(a) !== false, onArgs: showPrompt("surround: ") },
  );
  e.defineOperator(
    "S",
    (e2, r, c) => {
      const t = c.args[0];
      const w = wrapFor(t, promptText(c.args.slice(1)) ?? "");
      if (!w) return;
      if (r.block) {
        for (let l = r.from.line; l <= r.to.line; l++) {
          const len = e2.doc.len(l);
          const right = r.block.right === Infinity ? len : Math.min(len, r.block.right);
          if (r.block.left >= len) continue;
          e2.replace(w[1], { line: l, ch: right });
          e2.replace(w[0], { line: l, ch: r.block.left });
        }
        return { line: r.from.line, ch: r.block.left };
      }
      return wrap(e2, r, w, c.visualMode === "visual-line", false);
    },
    { argsAfterMotion: (a) => targetDone(a) !== false, onArgs: showPrompt("surround: ") },
  );
  // S is only the visual one; normal S stays "change line"
  e.normal.delete("S");
  e.defineAction("S", (e2, c) => e2.noremapRun((c.reg ? `"${c.reg}` : "") + (c.hasCount ? c.count : "") + "cc"));

  e.defineAction(
    "ds",
    (e2, c) => {
      const s = findSurround(e2, c.args[0], c.count);
      if (!s) return;
      deleteSurround(e2, s, c.args[0]);
    },
    { change: true, args: 1 },
  );
  e.defineAction(
    "cs",
    (e2, c) => {
      const s = findSurround(e2, c.args[0], 1);
      if (!s) return;
      const w = wrapFor(c.args[1], promptText(c.args.slice(2)) ?? "");
      if (!w) return;
      changeSurround(e2, s, c.args[0], w);
    },
    { change: true, args: (a) => (a[0] === "<Esc>" ? true : targetDone(a, 1) !== false), onArgs: showPrompt("change surround: ") },
  );
}

function wrap(e: VimEngine, r: Range, [left, right]: [string, string], ownLines: boolean, wholeLine: boolean): Pos {
  if (wholeLine) {
    // yss: the line without its leading and trailing blanks
    const l = r.from.line;
    const s = e.doc.line(l);
    const a = /^\s*/.exec(s)![0].length;
    const b = s.replace(/\s+$/, "").length;
    e.replace(right, { line: l, ch: b });
    e.replace(left, { line: l, ch: a });
    return { line: l, ch: a };
  }
  if (ownLines) {
    const a = r.from.line;
    const b = r.linewise ? r.to.line : r.to.ch === 0 ? r.to.line - 1 : r.to.line;
    const indent = /^\s*/.exec(e.doc.line(a))![0];
    e.replace("\n" + indent + right.trim(), { line: b, ch: e.doc.len(b) });
    e.replace(indent + left.trim() + "\n", { line: a, ch: 0 });
    return { line: a, ch: indent.length };
  }
  let to = r.to;
  // a charwise range ending at a line break: keep the break outside
  if (to.ch === 0 && to.line > r.from.line) to = { line: to.line - 1, ch: e.doc.len(to.line - 1) };
  // trailing white space stays outside the surround (ysaw)
  const sel = e.doc.text(r.from, to);
  const trail = /\s*$/.exec(sel)![0].length;
  if (trail && trail < sel.length && to.line === r.from.line) to = { line: to.line, ch: to.ch - trail };
  e.replace(right, to);
  e.replace(left, r.from);
  return r.from;
}

function bracketSpan(text: string, off: number, open: string, close: string, count: number): Span | null {
  let start = -1;
  if (text[off] === open) start = off;
  else {
    let depth = 0;
    let i = text[off] === close ? off - 1 : off - 1;
    if (text[off] === close) {
      // the pair this close belongs to
      depth = 0;
    }
    for (; i >= 0; i--) {
      if (text[i] === close) depth++;
      else if (text[i] === open) {
        if (depth === 0) {
          start = i;
          break;
        }
        depth--;
      }
    }
  }
  for (let k = 1; start >= 0 && k < count; k++) {
    let depth = 0;
    let i = start - 1;
    start = -1;
    for (; i >= 0; i--) {
      if (text[i] === close) depth++;
      else if (text[i] === open) {
        if (depth === 0) {
          start = i;
          break;
        }
        depth--;
      }
    }
  }
  if (start < 0) return null;
  let depth = 0;
  for (let j = start; j < text.length; j++) {
    if (text[j] === open) depth++;
    else if (text[j] === close) {
      depth--;
      if (depth === 0) return { open: [start, start + 1], close: [j, j + 1] };
    }
  }
  return null;
}

function quoteSpan(e: VimEngine, q: string): Span | null {
  const l = e.cursor.line;
  const line = e.doc.line(l);
  const ch = e.cursor.ch;
  const idx: number[] = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") {
      i++;
      continue;
    }
    if (line[i] === q) idx.push(i);
  }
  let a = -1;
  let b = -1;
  for (let k = 0; k + 1 < idx.length; k += 2) {
    if (idx[k] <= ch && ch <= idx[k + 1]) {
      a = idx[k];
      b = idx[k + 1];
    }
  }
  if (a < 0) {
    // same-char delimiters that are not quotes: nearest pair around the cursor
    const left = line.lastIndexOf(q, ch);
    const right = line.indexOf(q, left === ch ? ch + 1 : ch);
    if (left < 0 || right < 0 || right === left) return null;
    a = left;
    b = right;
  }
  const base = toOffset(e, { line: l, ch: 0 });
  return { open: [base + a, base + a + 1], close: [base + b, base + b + 1] };
}

function tagSpan(text: string, off: number, count: number): Span | null {
  const re = /<(\/?)([A-Za-z][\w:-]*)[^>]*?(\/?)>/g;
  const stack: { name: string; start: number; end: number }[] = [];
  const pairs: Span[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[3]) continue;
    if (!m[1]) stack.push({ name: m[2], start: m.index, end: m.index + m[0].length });
    else
      for (let k = stack.length - 1; k >= 0; k--)
        if (stack[k].name === m[2]) {
          const o = stack[k];
          stack.length = k;
          pairs.push({ open: [o.start, o.end], close: [m.index, m.index + m[0].length] });
          break;
        }
  }
  return pairs.filter((p) => p.open[0] <= off && off < p.close[1]).sort((a, b) => b.open[0] - a.open[0])[count - 1] ?? null;
}

export function findSurround(e: VimEngine, target: string, count: number): Span | null {
  const text = allText(e);
  const off = toOffset(e, e.cursor);
  switch (target) {
    case "(":
    case ")":
    case "b":
      return bracketSpan(text, off, "(", ")", count);
    case "{":
    case "}":
    case "B":
      return bracketSpan(text, off, "{", "}", count);
    case "[":
    case "]":
    case "r":
      return bracketSpan(text, off, "[", "]", count);
    case "<":
    case ">":
    case "a":
      return bracketSpan(text, off, "<", ">", count);
    case "t":
      return tagSpan(text, off, count);
    case "e":
      return findEnvironment(text, off, count);
    case "c":
      return findCommand(text, off, count);
    case "$": {
      const m = findMath(text, off);
      if (m) return m;
      return quoteSpan(e, "$");
    }
    default:
      if (target.length === 1 && !/[A-Za-z0-9\s]/.test(target)) return quoteSpan(e, target);
      return null;
  }
}

function linesOnly(e: VimEngine, a: number, b: number): boolean {
  const s = fromOffset(e, a);
  const t = fromOffset(e, b);
  return s.line === t.line && /^\s*$/.test(e.doc.line(s.line).slice(0, s.ch)) && /^\s*$/.test(e.doc.line(t.line).slice(t.ch));
}

function deleteSurround(e: VimEngine, s: Span, target: string) {
  const text = allText(e);
  let [oa, ob] = s.open;
  let [ca, cb] = s.close;
  // ( { [ also remove the white space inside
  if (target === "(" || target === "{" || target === "[") {
    while (ob < ca && (text[ob] === " " || text[ob] === "\t")) ob++;
    while (ca > ob && (text[ca - 1] === " " || text[ca - 1] === "\t")) ca--;
  }
  // \begin{x} and \end{x} alone on their lines: remove the lines
  if (target === "e" && linesOnly(e, s.open[0], s.open[1]) && linesOnly(e, s.close[0], s.close[1])) {
    const cl = fromOffset(e, s.close[0]).line;
    const ol = fromOffset(e, s.open[0]).line;
    e.deleteRange({ from: { line: cl, ch: 0 }, to: { line: cl, ch: 0 }, linewise: true });
    e.deleteRange({ from: { line: ol, ch: 0 }, to: { line: ol, ch: 0 }, linewise: true });
    e.setCursor({ line: ol, ch: e.doc.firstNonBlank(ol) });
    return;
  }
  const start = fromOffset(e, oa);
  e.replace("", fromOffset(e, ca), fromOffset(e, cb));
  e.replace("", start, fromOffset(e, ob));
  e.setCursor(start);
}

function changeSurround(e: VimEngine, s: Span, target: string, [left, right]: [string, string]) {
  const text = allText(e);
  let [oa, ob] = s.open;
  let [ca, cb] = s.close;
  if (target === "(" || target === "{" || target === "[") {
    while (ob < ca && (text[ob] === " " || text[ob] === "\t")) ob++;
    while (ca > ob && (text[ca - 1] === " " || text[ca - 1] === "\t")) ca--;
  }
  const start = fromOffset(e, oa);
  e.replace(right, fromOffset(e, ca), fromOffset(e, cb));
  e.replace(left, start, fromOffset(e, ob));
  e.setCursor(start);
}
