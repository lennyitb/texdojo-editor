// easymotion: <Leader><Leader> then w b e ge W B E gE j k f{c} F{c} t{c} T{c} s{c} n N.
// Targets get labels (nearest first, two-key labels when there are more targets than keys);
// typing a label jumps there. Works after an operator too (d<Leader><Leader>w).

import type { MotionCtx, MotionResult, VimEngine } from "../engine.js";
import { cmpPos, type Pos } from "../types.js";

export const LABEL_KEYS = "asdghklqwertyuiopzxcvbnmfj;";

/** Labels for n targets: single keys for the nearest, two-key labels for the rest. */
export function makeLabels(n: number, keys = LABEL_KEYS): string[] {
  const k = keys.length;
  if (n <= k) return [...keys.slice(0, n)];
  let m = 1;
  while (k - m + m * k < n && m < k) m++;
  const singles = [...keys.slice(0, k - m)];
  const out = [...singles];
  for (const p of keys.slice(k - m)) for (const q of keys) out.push(p + q);
  return out.slice(0, n);
}

type TargetFn = (e: VimEngine, arg: string | null) => Pos[];

export function installEasymotion(e: VimEngine, keys = LABEL_KEYS) {
  const visible = (e2: VimEngine) => {
    const v = e2.host.visibleLines?.() ?? { top: 0, bottom: e2.doc.lines - 1 };
    return { top: Math.max(0, v.top), bottom: Math.min(e2.doc.lines - 1, v.bottom) };
  };
  const walk = (e2: VimEngine, step: (p: Pos) => Pos, forward: boolean): Pos[] => {
    const v = visible(e2);
    const out: Pos[] = [];
    let p = e2.cursor;
    for (let i = 0; i < 2000; i++) {
      const q = step(p);
      if (cmpPos(q, p) === 0) break;
      if (q.line > v.bottom || q.line < v.top) break;
      if (forward ? cmpPos(q, e2.cursor) <= 0 : cmpPos(q, e2.cursor) >= 0) break;
      if (q.ch >= e2.doc.len(q.line) && e2.doc.len(q.line) > 0) break;
      out.push(q);
      p = q;
    }
    return out;
  };
  const chars = (e2: VimEngine, c: string, dir: 1 | -1 | 0, offset: number): Pos[] => {
    const v = visible(e2);
    const out: Pos[] = [];
    for (let l = v.top; l <= v.bottom; l++) {
      const s = e2.doc.line(l);
      for (let i = s.indexOf(c); i >= 0; i = s.indexOf(c, i + 1)) {
        const p = { line: l, ch: i + offset };
        const cmp = cmpPos({ line: l, ch: i }, e2.cursor);
        if (cmp === 0 || (dir === 1 && cmp < 0) || (dir === -1 && cmp > 0)) continue;
        if (p.ch < 0 || p.ch >= Math.max(1, s.length)) continue;
        out.push(p);
      }
    }
    return out;
  };
  const lines = (dir: 1 | -1) => (e2: VimEngine): Pos[] => {
    const v = visible(e2);
    const out: Pos[] = [];
    for (let l = e2.cursor.line + dir; l >= v.top && l <= v.bottom; l += dir) out.push({ line: l, ch: e2.doc.firstNonBlank(l) });
    return out;
  };
  const matches = (forward: boolean) => (e2: VimEngine): Pos[] => {
    if (!e2.lastSearch) return [];
    const re = e2.regex(e2.lastSearch.pattern);
    if (!re) return [];
    const v = visible(e2);
    const out: Pos[] = [];
    for (let l = v.top; l <= v.bottom; l++) {
      const s = e2.doc.line(l);
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(s))) {
        const p = { line: l, ch: m.index };
        const cmp = cmpPos(p, e2.cursor);
        if ((forward && cmp > 0) || (!forward && cmp < 0)) out.push(p);
        if (m[0].length === 0) re.lastIndex++;
      }
    }
    return out;
  };

  const defs: [string, TargetFn, boolean, boolean][] = [
    // keys, targets, needs a char, inclusive with an operator
    ["w", (e2) => walk(e2, (p) => e2.doc.wordForward(p, false), true), false, false],
    ["W", (e2) => walk(e2, (p) => e2.doc.wordForward(p, true), true), false, false],
    ["b", (e2) => walk(e2, (p) => e2.doc.wordBack(p, false), false), false, false],
    ["B", (e2) => walk(e2, (p) => e2.doc.wordBack(p, true), false), false, false],
    ["e", (e2) => walk(e2, (p) => e2.doc.wordEnd(p, false), true), false, true],
    ["E", (e2) => walk(e2, (p) => e2.doc.wordEnd(p, true), true), false, true],
    ["ge", (e2) => walk(e2, (p) => e2.doc.wordEndBack(p, false), false), false, true],
    ["gE", (e2) => walk(e2, (p) => e2.doc.wordEndBack(p, true), false), false, true],
    ["j", lines(1), false, false],
    ["k", lines(-1), false, false],
    ["f", (e2, c) => chars(e2, c!, 1, 0), true, true],
    ["F", (e2, c) => chars(e2, c!, -1, 0), true, false],
    ["t", (e2, c) => chars(e2, c!, 1, -1), true, true],
    ["T", (e2, c) => chars(e2, c!, -1, 1), true, false],
    ["s", (e2, c) => chars(e2, c!, 0, 0), true, true],
    ["n", matches(true), false, false],
    ["N", matches(false), false, false],
  ];

  for (const [k, targetsOf, needsChar, inclusive] of defs) {
    let current: { targets: Pos[]; labels: string[] } | null = null;
    const compute = (e2: VimEngine, args: string[]) => {
      const arg = needsChar ? args[0] : null;
      const ts = targetsOf(e2, arg).sort((a, b) => dist(e2.cursor, a) - dist(e2.cursor, b));
      const labels = makeLabels(ts.length, e2.labelKeys || keys);
      // a short letter list can't label everything with two keys: keep the nearest it can
      current = { targets: ts.slice(0, labels.length), labels };
      return current;
    };
    const typed = (args: string[]) => args.slice(needsChar ? 1 : 0).join("");
    const spec = (args: string[]) => {
      if (args.includes("<Esc>")) return true;
      if (needsChar && args.length < 1) return false;
      if (!current) return false;
      const t = typed(args);
      if (!t) return current.targets.length <= 1 && (!needsChar || args.length >= 1);
      if (current.labels.includes(t)) return true;
      return !current.labels.some((l) => l.startsWith(t));
    };
    const onArgs = (e2: VimEngine, args: string[]) => {
      if (needsChar && args.length < 1) {
        e2.setMessage("easymotion: target char");
        return;
      }
      if (!current || (needsChar && args.length === 1) || (!needsChar && args.length === 0)) compute(e2, args);
      const t = typed(args);
      const cur = current!;
      const shown = cur.targets
        .map((pos, i) => ({ pos, label: cur.labels[i] }))
        .filter((x) => x.label.startsWith(t))
        .map((x) => ({ pos: x.pos, label: x.label.slice(t.length) }));
      const v = visible(e2);
      e2.showLabels(shown, { from: v.top, to: v.bottom });
    };
    const motion = (c: MotionCtx, e2: VimEngine): MotionResult | null => {
      e2.clearLabels();
      const cur = current;
      current = null;
      if (!cur || c.args.includes("<Esc>")) return null;
      const t = typed(c.args);
      const i = t ? cur.labels.indexOf(t) : cur.targets.length === 1 ? 0 : -1;
      if (i < 0) return null;
      return { pos: cur.targets[i], jump: true, inclusive, linewise: (k === "j" || k === "k") && !!c.op };
    };
    // When the only arg needed is the label, there may be exactly one target: the spec
    // above can't know until compute ran, so compute in onArgs (called before any key).
    e.defineMotion(`<leader><leader>${k}`, motion, { args: spec, onArgs });
  }
}

function dist(a: Pos, b: Pos) {
  return Math.abs(a.line - b.line) * 1000 + Math.abs(a.ch - b.ch);
}
