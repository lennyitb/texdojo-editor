// Core Vim commands: motions, text objects, operators, normal/visual commands, insert keys.

import type { MotionCtx, MotionResult, Range, VimEngine } from "./engine.js";
import { escapeRe } from "./regex.js";
import { cmpPos, maxPos, minPos, type Pos } from "./types.js";

const P = (line: number, ch: number): Pos => ({ line, ch });

export function installCore(e: VimEngine) {
  motions(e);
  textObjects(e);
  operators(e);
  commands(e);
  insertKeys(e);
}

// =======================================================================================
// Motions

function motions(e: VimEngine) {
  const d = () => e.doc;
  const cur = () => e.cursor;

  const left = (c: MotionCtx): MotionResult => ({ pos: P(cur().line, Math.max(0, cur().ch - c.count)) });
  const right = (c: MotionCtx): MotionResult => {
    const max = c.op ? d().len(cur().line) : d().maxCol(cur().line);
    return { pos: P(cur().line, Math.min(max, cur().ch + c.count)) };
  };
  e.defineMotion("h", left);
  e.defineMotion("<Left>", left);
  e.defineMotion("<BS>", (c) => {
    // whichwrap=b: backspace wraps
    let p = cur();
    for (let i = 0; i < c.count; i++) {
      if (p.ch > 0) p = P(p.line, p.ch - 1);
      else if (p.line > 0) p = P(p.line - 1, c.op ? d().len(p.line - 1) : d().maxCol(p.line - 1));
    }
    return { pos: p };
  });
  e.defineMotion("<C-h>", left);
  e.defineMotion("l", right);
  e.defineMotion("<Right>", right);
  e.defineMotion(" ", (c) => {
    // whichwrap=s: space wraps
    let p = cur();
    for (let i = 0; i < c.count; i++) {
      const max = c.op ? d().len(p.line) : d().maxCol(p.line);
      if (p.ch < max) p = P(p.line, p.ch + 1);
      else if (p.line + 1 < d().lines) p = P(p.line + 1, 0);
    }
    return { pos: p };
  });

  const vert = (dir: number) => (c: MotionCtx): MotionResult | null => {
    const line = cur().line + dir * c.count;
    if (line < 0 || line >= d().lines) {
      if (c.op || c.count === 1) {
        if ((dir < 0 && cur().line === 0) || (dir > 0 && cur().line === d().lines - 1)) return null;
      }
    }
    const l = Math.max(0, Math.min(d().lines - 1, line));
    const want = e.curswant;
    const max = e.mode.startsWith("visual") ? Math.max(0, d().len(l) - 1) : d().maxCol(l);
    return { pos: P(l, Math.min(want, max)), linewise: true, keepWant: true };
  };
  // with displayJk, j/k and gj/gk trade places (see VimEngine.displayJk)
  const jk = (dir: 1 | -1) => (c: MotionCtx): MotionResult | null => (e.displayJk && !c.hasCount && !c.op ? dvert(dir)(c) : vert(dir)(c));
  const gjk = (dir: 1 | -1) => (c: MotionCtx): MotionResult | null => (e.displayJk ? vert(dir)(c) : dvert(dir)(c));
  e.defineMotion("j", jk(1));
  // the arrow keys follow the same setting as j/k
  e.defineMotion("<Down>", jk(1));
  e.defineMotion("<C-j>", vert(1));
  e.defineMotion("<C-n>", vert(1));
  // gj/gk: screen lines when the host wraps, else the same as j/k
  const dvert = (dir: 1 | -1) => (c: MotionCtx): MotionResult | null => {
    if (!e.host.moveDisplayLine) return vert(dir)(c);
    let p = cur();
    for (let i = 0; i < c.count; i++) {
      const q = e.host.moveDisplayLine(p, dir);
      if (!q) break;
      p = q;
    }
    if (p.line === cur().line && p.ch === cur().ch) return null;
    const max = e.mode.startsWith("visual") ? Math.max(0, d().len(p.line) - 1) : d().maxCol(p.line);
    return { pos: P(p.line, Math.min(p.ch, max)), want: Math.min(p.ch, max) };
  };
  e.defineMotion("gj", gjk(1));
  e.defineMotion("g<Down>", dvert(1));
  e.defineMotion("k", jk(-1));
  e.defineMotion("<Up>", jk(-1));
  e.defineMotion("<C-p>", vert(-1));
  e.defineMotion("gk", gjk(-1));
  e.defineMotion("g<Up>", dvert(-1));

  const lineFnb = (dir: number) => (c: MotionCtx): MotionResult | null => {
    const l = cur().line + dir * c.count;
    if (l < 0 || l >= d().lines) return null;
    return { pos: P(l, d().firstNonBlank(l)), linewise: true };
  };
  e.defineMotion("+", lineFnb(1));
  e.defineMotion("<CR>", lineFnb(1));
  e.defineMotion("-", lineFnb(-1));
  e.defineMotion("_", (c) => {
    const l = Math.min(d().lines - 1, cur().line + c.count - 1);
    return { pos: P(l, d().firstNonBlank(l)), linewise: true };
  });

  e.defineMotion("0", () => ({ pos: P(cur().line, 0) }));
  e.defineMotion("<Home>", () => ({ pos: P(cur().line, 0) }));
  e.defineMotion("^", () => ({ pos: P(cur().line, d().firstNonBlank(cur().line)) }));
  const dollar = (c: MotionCtx): MotionResult => {
    const l = Math.min(d().lines - 1, cur().line + c.count - 1);
    return { pos: P(l, Math.max(0, d().len(l) - 1)), inclusive: true, want: Infinity };
  };
  e.defineMotion("$", dollar);
  e.defineMotion("<End>", dollar);
  e.defineMotion("g_", (c) => {
    const l = Math.min(d().lines - 1, cur().line + c.count - 1);
    const m = /\s*$/.exec(d().line(l))!;
    return { pos: P(l, Math.max(0, m.index - 1)), inclusive: true };
  });
  e.defineMotion("g0", () => ({ pos: e.host.displayLineEdge ? e.host.displayLineEdge(cur(), false) : P(cur().line, 0) }));
  e.defineMotion("g^", () => ({ pos: P(cur().line, d().firstNonBlank(cur().line)) }));
  e.defineMotion("g$", (c) => {
    if (!e.host.displayLineEdge) return dollar(c);
    const p = e.host.displayLineEdge(cur(), true);
    return { pos: P(p.line, Math.max(0, Math.min(p.ch, d().maxCol(p.line)))), inclusive: true };
  });
  e.defineMotion("gm", () => ({ pos: P(cur().line, Math.floor(d().len(cur().line) / 2)) }));
  e.defineMotion("|", (c) => ({ pos: P(cur().line, Math.min(d().maxCol(cur().line), c.count - 1)), want: c.count - 1 }));

  // words
  const wordMotion = (big: boolean) => (c: MotionCtx): MotionResult => {
    let p = cur();
    // cw on a non-blank behaves like ce
    if (c.op === "c" && d().cls(d().char(p), big) !== 0 && d().len(p.line) > 0) {
      let q = p;
      for (let i = 0; i < c.count; i++) {
        // first iteration: if on last char of word, stay (ce from end of word moves on)
        if (i === 0 && isWordEnd(q, big)) continue;
        q = d().wordEnd(q, big);
      }
      return { pos: q, inclusive: true };
    }
    for (let i = 0; i < c.count; i++) {
      const last = i === c.count - 1;
      const np = d().wordForward(p, big, !!c.op && last);
      if (np.line === p.line && np.ch === p.ch) break;
      p = np;
    }
    return { pos: p };
  };
  const isWordEnd = (p: Pos, big: boolean) => {
    const s = d().line(p.line);
    if (!s.length) return false;
    const c0 = d().cls(s[p.ch], big);
    if (c0 === 0) return false;
    return p.ch + 1 >= s.length || d().cls(s[p.ch + 1], big) !== c0;
  };
  e.defineMotion("w", wordMotion(false));
  e.defineMotion("W", wordMotion(true));
  e.defineMotion("<S-Right>", wordMotion(false));
  const repeat = (fn: (p: Pos) => Pos, inclusive = false) => (c: MotionCtx): MotionResult => {
    let p = cur();
    for (let i = 0; i < c.count; i++) p = fn(p);
    return { pos: p, inclusive };
  };
  e.defineMotion("b", repeat((p) => d().wordBack(p, false)));
  e.defineMotion("B", repeat((p) => d().wordBack(p, true)));
  e.defineMotion("<S-Left>", repeat((p) => d().wordBack(p, false)));
  e.defineMotion("e", repeat((p) => d().wordEnd(p, false), true));
  e.defineMotion("E", repeat((p) => d().wordEnd(p, true), true));
  e.defineMotion("ge", repeat((p) => d().wordEndBack(p, false), true));
  e.defineMotion("gE", repeat((p) => d().wordEndBack(p, true), true));

  // lines
  e.defineMotion("G", (c) => {
    const l = c.hasCount ? Math.min(d().lines, c.count) - 1 : d().lines - 1;
    return { pos: P(l, d().firstNonBlank(l)), linewise: true, jump: true };
  });
  e.defineMotion("gg", (c) => {
    const l = c.hasCount ? Math.min(d().lines, c.count) - 1 : 0;
    return { pos: P(l, d().firstNonBlank(l)), linewise: true, jump: true };
  });
  e.defineMotion("<C-End>", () => {
    const l = d().lines - 1;
    return { pos: P(l, d().maxCol(l)), inclusive: true, jump: true };
  });
  e.defineMotion("<C-Home>", () => ({ pos: P(0, 0), jump: true }));
  const screen = (where: "H" | "M" | "L") => (c: MotionCtx): MotionResult => {
    const v = e.host.visibleLines?.() ?? { top: 0, bottom: d().lines - 1 };
    const bottom = Math.min(v.bottom, d().lines - 1);
    let l = where === "H" ? v.top + (c.count - 1) : where === "L" ? bottom - (c.count - 1) : Math.floor((v.top + bottom) / 2);
    l = Math.max(v.top, Math.min(bottom, l));
    return { pos: P(l, d().firstNonBlank(l)), linewise: true, jump: true };
  };
  e.defineMotion("H", screen("H"));
  e.defineMotion("M", screen("M"));
  e.defineMotion("L", screen("L"));

  // find char
  const find = (kind: string, ch: string, count: number, repeating: boolean): MotionResult | null => {
    const line = d().line(cur().line);
    let p = cur().ch;
    const fwd = kind === "f" || kind === "t";
    for (let i = 0; i < count; i++) {
      let start = fwd ? p + 1 : p - 1;
      // ;/, after t/T jumps over an adjacent match (cpo without ;)
      if (repeating && i === 0 && (kind === "t" || kind === "T")) start = fwd ? p + 2 : p - 2;
      const idx = fwd ? line.indexOf(ch, start) : start < 0 ? -1 : line.lastIndexOf(ch, start);
      if (idx < 0) return null;
      p = idx;
    }
    if (kind === "t") p -= 1;
    if (kind === "T") p += 1;
    return { pos: P(cur().line, p), inclusive: fwd };
  };
  for (const k of ["f", "F", "t", "T"]) {
    e.defineMotion(
      k,
      (c) => {
        e.lastFind = { kind: k, ch: c.args[0] };
        return find(k, c.args[0], c.count, false);
      },
      { args: 1 },
    );
  }
  const opposite: Record<string, string> = { f: "F", F: "f", t: "T", T: "t" };
  e.defineMotion(";", (c) => (e.lastFind ? find(e.lastFind.kind, e.lastFind.ch, c.count, true) : null));
  e.defineMotion(",", (c) => (e.lastFind ? find(opposite[e.lastFind.kind], e.lastFind.ch, c.count, true) : null));

  // paragraphs and sentences
  e.defineMotion("}", (c) => {
    let l = cur().line;
    for (let i = 0; i < c.count; i++) {
      while (l < d().lines - 1 && d().isBlankLine(l)) l++;
      while (l < d().lines - 1 && !d().isBlankLine(l)) l++;
    }
    if (l === d().lines - 1 && !d().isBlankLine(l)) {
      return { pos: P(l, c.op ? d().len(l) : d().maxCol(l)), jump: true, inclusive: false };
    }
    return { pos: P(l, 0), jump: true };
  });
  e.defineMotion("{", (c) => {
    let l = cur().line;
    for (let i = 0; i < c.count; i++) {
      while (l > 0 && d().isBlankLine(l)) l--;
      while (l > 0 && !d().isBlankLine(l)) l--;
    }
    return { pos: P(l, 0), jump: true };
  });
  e.defineMotion(")", (c) => {
    let p = cur();
    for (let i = 0; i < c.count; i++) p = sentenceForward(e, p);
    return { pos: p, jump: true };
  });
  e.defineMotion("(", (c) => {
    let p = cur();
    for (let i = 0; i < c.count; i++) p = sentenceBack(e, p);
    return { pos: p, jump: true };
  });

  // brackets
  e.defineMotion("%", (c) => {
    if (c.hasCount) {
      const l = Math.max(0, Math.min(d().lines - 1, Math.floor((c.count * d().lines + 99) / 100) - 1));
      return { pos: P(l, d().firstNonBlank(l)), linewise: true, jump: true };
    }
    const line = d().line(cur().line);
    let i = cur().ch;
    while (i < line.length && !"()[]{}".includes(line[i])) i++;
    if (i >= line.length) return null;
    const m = matchBracket(e, P(cur().line, i));
    return m ? { pos: m, inclusive: true, jump: true } : null;
  });
  const unmatched = (open: string, close: string, fwd: boolean) => (c: MotionCtx): MotionResult | null => {
    let p: Pos | null = cur();
    for (let i = 0; i < c.count; i++) {
      p = findUnmatched(e, p!, open, close, fwd);
      if (!p) return null;
    }
    return { pos: p!, inclusive: fwd, jump: true };
  };
  e.defineMotion("[(", unmatched("(", ")", false));
  e.defineMotion("[{", unmatched("{", "}", false));
  e.defineMotion("])", unmatched("(", ")", true));
  e.defineMotion("]}", unmatched("{", "}", true));

  // marks
  const markMotion = (exact: boolean) => (c: MotionCtx): MotionResult | null => {
    const name = c.args[0] === "`" ? "'" : c.args[0];
    const m = e.marks.get(name);
    if (!m) {
      e.setMessage("E20: Mark not set", "error");
      return null;
    }
    const p = d().clip(m);
    return exact ? { pos: p, jump: true } : { pos: P(p.line, d().firstNonBlank(p.line)), linewise: true, jump: true };
  };
  e.defineMotion("'", markMotion(false), { args: 1 });
  e.defineMotion("`", markMotion(true), { args: 1 });

  // search
  const searchMotion = (forward: boolean) => (c: MotionCtx): MotionResult | null => {
    // Handled through the command line; the motion is completed in openSearch.
    void c;
    void forward;
    return null;
  };
  void searchMotion;
  const nextMatch = (reverse: boolean) => (c: MotionCtx): MotionResult | null => {
    if (!e.lastSearch) {
      e.setMessage("E35: No previous regular expression", "error");
      return null;
    }
    const fwd = e.lastSearch.forward !== reverse;
    const p = e.searchFrom(e.lastSearch.pattern, cur(), fwd, c.count);
    e.hlsearch = true;
    if (p && !c.op) e.searchJumped = true;
    return p ? { pos: p, jump: true } : null;
  };
  e.defineMotion("n", nextMatch(false));
  e.defineMotion("N", nextMatch(true));
  const star = (forward: boolean, whole: boolean) => (c: MotionCtx): MotionResult | null => {
    const w = e.wordUnderCursor();
    if (!w) {
      e.setMessage("E348: No string under cursor", "error");
      return null;
    }
    const pat = w.keyword && whole ? `\\<${escapeVim(w.word)}\\>` : escapeVim(w.word);
    e.lastSearch = { pattern: pat, forward };
    e.searchHistory.push(pat);
    e.hlsearch = true;
    const from = forward ? cur() : P(cur().line, w.start);
    const p = e.searchFrom(pat, from, forward, c.count);
    if (p && !c.op) e.searchJumped = true;
    return p ? { pos: p, jump: true } : null;
  };
  e.defineMotion("*", star(true, true));
  e.defineMotion("#", star(false, true));
  e.defineMotion("g*", star(true, false));
  e.defineMotion("g#", star(false, false));
  e.defineMotion("gd", () => {
    const w = e.wordUnderCursor();
    if (!w) return null;
    const pat = `\\<${escapeVim(w.word)}\\>`;
    e.lastSearch = { pattern: pat, forward: true };
    const p = e.searchFrom(pat, P(0, 0), true, 1, true);
    return p ? { pos: p, jump: true } : null;
  });

  // / and ? open the command line, then act as a motion
  for (const [k, fwd] of [["/", true], ["?", false]] as const) {
    e.defineMotion(
      k,
      (c) => {
        return doSearch(e, c.args, fwd, c.count);
      },
      { args: (a) => a[a.length - 1] === "<CR>" || a[a.length - 1] === "<Esc>" },
    );
  }
}

