// commentary: gc{motion}, gcc, gc in visual, gcu. Follows vim-commentary: comments go after
// the smallest indent of the block, blank lines are left alone, and a block that is already
// all comments is uncommented.

import type { Range, VimEngine } from "../engine.js";

export interface CommentaryOptions {
  /** printf-style, like 'commentstring'. */
  commentstring: string;
}

export function installCommentary(e: VimEngine, opts: CommentaryOptions = { commentstring: "%%s" }) {
  const surroundings = (): [string, string] => {
    // vim-commentary adds a space: "%%s" -> "% " and ""
    const cs = opts.commentstring.replace(/(\S)%s/, "$1 %s").replace(/%s(\S)/, "%s $1");
    const [l, r = ""] = cs.split("%s");
    return [l, r];
  };

  const toggle = (e2: VimEngine, a: number, b: number) => {
    const [l, r] = surroundings();
    const lt = l.trimEnd();
    const rt = r.trimStart();
    let uncomment = true;
    let indent: string | null = null;
    for (let n = a; n <= b; n++) {
      const s = e2.doc.line(n);
      if (!/\S/.test(s)) continue;
      const ind = /^\s*/.exec(s)![0];
      if (indent === null || ind.length < indent.length) indent = ind;
      const body = s.slice(ind.length);
      if (!(body.startsWith(lt) && body.trimEnd().endsWith(rt))) uncomment = false;
    }
    if (indent === null) return;
    for (let n = a; n <= b; n++) {
      const s = e2.doc.line(n);
      if (!/\S/.test(s)) continue;
      let out: string;
      if (uncomment) {
        const ind = /^\s*/.exec(s)![0];
        let body = s.slice(ind.length);
        body = body.startsWith(l) ? body.slice(l.length) : body.slice(lt.length);
        if (rt) {
          const t = body.trimEnd();
          body = t.endsWith(r) ? t.slice(0, -r.length) : t.slice(0, -rt.length);
        }
        out = ind + body;
      } else {
        out = indent + l + s.slice(indent.length) + r;
      }
      if (out !== s) e2.replace(out, { line: n, ch: 0 }, { line: n, ch: s.length });
    }
  };

  e.defineOperator(
    "gc",
    (e2, r: Range) => {
      const col = e2.cursor.ch;
      const b = r.linewise ? r.to.line : r.to.ch === 0 && r.to.line > r.from.line ? r.to.line - 1 : r.to.line;
      toggle(e2, r.from.line, b);
      return e2.doc.clip({ line: r.from.line, ch: col });
    },
    { lineKeys: ["gcc"] },
  );
  // gcu: uncomment the adjacent commented lines
  e.defineAction(
    "gcu",
    (e2) => {
      const [l] = surroundings();
      const lt = l.trimEnd();
      const isC = (n: number) => n >= 0 && n < e2.doc.lines && e2.doc.line(n).trimStart().startsWith(lt);
      if (!isC(e2.cursor.line)) return;
      let a = e2.cursor.line;
      let b = a;
      while (isC(a - 1)) a--;
      while (isC(b + 1)) b++;
      toggle(e2, a, b);
    },
    { change: true },
  );
  e.defineEx("Commentary", (e2, range) => {
    const r = range ?? [e2.cursor.line, e2.cursor.line];
    e2.startChange();
    toggle(e2, r[0], r[1]);
    e2.endChange();
  });
  return { setCommentstring: (cs: string) => (opts.commentstring = cs) };
}
