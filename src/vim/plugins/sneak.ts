// sneak: s{c}{c} forward, S{c}{c} backward, z{c}{c} after an operator, s/Z in visual,
// ; and , repeat the last sneak (or f/t when that was more recent). s{c}<CR> sneaks to one
// character. Case-sensitive like vim-sneak's default.

import type { MotionCtx, MotionResult, VimEngine } from "../engine.js";
import type { Pos } from "../types.js";

export function installSneak(e: VimEngine) {
  let last: { needle: string; forward: boolean } | null = null;
  let lastWasSneak = false;

  const spec = (a: string[]) => a.length >= 2 || a[0] === "<Esc>" || a[0] === "<CR>";
  const needleOf = (a: string[]): string | null => {
    if (a[0] === "<Esc>" || a[1] === "<Esc>") return null;
    if (a[0] === "<CR>") return last?.needle ?? null; // s<CR> repeats
    if (a[1] === "<CR>") return a[0];
    return a[0] + a[1];
  };

  const find = (needle: string, from: Pos, forward: boolean, count: number): Pos | null => {
    let p = from;
    for (let n = 0; n < count; n++) {
      const hit = forward ? findForward(e, needle, p) : findBackward(e, needle, p);
      if (!hit) return null;
      p = hit;
    }
    return p;
  };

  const sneak = (forward: boolean, exclusiveInOp: boolean) => (c: MotionCtx): MotionResult | null => {
    const needle = needleOf(c.args);
    if (!needle) return null;
    last = { needle, forward };
    lastWasSneak = true;
    const p = find(needle, e.cursor, forward, c.count);
    if (!p) {
      e.setMessage(`not found: ${needle}`, "error");
      return null;
    }
    return { pos: p, jump: true, inclusive: c.op ? !exclusiveInOp && forward : false };
  };

  e.defineMotion("s", sneak(true, true), { args: spec, op: false });
  e.defineMotion("S", sneak(false, true), { args: spec, op: false, visual: false });
  e.defineMotion("Z", sneak(false, true), { args: spec, op: false, normal: false });
  e.defineMotion("z", sneak(true, true), { args: spec, normal: false, visual: false });
  e.defineMotion("Z", sneak(false, true), { args: spec, normal: false, visual: false });

  // f/t record that they were last; wrap the core definitions
  for (const k of ["f", "F", "t", "T"]) {
    for (const table of [e.normal, e.visual, e.opPending]) {
      const def = table.get(k);
      if (def && def.kind === "motion") {
        const orig = def.fn;
        def.fn = (c, eng) => {
          lastWasSneak = false;
          return orig(c, eng);
        };
      }
    }
  }
  const repeat = (reverse: boolean) => {
    const coreSemi = e.normal.get(reverse ? "," : ";");
    return (c: MotionCtx, eng: VimEngine): MotionResult | null => {
      if (!lastWasSneak || !last) return coreSemi && coreSemi.kind === "motion" ? coreSemi.fn(c, eng) : null;
      const fwd = last.forward !== reverse;
      const p = find(last.needle, e.cursor, fwd, c.count);
      return p ? { pos: p, jump: true, inclusive: false } : null;
    };
  };
  const semi = repeat(false);
  const comma = repeat(true);
  e.defineMotion(";", semi);
  e.defineMotion(",", comma);
}

function findForward(e: VimEngine, needle: string, from: Pos): Pos | null {
  for (let l = from.line; l < e.doc.lines; l++) {
    const s = e.doc.line(l);
    const i = s.indexOf(needle, l === from.line ? from.ch + 1 : 0);
    if (i >= 0) return { line: l, ch: i };
  }
  return null;
}

function findBackward(e: VimEngine, needle: string, from: Pos): Pos | null {
  for (let l = from.line; l >= 0; l--) {
    const s = e.doc.line(l);
    const start = l === from.line ? from.ch - 1 : s.length;
    if (start < 0) continue;
    const i = s.lastIndexOf(needle, start);
    if (i >= 0) return { line: l, ch: i };
  }
  return null;
}