/** Runs a / or ? search typed as argument keys ending in <CR>. */
function doSearch(e: VimEngine, keys: string[], forward: boolean, count: number): MotionResult | null {
  let text = "";
  for (const k of keys) {
    if (k === "<CR>") break;
    if (k === "<Esc>") return null;
    if (k === "<BS>") text = text.slice(0, -1);
    else if (k === "<C-u>") text = "";
    else if (k.length === 1) text += k;
  }
  let pattern = text;
  let offset = "";
  // pattern/offset
  const sep = forward ? "/" : "?";
  const idx = findUnescaped(text, sep);
  if (idx >= 0) {
    pattern = text.slice(0, idx);
    offset = text.slice(idx + 1);
  }
  if (!pattern) {
    if (!e.lastSearch) return null;
    pattern = e.lastSearch.pattern;
  }
  e.lastSearch = { pattern, forward };
  e.searchHistory.push(text);
  e.hlsearch = true;
  const p = e.searchFrom(pattern, e.cursor, forward, count);
  if (!p) return null;
  if (offset) {
    const m = /^([esb]?)([+-]?\d*)$/.exec(offset);
    if (m) {
      const n = m[2] === "+" ? 1 : m[2] === "-" ? -1 : Number(m[2] || 0);
      if (!m[1]) {
        const l = Math.max(0, Math.min(e.doc.lines - 1, p.line + n));
        return { pos: P(l, e.doc.firstNonBlank(l)), linewise: true, jump: true };
      }
      const re = e.regex(pattern)!;
      re.lastIndex = p.ch;
      const mm = re.exec(e.doc.line(p.line));
      const len = mm ? mm[0].length : 1;
      const base = m[1] === "e" ? p.ch + len - 1 : p.ch;
      return { pos: P(p.line, Math.max(0, base + n)), jump: true, inclusive: m[1] === "e" };
    }
  }
  return { pos: p, jump: true };
}

