// macOS text navigation beside vim: ⌥ moves by word, ⌘ to the line or document edge,
// ⌥⌫/⌘⌫ delete back to them, ⌥⌦/⌘⌦ forward, and Shift selects (entering visual mode).
//
// Normal, visual and operator-pending modes get them as noremap mappings onto vim motions,
// so counts, d⌥← and . work as they would for b. Insert mode moves and deletes directly with
// macOS's own word rule (letters and digits; punctuation and spaces separate words).

import type { VimEngine } from "./engine.js";
import type { Pos } from "./types.js";

const P = (line: number, ch: number): Pos => ({ line, ch });
const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c);

export function installMacKeys(e: VimEngine) {
  // vim motion for each move; leftward ones select from the character before the insert cursor
  const moves: Record<string, { vim: string; left: boolean }> = {
    "M-Left": { vim: "b", left: true },
    "M-Right": { vim: "e", left: false },
    "D-Left": { vim: "g0", left: true },
    "D-Right": { vim: "g$", left: false },
    "D-Up": { vim: "gg0", left: true },
    "D-Down": { vim: "G$", left: false },
    "M-Up": { vim: "{", left: true },
    "M-Down": { vim: "}", left: false },
  };
  for (const [k, m] of Object.entries(moves)) {
    e.map("nvo", `<${k}>`, m.vim, true);
    e.map("n", `<S-${k}>`, `v${m.vim}`, true);
    e.map("v", `<S-${k}>`, m.vim, true);
    // from insert: leave insert (the cursor steps left onto the last character typed), then select
    e.map("i", `<S-${k}>`, `<Esc>${m.left ? "" : "l"}v${m.vim}`, true);
  }
  const deletes: Record<string, string> = { "M-BS": "db", "D-BS": "d0", "M-Del": "de", "D-Del": "D" };
  for (const [k, vim] of Object.entries(deletes)) {
    e.map("n", `<${k}>`, vim, true);
    e.map("v", `<${k}>`, "d", true);
  }

  // ---------------------------------------------------------------- insert mode
  const d = () => e.doc;
  const wordLeft = (p: Pos): Pos => {
    if (p.ch === 0) return p.line > 0 ? P(p.line - 1, d().len(p.line - 1)) : p;
    const s = d().line(p.line);
    let i = p.ch;
    while (i > 0 && !isWord(s[i - 1])) i--;
    while (i > 0 && isWord(s[i - 1])) i--;
    return P(p.line, i);
  };
  const wordRight = (p: Pos): Pos => {
    const s = d().line(p.line);
    if (p.ch >= s.length) return p.line + 1 < d().lines ? P(p.line + 1, 0) : p;
    let i = p.ch;
    while (i < s.length && !isWord(s[i])) i++;
    while (i < s.length && isWord(s[i])) i++;
    return P(p.line, i);
  };
  const lineStart = (p: Pos): Pos => {
    const q = e.host.displayLineEdge ? e.host.displayLineEdge(p, false) : P(p.line, 0);
    // already at a wrapped row's start: go on to the real line start
    return q.ch === p.ch && q.line === p.line ? P(p.line, 0) : q;
  };
  const lineEnd = (p: Pos): Pos => {
    const len = d().len(p.line);
    if (!e.host.displayLineEdge) return P(p.line, len);
    const q = e.host.displayLineEdge(p, true);
    const ch = Math.min(len, q.ch);
    return ch <= p.ch ? P(p.line, len) : P(p.line, ch);
  };
  const blank = (l: number) => !/\S/.test(d().line(l));
  const paraUp = (p: Pos): Pos => {
    let l = p.ch > 0 && !blank(p.line) ? p.line : p.line - 1;
    while (l > 0 && blank(l)) l--;
    while (l > 0 && !blank(l - 1)) l--;
    return P(Math.max(0, l), 0);
  };
  const paraDown = (p: Pos): Pos => {
    let l = p.line;
    while (l < d().lines - 1 && blank(l)) l++;
    while (l < d().lines - 1 && !blank(l + 1)) l++;
    return P(l, d().len(l));
  };
  const K = e.insertKeys;
  const go = (to: (p: Pos) => Pos) => (e2: VimEngine) => {
    e2.cursor = to(e2.cursor);
    // like the arrow keys: what follows is a new insert for undo and .
    const st = e2.insertState;
    if (st) {
      st.start = { ...e2.cursor };
      st.count = 1;
    }
  };
  K.set("<M-Left>", go(wordLeft));
  K.set("<M-Right>", go(wordRight));
  K.set("<D-Left>", go(lineStart));
  K.set("<D-Right>", go(lineEnd));
  K.set("<D-Up>", go(() => P(0, 0)));
  K.set("<D-Down>", go(() => P(d().lines - 1, d().len(d().lines - 1))));
  K.set("<M-Up>", go(paraUp));
  K.set("<M-Down>", go(paraDown));
  const cut = (to: (p: Pos) => Pos) => (e2: VimEngine) => {
    const c = e2.cursor;
    const t = to(c);
    const before = t.line < c.line || (t.line === c.line && t.ch < c.ch);
    const [a, b] = before ? [t, c] : [c, t];
    if (a.line === b.line && a.ch === b.ch) return;
    e2.replace("", a, b);
    e2.cursor = a;
  };
  K.set("<M-BS>", cut(wordLeft));
  K.set("<D-BS>", cut((p) => (p.ch === 0 && p.line > 0 ? P(p.line - 1, d().len(p.line - 1)) : lineStart(p))));
  K.set("<M-Del>", cut(wordRight));
  K.set("<D-Del>", cut((p) => (p.ch >= d().len(p.line) && p.line + 1 < d().lines ? P(p.line + 1, 0) : P(p.line, d().len(p.line)))));
}