function findUnescaped(s: string, c: string): number {
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\") {
      i++;
      continue;
    }
    if (s[i] === c) return i;
  }
  return -1;
}

function escapeVim(s: string): string {
  return s.replace(/[\\/.*$^~[\]]/g, "\\$&");
}

export function matchBracket(e: VimEngine, p: Pos, open?: string, close?: string): Pos | null {
  const pairs: Record<string, [string, boolean]> = { "(": [")", true], "[": ["]", true], "{": ["}", true], ")": ["(", false], "]": ["[", false], "}": ["{", false] };
  if (open && close) {
    pairs[open] = [close, true];
    pairs[close] = [open, false];
  }
  const c = e.doc.char(p);
  const pr = pairs[c];
  if (!pr) return null;
  const [other, fwd] = pr;
  let depth = 0;
  let l = p.line;
  let ch = p.ch;
  while (l >= 0 && l < e.doc.lines) {
    const s = e.doc.line(l);
    for (; fwd ? ch < s.length : ch >= 0; ch += fwd ? 1 : -1) {
      if (s[ch] === c) depth++;
      else if (s[ch] === other) {
        depth--;
        if (depth === 0) return P(l, ch);
      }
    }
    l += fwd ? 1 : -1;
    if (l >= 0 && l < e.doc.lines) ch = fwd ? 0 : e.doc.len(l) - 1;
  }
  return null;
}

function findUnmatched(e: VimEngine, p: Pos, open: string, close: string, fwd: boolean): Pos | null {
  let depth = 0;
  let l = p.line;
  let ch = p.ch + (fwd ? 1 : -1);
  while (l >= 0 && l < e.doc.lines) {
    const s = e.doc.line(l);
    for (; fwd ? ch < s.length : ch >= 0; ch += fwd ? 1 : -1) {
      const c = s[ch];
      if (c === (fwd ? open : close)) depth++;
      else if (c === (fwd ? close : open)) {
        if (depth === 0) return P(l, ch);
        depth--;
      }
    }
    l += fwd ? 1 : -1;
    if (l >= 0 && l < e.doc.lines) ch = fwd ? 0 : e.doc.len(l) - 1;
  }
  return null;
}

// Sentences: end at . ! ? followed by closing chars and a blank or line end; blank lines are
// sentence (and paragraph) boundaries.
function sentenceStarts(e: VimEngine): Pos[] {
  const out: Pos[] = [];
  const d = e.doc;
  let atStart = true;
  for (let l = 0; l < d.lines; l++) {
    const s = d.line(l);
    if (!s.length) {
      out.push(P(l, 0));
      atStart = true;
      continue;
    }
    for (let i = 0; i < s.length; i++) {
      if (atStart && !/\s/.test(s[i])) {
        out.push(P(l, i));
        atStart = false;
      }
      if (".!?".includes(s[i])) {
        let j = i + 1;
        while (j < s.length && ")]\"'".includes(s[j])) j++;
        if (j >= s.length || /\s/.test(s[j])) {
          atStart = true;
          i = j - 1;
        }
      }
    }
  }
  return out;
}

function sentenceForward(e: VimEngine, p: Pos): Pos {
  const st = sentenceStarts(e);
  const n = st.find((s) => cmpPos(s, p) > 0);
  if (n) return n;
  const l = e.doc.lines - 1;
  return P(l, e.doc.maxCol(l));
}
function sentenceBack(e: VimEngine, p: Pos): Pos {
  const st = sentenceStarts(e);
  const prev = st.filter((s) => cmpPos(s, p) < 0);
  return prev.length ? prev[prev.length - 1] : P(0, 0);
}

// =======================================================================================
// Text objects

function textObjects(e: VimEngine) {
  const d = () => e.doc;

  // words: Vim's current_word(), within one line
  const word = (big: boolean) => (c: MotionCtx & { inner: boolean }): Range | null => {
    const l = e.cursor.line;
    const line = d().line(l);
    const n = line.length;
    if (!n) return { from: P(l, 0), to: P(l, 0), linewise: false };
    const cls = (i: number) => (i >= n || i < 0 ? 0 : d().cls(line[i], big));
    const include = !c.inner;
    const visualExtend = c.visual && cmpPos(e.anchor, e.cursor) !== 0;
    // end of the run starting at i (inclusive index)
    const runEndAt = (i: number) => {
      const k = cls(i);
      let j = i;
      while (j + 1 < n && cls(j + 1) === k) j++;
      return j;
    };
    // fwd_word with eol stop, then oneleft: last index before the next word (or line end)
    const toBeforeNextWord = (i: number) => {
      let j = i;
      const k = cls(j);
      if (k !== 0) while (j < n && cls(j) === k) j++;
      while (j < n && cls(j) === 0) j++;
      return Math.max(i, j - 1);
    };
    // end_word: end of the next word, skipping white first
    const toEndOfWord = (i: number) => {
      let j = i;
      while (j < n && cls(j) === 0) j++;
      if (j >= n) return n - 1;
      return runEndAt(j);
    };
    let start: number;
    let cur: number;
    let count = c.count;
    let includeWhite = false;
    if (!visualExtend) {
      let ch = Math.min(e.cursor.ch, n - 1);
      const k = cls(ch);
      while (ch > 0 && cls(ch - 1) === k) ch--;
      start = ch;
      if ((cls(start) === 0) === include) cur = toEndOfWord(start);
      else {
        cur = toBeforeNextWord(start);
        if (include) includeWhite = true;
      }
      count--;
    } else {
      start = Math.min(e.anchor.ch, e.cursor.ch);
      cur = e.cursor.ch;
    }
    while (count > 0) {
      if (cur + 1 >= n) break;
      cur++;
      if (include !== (cls(cur) === 0)) cur = toBeforeNextWord(cur);
      else cur = toEndOfWord(cur);
      count--;
    }
    if (includeWhite && cls(cur) !== 0) {
      // no white space after: take the white space before instead (not the indent)
      let s0 = start;
      while (s0 > 0 && cls(s0 - 1) === 0) s0--;
      if (s0 < start && s0 > 0) start = s0;
    }
    return { from: P(l, start), to: P(l, cur + 1), linewise: false };
  };
  e.defineTextObject("iw", word(false));
  e.defineTextObject("aw", word(false));
  e.defineTextObject("iW", word(true));
  e.defineTextObject("aW", word(true));

  // brackets: Vim's current_block()
  const bracket = (open: string, close: string) => (c: MotionCtx & { inner: boolean }): Range | null => {
    const p = e.cursor;
    const here = d().char(p);
    let from: Pos | null;
    if (here === open) from = p;
    else if (here === close) from = matchBracket(e, p, open, close);
    else from = findUnmatched(e, p, open, close, false);
    for (let k = 1; from && k < c.count; k++) from = findUnmatched(e, from, open, close, false);
    if (!from && c.count === 1) {
      // not inside a block: use the next one on this line
      const line = d().line(p.line);
      const i = line.indexOf(open, p.ch);
      if (i >= 0) from = P(p.line, i);
    }
    if (!from) return null;
    const to = matchBracket(e, from, open, close);
    if (!to) return null;
    if (!c.inner) return { from, to: P(to.line, to.ch + 1), linewise: false };
    let a = P(from.line, from.ch + 1);
    let b = to;
    let skippedStart = false;
    if (a.ch >= d().len(a.line) && a.line < b.line) {
      a = P(a.line + 1, 0);
      skippedStart = true;
    }
    if (/^\s*$/.test(d().line(b.line).slice(0, b.ch)) && b.line > a.line) {
      b = P(b.line - 1, d().len(b.line - 1));
      if (skippedStart) return { from: P(a.line, 0), to: P(b.line, 0), linewise: true };
    }
    return { from: a, to: b, linewise: false };
  };
  for (const [o, cl, keys] of [
    ["(", ")", ["(", ")", "b"]],
    ["{", "}", ["{", "}", "B"]],
    ["[", "]", ["[", "]"]],
    ["<", ">", ["<", ">"]],
  ] as const) {
    for (const k of keys) {
      e.defineTextObject("i" + (k === "<" ? "<lt>" : k), bracket(o, cl));
      e.defineTextObject("a" + (k === "<" ? "<lt>" : k), bracket(o, cl));
    }
  }

  // quotes (single line)
  const quote = (q: string) => (c: MotionCtx & { inner: boolean }): Range | null => {
    const line = d().line(e.cursor.line);
    const l = e.cursor.line;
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
    // cursor on a quote: pair it by position parity
    const at = idx.indexOf(ch);
    if (at >= 0) {
      if (at % 2 === 0) {
        a = idx[at];
        b = idx[at + 1] ?? -1;
      } else {
        a = idx[at - 1];
        b = idx[at];
      }
    } else {
      for (let k = 0; k + 1 < idx.length; k += 2) {
        if (idx[k] < ch && ch < idx[k + 1]) {
          a = idx[k];
          b = idx[k + 1];
          break;
        }
      }
      if (a < 0) {
        // first quoted string after the cursor
        const k = idx.findIndex((i) => i > ch);
        if (k >= 0 && k + 1 < idx.length) {
          a = idx[k];
          b = idx[k + 1];
        }
      }
    }
    if (a < 0 || b < 0) return null;
    if (c.inner) return { from: P(l, a + 1), to: P(l, b), linewise: false };
    // a": include trailing white space, else leading
    let s = a;
    let t = b + 1;
    if (t < line.length && /\s/.test(line[t])) while (t < line.length && /\s/.test(line[t])) t++;
    else while (s > 0 && /\s/.test(line[s - 1])) s--;
    return { from: P(l, s), to: P(l, t), linewise: false };
  };
  for (const q of ['"', "'", "`"]) {
    e.defineTextObject("i" + q, quote(q));
    e.defineTextObject("a" + q, quote(q));
  }

  // paragraphs
  const para = (c: MotionCtx & { inner: boolean }): Range | null => {
    let l = e.cursor.line;
    const blank = (n: number) => d().isBlankLine(n);
    const kind = blank(l);
    let s = l;
    while (s > 0 && blank(s - 1) === kind) s--;
    let t = l;
    let count = c.count;
    const extend = () => {
      const k = blank(t);
      while (t < d().lines - 1 && blank(t + 1) === k) t++;
    };
    extend();
    count--;
    if (!c.inner) {
      if (t < d().lines - 1) {
        t++;
        extend();
      } else if (!kind) {
        while (s > 0 && blank(s - 1)) s--;
      }
    }
    while (count > 0 && t < d().lines - 1) {
      t++;
      extend();
      if (!c.inner && t < d().lines - 1) {
        t++;
        extend();
      }
      count--;
    }
    if (!c.inner && !kind && !blank(t) && t === d().lines - 1 && c.count > 1) {
      while (s > 0 && blank(s - 1)) s--;
    }
    void l;
    return { from: P(s, 0), to: P(t, 0), linewise: true };
  };
  e.defineTextObject("ip", para);
  e.defineTextObject("ap", para);

  // sentences (approximate)
  const sentence = (c: MotionCtx & { inner: boolean }): Range | null => {
    const starts = sentenceStarts(e);
    const p = e.cursor;
    let i = -1;
    for (let k = 0; k < starts.length; k++) if (cmpPos(starts[k], p) <= 0) i = k;
    if (i < 0) i = 0;
    const from = starts[i];
    const nextStart = starts[i + c.count] ?? P(e.doc.lines - 1, e.doc.len(e.doc.lines - 1));
    let to = nextStart;
    if (c.inner) {
      // trim trailing blanks
      let t = e.prevPos(to);
      while (cmpPos(t, from) > 0 && /\s/.test(e.doc.char(t) || " ") && e.doc.len(t.line) > 0) t = e.prevPos(t);
      to = P(t.line, t.ch + 1);
    }
    return { from, to, linewise: false };
  };
  e.defineTextObject("is", sentence);
  e.defineTextObject("as", sentence);

  // tags (simple XML)
  const tag = (c: MotionCtx & { inner: boolean }): Range | null => {
    const text = allText(e);
    const off = toOffset(e, e.cursor);
    const re = /<(\/?)([A-Za-z][\w:-]*)[^>]*?(\/?)>/g;
    const stack: { name: string; start: number; end: number }[] = [];
    const pairs: { os: number; oe: number; cs: number; ce: number }[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      if (m[3]) continue;
      if (!m[1]) stack.push({ name: m[2], start: m.index, end: m.index + m[0].length });
      else {
        for (let k = stack.length - 1; k >= 0; k--) {
          if (stack[k].name === m[2]) {
            const o = stack[k];
            stack.length = k;
            pairs.push({ os: o.start, oe: o.end, cs: m.index, ce: m.index + m[0].length });
            break;
          }
        }
      }
    }
    const around = pairs.filter((p) => p.os <= off && off < p.ce).sort((a, b) => b.os - a.os);
    const pr = around[c.count - 1];
    if (!pr) return null;
    return c.inner ? { from: fromOffset(e, pr.oe), to: fromOffset(e, pr.cs), linewise: false } : { from: fromOffset(e, pr.os), to: fromOffset(e, pr.ce), linewise: false };
  };
  e.defineTextObject("it", tag);
  e.defineTextObject("at", tag);
}

export function allText(e: VimEngine): string {
  const out: string[] = [];
  for (let i = 0; i < e.doc.lines; i++) out.push(e.doc.line(i));
  return out.join("\n");
}
export function toOffset(e: VimEngine, p: Pos): number {
  let o = 0;
  for (let i = 0; i < p.line; i++) o += e.doc.len(i) + 1;
  return o + p.ch;
}
export function fromOffset(e: VimEngine, off: number): Pos {
  let l = 0;
  while (l < e.doc.lines - 1 && off > e.doc.len(l)) {
    off -= e.doc.len(l) + 1;
    l++;
  }
  return P(l, off);
}

// =======================================================================================
// Operators

function operators(e: VimEngine) {
  e.defineOperator(
    "d",
    (e2, r, c) => {
      if (!r.linewise && !r.block && !c.visualMode && r.to.line > r.from.line) {
        const rest = e2.doc.line(r.to.line).slice(r.to.ch);
        const before = e2.doc.line(r.from.line).slice(0, r.from.ch);
        if (/^\s*$/.test(rest) && /^\s*$/.test(before)) r = { from: P(r.from.line, 0), to: P(r.to.line, 0), linewise: true };
      }
      const val = e2.rangeText(r);
      // small deletes within a line go to "-; multi-line or linewise go to "1
      e2.storeRegister(c.reg, val, "delete");
      return e2.deleteRange(r);
    },
    { change: true },
  );
  e.defineOperator(
    "y",
    (e2, r, c) => {
      e2.storeRegister(c.reg, e2.rangeText(r), "yank");
      if (r.block) return P(r.from.line, r.block.left);
      if (r.linewise) return c.visualMode ? P(r.from.line, 0) : P(r.from.line, Math.min(e2.cursor.line === r.from.line ? e2.cursor.ch : 0, e2.doc.maxCol(r.from.line)));
      return r.from;
    },
    { change: false },
  );
  e.defineOperator("c", (e2, r, c) => changeOp(e2, r, c.reg, c.visualMode !== null), { change: true });

  const caseOp = (f: (s: string) => string) => (e2: VimEngine, r: Range) => {
    transformRange(e2, r, f);
    return r.linewise ? P(r.from.line, e2.cursor.line === r.from.line ? e2.cursor.ch : 0) : r.block ? P(r.from.line, r.block.left) : r.from;
  };
  const toggle = (s: string) => [...s].map((ch) => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase())).join("");
  e.defineOperator("g~", caseOp(toggle), { lineKeys: ["g~~"] });
  e.defineOperator("gu", caseOp((s) => s.toLowerCase()), { lineKeys: ["guu"] });
  e.defineOperator("gU", caseOp((s) => s.toUpperCase()), { lineKeys: ["gUU"] });
  e.defineOperator(
    "g?",
    caseOp((s) => s.replace(/[a-zA-Z]/g, (ch) => String.fromCharCode(((ch.charCodeAt(0) - (ch <= "Z" ? 65 : 97) + 13) % 26) + (ch <= "Z" ? 65 : 97)))),
    { lineKeys: ["g??"] },
  );

  const shift = (dir: number) => (e2: VimEngine, r: Range, c: { count: number; visualMode: unknown }) => {
    const times = c.visualMode ? c.count : 1;
    const col = e2.cursor.ch;
    for (let l = r.from.line; l <= r.to.line; l++) shiftLine(e2, l, dir * times);
    return e2.doc.clip(P(r.from.line, c.visualMode ? 0 : col));
  };
  e.defineOperator(">", shift(1));
  e.defineOperator("<lt>", shift(-1));
  e.defineOperator("=", (e2, r) => P(r.from.line, e2.doc.firstNonBlank(r.from.line)), { change: false });

  // gq / gw: format to textwidth (79 when 0)
  const format = (keepCursor: boolean) => (e2: VimEngine, r: Range) => {
    const save = { ...e2.cursor };
    const end = formatLines(e2, r.from.line, r.linewise ? r.to.line : r.to.ch === 0 && r.to.line > r.from.line ? r.to.line - 1 : r.to.line);
    if (keepCursor) return e2.doc.clip(save);
    return P(end, e2.doc.firstNonBlank(end));
  };
  e.defineOperator("gq", format(false), { lineKeys: ["gqq"] });
  e.defineOperator("gw", format(true), { lineKeys: ["gww"] });

  e.defineOperator("zf", () => undefined, { change: false });
}

function changeOp(e: VimEngine, r: Range, reg: string | null, visual: boolean): Pos | void {
  const val = e.rangeText(r);
  e.storeRegister(reg, val, "delete");
  if (r.block) {
    e.deleteRange(r);
    e.enterInsert("c", 1, P(r.from.line, r.block.left));
    e.insertState!.block = { lines: [r.from.line, r.to.line], col: r.block.left, left: r.block.left, append: false, toEol: false };
    return;
  }
  if (r.linewise) {
    // keep the first line's indent
    const indent = e.opts.autoindent ? /^\s*/.exec(e.doc.line(r.from.line))![0] : "";
    e.replace(indent, P(r.from.line, 0), P(r.to.line, e.doc.len(r.to.line)));
    e.enterInsert("c", 1, P(r.from.line, indent.length));
    if (indent) e.insertState!.aiLine = r.from.line;
    return;
  }
  e.replace("", r.from, r.to);
  void visual;
  e.enterInsert("c", 1, r.from);
}

export function transformRange(e: VimEngine, r: Range, f: (s: string) => string) {
  if (r.block) {
    for (let l = r.from.line; l <= r.to.line; l++) {
      const s = e.doc.line(l);
      const right = r.block.right === Infinity ? s.length : Math.min(s.length, r.block.right);
      if (r.block.left >= right) continue;
      const seg = s.slice(r.block.left, right);
      const t = f(seg);
      if (t !== seg) e.replace(t, P(l, r.block.left), P(l, right));
    }
    return;
  }
  if (r.linewise) {
    for (let l = r.from.line; l <= r.to.line; l++) {
      const s = e.doc.line(l);
      const t = f(s);
      if (t !== s) e.replace(t, P(l, 0), P(l, s.length));
    }
    return;
  }
  for (let l = r.from.line; l <= r.to.line; l++) {
    const s = e.doc.line(l);
    const a = l === r.from.line ? r.from.ch : 0;
    const b = l === r.to.line ? Math.min(r.to.ch, s.length) : s.length;
    if (a >= b) continue;
    const seg = s.slice(a, b);
    const t = f(seg);
    if (t !== seg) e.replace(t, P(l, a), P(l, b));
  }
}

export function shiftLine(e: VimEngine, l: number, n: number) {
  const s = e.doc.line(l);
  if (!s.length) return;
  const m = /^\s*/.exec(s)![0];
  const ts = e.opts.tabstop;
  let width = 0;
  for (const ch of m) width = ch === "\t" ? width + ts - (width % ts) : width + 1;
  const sw = e.opts.shiftwidth || ts;
  let nw = n > 0 ? (Math.floor(width / sw) + n) * sw : Math.max(0, (Math.ceil(width / sw) + n) * sw);
  if (n > 0 && width % sw !== 0) nw = (Math.floor(width / sw) + n) * sw;
  const indent = e.opts.expandtab ? " ".repeat(nw) : "\t".repeat(Math.floor(nw / ts)) + " ".repeat(nw % ts);
  if (indent !== m) e.replace(indent, P(l, 0), P(l, m.length));
}

function formatLines(e: VimEngine, a: number, b: number): number {
  const tw = e.opts.textwidth || 79;
  let l = a;
  let last = b;
  while (l <= last) {
    // collect a paragraph (non-blank lines)
    if (e.doc.isBlankLine(l)) {
      l++;
      continue;
    }
    let t = l;
    while (t + 1 <= last && !e.doc.isBlankLine(t + 1)) t++;
    const indent = /^\s*/.exec(e.doc.line(l))![0];
    const words: string[] = [];
    for (let k = l; k <= t; k++) words.push(...e.doc.line(k).trim().split(/\s+/).filter(Boolean));
    const out: string[] = [];
    let cur = indent;
    for (const w of words) {
      if (cur.trim().length === 0) cur = indent + w;
      else if ((cur + " " + w).length <= tw) cur += " " + w;
      else {
        out.push(cur);
        cur = indent + w;
      }
    }
    if (cur.trim()) out.push(cur);
    e.replace(out.join("\n"), P(l, 0), P(t, e.doc.len(t)));
    const delta = out.length - (t - l + 1);
    last += delta;
    l = t + delta + 1;
  }
  return Math.min(e.doc.lines - 1, last + 0);
}

// =======================================================================================
// Normal and visual commands

function commands(e: VimEngine) {
  const d = () => e.doc;

  // --- insert entry
  const ins = (kind: string, where: (e2: VimEngine) => Pos) => (e2: VimEngine, c: { count: number }) => {
    e2.enterInsert(kind, c.count, where(e2));
  };
  e.defineAction("i", ins("i", (e2) => e2.cursor), { change: true });
  e.defineAction("<Insert>", ins("i", (e2) => e2.cursor), { change: true });
  e.defineAction("a", ins("a", (e2) => P(e2.cursor.line, Math.min(e2.doc.len(e2.cursor.line), e2.cursor.ch + 1))), { change: true });
  e.defineAction("A", ins("A", (e2) => P(e2.cursor.line, e2.doc.len(e2.cursor.line))), { change: true });
  e.defineAction("I", ins("I", (e2) => P(e2.cursor.line, /^\s*/.exec(e2.doc.line(e2.cursor.line))![0].length)), { change: true });
  e.defineAction("gI", ins("I", (e2) => P(e2.cursor.line, 0)), { change: true });
  e.defineAction(
    "gi",
    (e2, c) => {
      const m = e2.marks.get("^");
      e2.enterInsert("i", c.count, m ? e2.doc.clip(m, true) : e2.cursor);
    },
    { change: true },
  );
  e.defineAction(
    "o",
    (e2, c) => {
      e2.enterInsert("o", c.count);
      e2.openLine(true);
    },
    { change: true },
  );
  e.defineAction(
    "O",
    (e2, c) => {
      e2.enterInsert("O", c.count);
      e2.openLine(false);
    },
    { change: true },
  );
  e.defineAction("R", (e2, c) => e2.enterInsert("R", c.count), { change: true });

  // --- simple edits (as operator shorthands)
  const viaOp = (keys: string) => (e2: VimEngine, c: { count: number; hasCount: boolean; reg: string | null }) => {
    // run as if typed, under the same count and register
    const pre = (c.reg ? `"${c.reg}` : "") + (c.hasCount ? String(c.count) : "");
    e2.noremapRun(pre + keys);
  };
  e.defineAction(
    "x",
    (e2, c) => {
      const l = e2.cursor.line;
      if (!e2.doc.len(l)) return;
      const end = Math.min(e2.doc.len(l), e2.cursor.ch + c.count);
      const r: Range = { from: e2.cursor, to: P(l, end), linewise: false };
      e2.storeRegister(c.reg, e2.rangeText(r), "delete");
      e2.setCursor(e2.deleteRange(r));
    },
    { change: true },
  );
  e.defineAction("<Del>", (e2, c) => e2.noremapRun((c.reg ? `"${c.reg}` : "") + (c.hasCount ? c.count : "") + "x"), { change: false });
  e.defineAction(
    "X",
    (e2, c) => {
      const l = e2.cursor.line;
      const start = Math.max(0, e2.cursor.ch - c.count);
      if (start === e2.cursor.ch) return;
      const r: Range = { from: P(l, start), to: e2.cursor, linewise: false };
      e2.storeRegister(c.reg, e2.rangeText(r), "delete");
      e2.setCursor(e2.deleteRange(r));
    },
    { change: true },
  );
  e.defineAction("D", viaOp("d$"), { change: false });
  e.defineAction("C", viaOp("c$"), { change: false });
  e.defineAction("Y", viaOp("y$"), { change: false });
  e.defineAction("S", viaOp("cc"), { change: false });
  e.defineAction(
    "s",
    (e2, c) => {
      const l = e2.cursor.line;
      const end = Math.min(e2.doc.len(l), e2.cursor.ch + c.count);
      const r: Range = { from: e2.cursor, to: P(l, end), linewise: false };
      e2.storeRegister(c.reg, e2.rangeText(r), "delete");
      e2.replace("", r.from, r.to);
      e2.enterInsert("s", 1, r.from);
    },
    { change: true },
  );
  e.defineAction(
    "r",
    (e2, c) => {
      const ch = c.args[0];
      const l = e2.cursor.line;
      const s = e2.doc.line(l);
      if (e2.cursor.ch + c.count > s.length) return;
      if (ch === "<CR>") {
        e2.replace("\n", e2.cursor, P(l, e2.cursor.ch + c.count));
        e2.setCursor(P(l + 1, 0));
        return;
      }
      if (ch.length > 1) return;
      e2.replace(ch.repeat(c.count), e2.cursor, P(l, e2.cursor.ch + c.count));
      e2.setCursor(P(l, e2.cursor.ch + c.count - 1));
    },
    { change: true, args: 1 },
  );
  e.defineAction(
    "~",
    (e2, c) => {
      const l = e2.cursor.line;
      const s = e2.doc.line(l);
      if (!s.length) return;
      const end = Math.min(s.length, e2.cursor.ch + c.count);
      const seg = s.slice(e2.cursor.ch, end);
      const t = [...seg].map((ch) => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase())).join("");
      if (t !== seg) e2.replace(t, e2.cursor, P(l, end));
      e2.setCursor(P(l, Math.min(end, s.length - 1)));
      e2.curswant = e2.cursor.ch;
    },
    { change: true },
  );
  const join = (spaces: boolean) => (e2: VimEngine, c: { count: number }) => {
    const n = Math.max(2, c.count);
    const l = e2.cursor.line;
    if (l + 1 >= e2.doc.lines) return;
    const col = joinLines(e2, l, Math.min(e2.doc.lines - 1, l + n - 1), spaces);
    e2.setCursor(P(l, col));
    e2.curswant = e2.cursor.ch;
  };
  e.defineAction("J", join(true), { change: true });
  e.defineAction("gJ", join(false), { change: true });

  // --- put
  const put = (after: boolean, gp: boolean) => (e2: VimEngine, c: { count: number; reg: string | null }) => {
    const r = e2.readRegister(c.reg);
    if (!r) {
      e2.setMessage(`E353: Nothing in register ${c.reg ?? '"'}`, "error");
      return;
    }
    putRegister(e2, r, after, c.count, gp);
  };
  e.defineAction("p", put(true, false), { change: true });
  e.defineAction("P", put(false, false), { change: true });
  e.defineAction("gp", put(true, true), { change: true });
  e.defineAction("gP", put(false, true), { change: true });
  e.defineAction("]p", put(true, false), { change: true });
  e.defineAction("[p", put(false, false), { change: true });

  // --- undo, repeat
  e.defineAction("u", (e2, c) => e2.undo(c.count));
  e.defineAction("<C-r>", (e2, c) => e2.redo(c.count));
  e.defineAction("U", (e2) => e2.undo(1));
  e.defineAction(".", (e2, c) => e2.repeatLastChange(c.count, c.hasCount));

  // --- visual
  const vis = (mode: "visual" | "visual-line" | "visual-block") => (e2: VimEngine) => {
    if (e2.mode === mode) e2.exitVisual();
    else if (e2.mode.startsWith("visual")) e2.mode = mode;
    else e2.enterVisual(mode);
  };
  e.defineAction("v", vis("visual"), { modes: ["n", "v"] });
  e.defineAction("V", vis("visual-line"), { modes: ["n", "v"] });
  e.defineAction("<C-v>", vis("visual-block"), { modes: ["n", "v"] });
  e.defineAction("<C-q>", vis("visual-block"), { modes: ["n", "v"] });
  e.defineAction(
    "gv",
    (e2) => {
      const lv = e2.lastVisual;
      if (!lv) return;
      if (e2.mode.startsWith("visual")) e2.saveVisual();
      e2.mode = lv.mode;
      e2.anchor = e2.doc.clip(lv.anchor);
      e2.cursor = e2.doc.clip(lv.cursor);
      e2.curswant = lv.want;
    },
    { modes: ["n", "v"] },
  );
  e.defineAction(
    "o",
    (e2) => {
      const a = e2.anchor;
      e2.anchor = e2.cursor;
      e2.cursor = a;
      e2.curswant = e2.cursor.ch;
    },
    { modes: ["v"] },
  );
  e.defineAction(
    "O",
    (e2) => {
      if (e2.mode !== "visual-block") {
        const a = e2.anchor;
        e2.anchor = e2.cursor;
        e2.cursor = a;
        return;
      }
      const ac = e2.anchor.ch;
      e2.anchor = P(e2.anchor.line, e2.cursor.ch);
      e2.cursor = P(e2.cursor.line, ac);
      e2.curswant = e2.cursor.ch;
    },
    { modes: ["v"] },
  );
  // visual-only edits
  const vOp = (name: string) => (e2: VimEngine) => e2.noremapRun(name);
  e.defineAction("x", vOp("d"), { modes: ["v"] });
  e.defineAction("<Del>", vOp("d"), { modes: ["v"] });
  e.defineAction("s", vOp("c"), { modes: ["v"] });
  e.defineAction(
    "X",
    (e2) => {
      lineify(e2);
      e2.noremapRun("d");
    },
    { modes: ["v"] },
  );
  e.defineAction(
    "D",
    (e2) => {
      if (e2.mode === "visual-block") {
        e2.curswant = Infinity;
        e2.noremapRun("d");
        return;
      }
      lineify(e2);
      e2.noremapRun("d");
    },
    { modes: ["v"] },
  );
  e.defineAction(
    "Y",
    (e2) => {
      if (e2.mode !== "visual-block") lineify(e2);
      e2.noremapRun("y");
    },
    { modes: ["v"] },
  );
  for (const k of ["C", "S", "R"]) {
    e.defineAction(
      k,
      (e2) => {
        if (k === "C" && e2.mode === "visual-block") e2.curswant = Infinity;
        else lineify(e2);
        e2.noremapRun("c");
      },
      { modes: ["v"] },
    );
  }
  e.defineAction("u", vOp("gu"), { modes: ["v"] });
  e.defineAction("U", vOp("gU"), { modes: ["v"] });
  e.defineAction("~", vOp("g~"), { modes: ["v"] });
  e.defineAction(
    "r",
    (e2, c) => {
      const ch = c.args[0];
      if (ch.length > 1) return e2.exitVisual();
      const r = e2.visualRange();
      e2.saveVisual();
      e2.mode = "normal";
      e2.startChange();
      transformRange(e2, r, (s) => s.replace(/[^\n]/g, ch));
      e2.endChange();
      e2.setCursor(r.block ? P(r.from.line, r.block.left) : r.linewise ? P(r.from.line, 0) : r.from);
    },
    { modes: ["v"], args: 1 },
  );
  e.defineAction(
    "J",
    (e2, c) => {
      const a = Math.min(e2.anchor.line, e2.cursor.line);
      const b = Math.max(e2.anchor.line, e2.cursor.line, a + 1);
      e2.saveVisual();
      e2.mode = "normal";
      e2.startChange();
      const col = joinLines(e2, a, Math.min(e2.doc.lines - 1, b), true);
      e2.endChange();
      e2.setCursor(P(a, col));
      void c;
    },
    { modes: ["v"] },
  );
  e.defineAction(
    "gJ",
    (e2) => {
      const a = Math.min(e2.anchor.line, e2.cursor.line);
      const b = Math.max(e2.anchor.line, e2.cursor.line, a + 1);
      e2.saveVisual();
      e2.mode = "normal";
      e2.startChange();
      const col = joinLines(e2, a, Math.min(e2.doc.lines - 1, b), false);
      e2.endChange();
      e2.setCursor(P(a, col));
    },
    { modes: ["v"] },
  );
  const vPut = (keepReg: boolean) => (e2: VimEngine, c: { count: number; reg: string | null }) => {
    const reg = e2.readRegister(c.reg);
    if (!reg) return e2.exitVisual();
    const regCopy = { ...reg };
    const range = e2.visualRange();
    const mode = e2.mode;
    e2.saveVisual();
    e2.mode = "normal";
    e2.startChange();
    const removed = e2.rangeText(range);
    let at = e2.deleteRange(range);
    if (range.linewise && !regCopy.linewise) {
      // replacing lines with characters: put on its own line
      const wasLast = range.from.line > e2.doc.lines - 1 || (range.from.line === 0 && e2.doc.lines === 1 && e2.doc.len(0) === 0);
      if (wasLast && e2.doc.lines === 1 && e2.doc.len(0) === 0) {
        e2.replace(regCopy.text, P(0, 0));
        e2.setCursor(P(0, Math.max(0, regCopy.text.length - 1)));
      } else {
        const l = range.from.line;
        if (l >= e2.doc.lines) {
          e2.replace("\n" + regCopy.text, P(e2.doc.lines - 1, e2.doc.len(e2.doc.lines - 1)));
          e2.setCursor(P(e2.doc.lines - 1, Math.max(0, regCopy.text.length - 1)));
        } else {
          e2.replace(regCopy.text + "\n", P(l, 0));
          e2.setCursor(P(l, Math.max(0, regCopy.text.length - 1)));
        }
      }
    } else if (!range.linewise && regCopy.linewise) {
      // characters replaced by lines: split and put the lines between
      const l = at.line;
      e2.replace("\n" + regCopy.text, P(l, range.from.ch));
      e2.setCursor(P(l + 1, e2.doc.firstNonBlank(l + 1)));
    } else if (range.linewise) {
      const l = range.from.line;
      if (l >= e2.doc.lines || (e2.doc.lines === 1 && e2.doc.len(0) === 0 && range.from.line === 0 && range.to.line >= 0 && at.line === 0 && removed.text.split("\n").length - 1 >= 1 && false)) {
        e2.replace("\n" + regCopy.text.replace(/\n$/, ""), P(e2.doc.lines - 1, e2.doc.len(e2.doc.lines - 1)));
      } else if (e2.doc.lines === 1 && e2.doc.len(0) === 0 && range.from.line === 0) {
        e2.replace(regCopy.text.replace(/\n$/, ""), P(0, 0));
      } else if (range.from.line > e2.doc.lines - 1 || cmpPos(at, P(range.from.line - 1, at.ch)) === 0) {
        e2.replace("\n" + regCopy.text.replace(/\n$/, ""), P(e2.doc.lines - 1, e2.doc.len(e2.doc.lines - 1)));
      } else e2.replace(regCopy.text, P(l, 0));
      e2.setCursor(P(l, e2.doc.firstNonBlank(Math.min(l, e2.doc.lines - 1))));
    } else {
      putRegister(e2, regCopy, false, c.count, false, at);
      at = e2.cursor;
    }
    if (!keepReg) e2.storeRegister(c.reg && c.reg !== '"' ? null : null, removed, "delete");
    e2.endChange();
    void mode;
  };
  e.defineAction("p", vPut(false), { modes: ["v"] });
  e.defineAction("P", vPut(true), { modes: ["v"] });
  e.defineAction(
    "I",
    (e2) => {
      if (e2.mode !== "visual-block") {
        const l = Math.min(e2.anchor.line, e2.cursor.line);
        e2.saveVisual();
        e2.mode = "normal";
        e2.enterInsert("I", 1, P(l, e2.mode === "normal" ? e2.doc.firstNonBlank(l) : 0));
        return;
      }
      const r = e2.visualRange();
      e2.saveVisual();
      e2.mode = "normal";
      e2.enterInsert("I", 1, P(r.from.line, r.block!.left));
      e2.insertState!.block = { lines: [r.from.line, r.to.line], col: r.block!.left, left: r.block!.left, append: false, toEol: false };
    },
    { modes: ["v"] },
  );
  e.defineAction(
    "A",
    (e2) => {
      if (e2.mode !== "visual-block") {
        const r = e2.visualRange();
        e2.saveVisual();
        e2.mode = "normal";
        const at = r.linewise ? P(r.to.line, e2.doc.len(r.to.line)) : r.to;
        e2.enterInsert("A", 1, at);
        return;
      }
      const r = e2.visualRange();
      const toEol = r.block!.right === Infinity;
      const col = toEol ? e2.doc.len(r.from.line) : r.block!.right;
      e2.saveVisual();
      e2.mode = "normal";
      const firstLen = e2.doc.len(r.from.line);
      if (!toEol && firstLen < col) e2.replace(" ".repeat(col - firstLen), P(r.from.line, firstLen));
      e2.enterInsert("A", 1, P(r.from.line, col));
      e2.insertState!.block = { lines: [r.from.line, r.to.line], col, left: r.block!.left, append: true, toEol };
    },
    { modes: ["v"] },
  );
  e.defineAction(
    ":",
    (e2) => {
      const fromVisual = e2.mode.startsWith("visual");
      if (fromVisual) {
        e2.saveVisual();
        e2.mode = "normal";
      }
      e2.openCmdline(":", (text) => {
        if (text.trim()) e2.cmdHistory.push(text);
        e2.ex(text);
      }, fromVisual ? "'<,'>" : "");
    },
    { modes: ["n", "v"] },
  );
  e.defineAction("<C-c>", (e2) => e2.exitVisual(), { modes: ["v"] });

  // --- marks, jumps, registers, macros
  e.defineAction("m", (e2, c) => e2.setMarkRaw(c.args[0], e2.cursor), { args: 1 });
  e.defineAction(
    "q",
    (e2, c) => {
      if (e2.recording) return;
      const reg = c.args[0];
      if (!/[a-zA-Z0-9"]/.test(reg)) return;
      e2.recording = { reg, keys: [] };
    },
    { args: (a) => true && a.length >= 1 },
  );
  e.defineAction(
    "@",
    (e2, c) => {
      const reg = c.args[0] === ":" ? ":" : c.args[0];
      if (reg === ":") {
        const last = e2.cmdHistory[e2.cmdHistory.length - 1];
        if (last) for (let i = 0; i < c.count; i++) e2.ex(last);
        return;
      }
      e2.playMacro(reg, c.count);
    },
    { args: 1 },
  );
  const jumpBy = (dir: number) => (e2: VimEngine, c: { count: number }) => {
    if (dir < 0 && e2.jumpIdx === e2.jumps.length) {
      e2.jumps.push({ ...e2.cursor });
    }
    const idx = Math.max(0, Math.min(e2.jumps.length - 1, e2.jumpIdx + dir * c.count - (dir < 0 && e2.jumpIdx === e2.jumps.length - 1 ? 0 : 0)));
    const target = e2.jumps[dir < 0 ? Math.max(0, e2.jumpIdx - c.count) : Math.min(e2.jumps.length - 1, e2.jumpIdx + c.count)];
    void idx;
    if (!target) return;
    e2.jumpIdx = dir < 0 ? Math.max(0, e2.jumpIdx - c.count) : Math.min(e2.jumps.length - 1, e2.jumpIdx + c.count);
    e2.setCursor(e2.doc.clip(target));
  };
  e.defineAction("<C-o>", jumpBy(-1));
  e.defineAction("<C-i>", jumpBy(1));
  e.defineAction("<Tab>", jumpBy(1));

  // --- increment
  const incr = (sign: number) => (e2: VimEngine, c: { count: number }) => {
    const l = e2.cursor.line;
    const s = e2.doc.line(l);
    const re = /0[xX][0-9a-fA-F]+|0[bB][01]+|-?\d+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      if (m.index + m[0].length > e2.cursor.ch) {
        let txt = m[0];
        let start = m.index;
        // a minus sign only counts when not preceded by a word char
        if (txt.startsWith("-") && start > 0 && /\w/.test(s[start - 1])) {
          txt = txt.slice(1);
          start++;
        }
        let out: string;
        if (/^0[xX]/.test(txt)) {
          const v = (parseInt(txt.slice(2), 16) + sign * c.count) >>> 0;
          const hex = v.toString(16).padStart(txt.length - 2, "0");
          out = txt.slice(0, 2) + (/[A-F]/.test(txt) ? hex.toUpperCase() : hex);
        } else if (/^0[bB]/.test(txt)) {
          const v = Math.max(0, parseInt(txt.slice(2), 2) + sign * c.count);
          out = txt.slice(0, 2) + v.toString(2).padStart(txt.length - 2, "0");
        } else out = String(parseInt(txt, 10) + sign * c.count);
        e2.replace(out, P(l, start), P(l, start + txt.length));
        e2.setCursor(P(l, start + out.length - 1));
        return;
      }
    }
  };
  e.defineAction("<C-a>", incr(1), { change: true });
  e.defineAction("<C-x>", incr(-1), { change: true });

  // --- scrolling
  const scroll = (frac: number) => (e2: VimEngine, c: { count: number; hasCount: boolean }) => {
    const v = e2.host.visibleLines?.() ?? { top: 0, bottom: Math.min(e2.doc.lines - 1, 40) };
    const page = Math.max(1, v.bottom - v.top);
    const n = c.hasCount && Math.abs(frac) === 0.5 ? c.count : Math.max(1, Math.round(page * Math.abs(frac))) * (Math.abs(frac) === 1 ? c.count : 1);
    const l = Math.max(0, Math.min(e2.doc.lines - 1, e2.cursor.line + Math.sign(frac) * n));
    e2.setCursor(P(l, e2.doc.firstNonBlank(l)));
    e2.host.scrollTo?.(Math.max(0, v.top + Math.sign(frac) * n), "top");
  };
  e.defineAction("<C-d>", scroll(0.5), { modes: ["n", "v"] });
  e.defineAction("<C-u>", scroll(-0.5), { modes: ["n", "v"] });
  e.defineAction("<C-f>", scroll(1), { modes: ["n", "v"] });
  e.defineAction("<C-b>", scroll(-1), { modes: ["n", "v"] });
  e.defineAction("<C-e>", (e2, c) => {
    const v = e2.host.visibleLines?.();
    if (v) e2.host.scrollTo?.(v.top + c.count, "top");
  }, { modes: ["n", "v"] });
  e.defineAction("<C-y>", (e2, c) => {
    const v = e2.host.visibleLines?.();
    if (v) e2.host.scrollTo?.(Math.max(0, v.top - c.count), "top");
  }, { modes: ["n", "v"] });
  for (const [k, w, fnb] of [
    ["zz", "center", false],
    ["zt", "top", false],
    ["zb", "bottom", false],
    ["z.", "center", true],
    ["z<CR>", "top", true],
    ["z-", "bottom", true],
  ] as const) {
    e.defineAction(
      k,
      (e2) => {
        e2.host.scrollTo?.(e2.cursor.line, w);
        if (fnb) e2.setCursor(P(e2.cursor.line, e2.doc.firstNonBlank(e2.cursor.line)));
      },
      { modes: ["n", "v"] },
    );
  }

  // --- ex shortcuts
  e.defineAction("&", (e2) => e2.ex("s"), { change: true });
  e.defineAction("g&", (e2) => e2.ex("%s//~/&"), { change: true });
  e.defineAction("ZZ", (e2) => e2.ex("x"));
  e.defineAction("ZQ", (e2) => e2.ex("q!"));
  e.defineAction("<C-g>", (e2) => e2.setMessage(`line ${e2.cursor.line + 1} of ${e2.doc.lines}`));
  e.defineAction("<C-l>", (e2) => {
    e2.hlsearch = false;
  });
  void d;
}

/** Turns a charwise or blockwise visual selection into a linewise one. */
function lineify(e: VimEngine) {
  e.mode = "visual-line";
}

export function joinLines(e: VimEngine, a: number, b: number, spaces: boolean): number {
  let col = 0;
  for (let k = a; k < b; k++) {
    const cur = e.doc.line(a);
    const next = e.doc.line(a + 1);
    if (!spaces) {
      e.replace("", P(a, cur.length), P(a + 1, 0));
      col = cur.length;
      continue;
    }
    const trimmed = next.replace(/^\s+/, "");
    let sep = " ";
    if (trimmed === "" || trimmed.startsWith(")")) sep = "";
    if (/\s$/.test(cur)) sep = "";
    if (cur.length === 0) sep = "";
    const lead = next.length - trimmed.length;
    e.replace(sep, P(a, cur.length), P(a + 1, lead));
    col = sep ? cur.length : Math.max(0, cur.length - (trimmed === "" ? 1 : 0));
    if (!sep && trimmed !== "") col = cur.length;
  }
  return col;
}

export function putRegister(e: VimEngine, r: { text: string; linewise: boolean; blockwise?: boolean }, after: boolean, count: number, gp: boolean, at?: Pos) {
  const cur = at ?? e.cursor;
  if (r.blockwise) {
    const rows = r.text.split("\n");
    const width = Math.max(...rows.map((s) => s.length));
    const col = after && e.doc.len(cur.line) ? cur.ch + 1 : cur.ch;
    for (let i = 0; i < rows.length; i++) {
      const l = cur.line + i;
      if (l >= e.doc.lines) e.replace("\n", P(e.doc.lines - 1, e.doc.len(e.doc.lines - 1)));
      const len = e.doc.len(l);
      const pad = len < col ? " ".repeat(col - len) : "";
      const isLastCol = col >= len;
      const piece = (rows[i] + (isLastCol ? "" : " ".repeat(width - rows[i].length))).repeat(count);
      e.replace(pad + piece, P(l, Math.min(col, len)));
    }
    e.setCursor(P(cur.line, col));
    return;
  }
  if (r.linewise) {
    const body = r.text.replace(/\n$/, "");
    const text = Array(count).fill(body).join("\n");
    const n = text.split("\n").length;
    let first: number;
    if (after) {
      const l = cur.line;
      e.replace("\n" + text, P(l, e.doc.len(l)));
      first = l + 1;
    } else {
      e.replace(text + "\n", P(cur.line, 0));
      first = cur.line;
    }
    if (gp) e.setCursor(P(Math.min(e.doc.lines - 1, first + n), 0));
    else e.setCursor(P(first, e.doc.firstNonBlank(first)));
    return;
  }
  const text = r.text.repeat(count);
  const len = e.doc.len(cur.line);
  const col = after && len > 0 ? Math.min(len, cur.ch + 1) : cur.ch;
  const p = P(cur.line, col);
  e.replace(text, p);
  const lines = text.split("\n");
  if (lines.length > 1) {
    if (gp) e.setCursor(P(cur.line + lines.length - 1, lines[lines.length - 1].length), true);
    else e.setCursor(p);
    if (!gp) e.setCursor(P(cur.line, col));
  } else if (gp) e.setCursor(P(cur.line, col + text.length), true);
  else e.setCursor(P(cur.line, col + text.length - 1));
}

// =======================================================================================
// Insert-mode keys

function insertKeys(e: VimEngine) {
  const K = e.insertKeys;
  K.set("<CR>", (e2) => e2.newlineInInsert());
  K.set("<C-j>", (e2) => e2.newlineInInsert());
  K.set("<C-m>", (e2) => e2.newlineInInsert());
  K.set("<BS>", (e2) => {
    const st = e2.insertState!;
    const c = e2.cursor;
    if (e2.mode === "replace") {
      // restore replaced characters
      if (c.ch === 0) return;
      const orig = st.replaced.pop();
      if (orig === undefined) {
        e2.cursor = P(c.line, c.ch - 1);
        return;
      }
      e2.replace(orig, P(c.line, c.ch - 1), P(c.line, c.ch));
      e2.cursor = P(c.line, c.ch - 1);
      return;
    }
    if (c.ch > 0) {
      e2.replace("", P(c.line, c.ch - 1), c);
      e2.cursor = P(c.line, c.ch - 1);
      st.text = st.text.slice(0, -1);
    } else if (c.line > 0) {
      const len = e2.doc.len(c.line - 1);
      e2.replace("", P(c.line - 1, len), c);
      e2.cursor = P(c.line - 1, len);
    }
  });
  K.set("<C-h>", K.get("<BS>")!);
  K.set("<Del>", (e2) => {
    const c = e2.cursor;
    if (c.ch < e2.doc.len(c.line)) e2.replace("", c, P(c.line, c.ch + 1));
    else if (c.line + 1 < e2.doc.lines) e2.replace("", c, P(c.line + 1, 0));
  });
  K.set("<C-w>", (e2) => {
    const c = e2.cursor;
    const st = e2.insertState!;
    if (c.ch === 0) {
      if (c.line > 0) {
        const len = e2.doc.len(c.line - 1);
        e2.replace("", P(c.line - 1, len), c);
        e2.cursor = P(c.line - 1, len);
      }
      return;
    }
    const s = e2.doc.line(c.line);
    let i = c.ch;
    while (i > 0 && /\s/.test(s[i - 1])) i--;
    if (i > 0) {
      const k = e2.doc.cls(s[i - 1]);
      while (i > 0 && e2.doc.cls(s[i - 1]) === k && !/\s/.test(s[i - 1])) i--;
    }
    // stop at the insert start first (backspace=start lets it go further next time)
    if (st.start.line === c.line && st.start.ch < c.ch && i < st.start.ch) i = st.start.ch;
    e2.replace("", P(c.line, i), c);
    e2.cursor = P(c.line, i);
  });
  K.set("<C-u>", (e2) => {
    const c = e2.cursor;
    const st = e2.insertState!;
    const s = e2.doc.line(c.line);
    const ind = /^\s*/.exec(s)![0].length;
    let to = st.start.line === c.line && st.start.ch < c.ch ? st.start.ch : ind < c.ch ? ind : 0;
    if (to >= c.ch) to = 0;
    e2.replace("", P(c.line, to), c);
    e2.cursor = P(c.line, to);
  });
  K.set("<Tab>", (e2) => {
    if (e2.opts.expandtab) {
      const ts = e2.opts.tabstop;
      e2.typeChar(" ".repeat(ts - (e2.cursor.ch % ts)));
    } else e2.typeChar("\t");
  });
  K.set("<C-t>", (e2) => {
    const before = e2.doc.len(e2.cursor.line);
    shiftLine(e2, e2.cursor.line, 1);
    e2.cursor = P(e2.cursor.line, e2.cursor.ch + e2.doc.len(e2.cursor.line) - before);
  });
  K.set("<C-d>", (e2) => {
    const before = e2.doc.len(e2.cursor.line);
    shiftLine(e2, e2.cursor.line, -1);
    e2.cursor = P(e2.cursor.line, Math.max(0, e2.cursor.ch + e2.doc.len(e2.cursor.line) - before));
  });
  const move = (dl: number, dc: number) => (e2: VimEngine) => {
    const c = e2.cursor;
    const line = Math.max(0, Math.min(e2.doc.lines - 1, c.line + dl));
    const ch = dl ? Math.min(c.ch, e2.doc.len(line)) : Math.max(0, Math.min(e2.doc.len(line), c.ch + dc));
    e2.cursor = P(line, ch);
    const st = e2.insertState!;
    st.start = { ...e2.cursor };
    st.count = 1;
  };
  K.set("<Left>", move(0, -1));
  K.set("<Right>", move(0, 1));
  // insert mode: by screen lines too when displayJk is on
  const arrow = (dir: 1 | -1) => (e2: VimEngine) => {
    const q = e2.displayJk && e2.host.moveDisplayLine ? e2.host.moveDisplayLine(e2.cursor, dir) : null;
    if (!q) return move(dir, 0)(e2);
    e2.cursor = P(q.line, Math.min(q.ch, e2.doc.len(q.line)));
    const st = e2.insertState!;
    st.start = { ...e2.cursor };
    st.count = 1;
  };
  K.set("<Up>", arrow(-1));
  K.set("<Down>", arrow(1));
  K.set("<Home>", (e2) => (e2.cursor = P(e2.cursor.line, 0)));
  K.set("<End>", (e2) => (e2.cursor = P(e2.cursor.line, e2.doc.len(e2.cursor.line))));
  K.set("<C-r>", (e2) => {
    e2.keyHook = (k) => {
      e2.keyHook = null;
      const r = e2.readRegister(k);
      if (r) {
        const text = r.text;
        const parts = text.split("\n");
        for (let i = 0; i < parts.length; i++) {
          if (i > 0) {
            const c = e2.cursor;
            e2.replace("\n", c);
            e2.cursor = P(c.line + 1, 0);
          }
          if (parts[i]) e2.typeChar(parts[i]);
        }
      }
      return true;
    };
  });
  K.set("<C-v>", (e2) => {
    e2.keyHook = (k) => {
      e2.keyHook = null;
      if (k === "<Tab>") e2.typeChar("\t");
      else if (k.length === 1) e2.typeChar(k);
      return true;
    };
  });
  K.set("<C-o>", (e2) => {
    // one normal-mode command, then back to insert
    const st = e2.insertState!;
    const pos = e2.cursor;
    e2.insertState!.typed.pop();
    e2.mode = "normal";
    const atEnd = pos.ch >= e2.doc.len(pos.line) && pos.ch > 0;
    e2.curswant = pos.ch;
    e2.cursor = e2.doc.clip(pos);
    e2.oneShotInsert = { st, atEnd, line: pos.line };
  });
  K.set("<C-a>", (e2) => {
    const r = e2.registers.get(".");
    if (r) e2.typeChar(r.text);
  });
  K.set("<C-e>", (e2) => copyFromLine(e2, 1));
  K.set("<C-y>", (e2) => copyFromLine(e2, -1));
}

function copyFromLine(e: VimEngine, dl: number) {
  const l = e.cursor.line + dl;
  if (l < 0 || l >= e.doc.lines) return;
  const ch = e.doc.line(l)[e.cursor.ch];
  if (ch) e.typeChar(ch);
}

export { maxPos, minPos };
