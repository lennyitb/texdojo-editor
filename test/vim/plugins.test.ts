// Plugin behaviour, written from the plugins' documentation (vim-surround, vim-commentary,
// vim-sneak, easymotion) plus the LaTeX additions. "|" marks the cursor.
import { describe, expect, it } from "vitest";
import { makeCase, runEngine } from "./oracle.js";
import { makeLabels } from "../../src/vim/plugins/easymotion.js";

function run(text: string, keys: string) {
  const r = runEngine(makeCase(text, keys), true);
  return { text: r.lines.join("\n"), cursor: r.cursor, engine: r.engine };
}
const T: [string, string, string, [number, number]?][] = [
  // commentary
  ["|a\nb", "gcc", "% a\nb", [0, 0]],
  ["|a\nb", "gcj", "% a\n% b"],
  ["  |a\n    b\nc", "gcj", "  % a\n  %   b\nc"],
  ["% |a\n% b", "gcj", "a\nb"],
  ["%|a", "gcc", "a"],
  ["|a\n\nb", "gcip", "% a\n\nb"],
  ["|a\n\nb", "gc2j", "% a\n\n% b"],
  ["|a\nb\nc", "Vjgc", "% a\n% b\nc"],
  ["|a\nb\nc", "gccj.", "% a\n% b\nc"],
  ["% a\n% |b\nc", "gcu", "a\nb\nc"],
  ["|a\nb", "gcgc", "% a\nb"],
  // surround: ys
  ["|hello world", "ysiw)", "(hello) world"],
  ["|hello world", "ysiw(", "( hello ) world"],
  ["|hello world", "ysiw]", "[hello] world"],
  ["|hello world", "ysiwB", "{hello} world"],
  ["|hello world", "ysiw\"", "\"hello\" world"],
  ["|hello world", "ysaw'", "'hello' world"],
  ["|hello world", "ys$)", "(hello world)"],
  ["  |hello world  ", "yss]", "  [hello world]  "],
  ["|hello world", "ysiwtem<CR>", "<em>hello</em> world"],
  ["|hello world", "ysiwcemph<CR>", "\\emph{hello} world"],
  ["|hello world", "ysiwctextbf<CR>", "\\textbf{hello} world"],
  ["|x = 1", "ysiw$", "$x$ = 1"],
  ["|a\nb", "ysjecenter<CR>", "\\begin{center}\na\nb\n\\end{center}"],
  ["|a b", "ysiwfsqrt<CR>", "sqrt(a) b"],
  ["|one two", "ysiw)W.", "(one) (two)"],
  // surround: ds
  ["(hel|lo) world", "ds(", "hello world"],
  ["( hel|lo ) world", "ds(", "hello world"],
  ["( hel|lo ) world", "ds)", " hello  world"],
  ["[a (b|) c]", "ds]", "a (b) c"],
  ["\"hel|lo\" world", "ds\"", "hello world"],
  ["<em>hel|lo</em>", "dst", "hello"],
  ["\\emph{hel|lo} there", "dsc", "hello there"],
  ["\\textbf{a \\emph{b|} c}", "dsc", "\\textbf{a b c}"],
  ["\\textbf{a \\emph{b|} c}", "2dsc", "a \\emph{b} c"],
  ["$x|+1$ y", "ds$", "x+1 y"],
  ["\\begin{center}\n|a\n\\end{center}", "dse", "a"],
  ["x \\begin{em}|a\\end{em} y", "dse", "x a y"],
  ["f((a|))", "2ds(", "f(a)"],
  // surround: cs
  ["(hel|lo)", "cs)]", "[hello]"],
  ["(hel|lo)", "cs)[", "[ hello ]"],
  ["\"hel|lo\"", "cs\"'", "'hello'"],
  ["'hel|lo'", "cs'<lt>b>", "<b>hello</b>"],
  ["<b>hel|lo</b>", "cst\"", "\"hello\""],
  ["\\emph{hel|lo}", "cscctextbf<CR>", "\\textbf{hello}"],
  ["\\begin{itemize}\n  \\item |a\n\\end{itemize}", "cseeenumerate<CR>", "\\begin{enumerate}\n  \\item a\n\\end{enumerate}"],
  ["\\emph{hel|lo}", "csc)", "(hello)"],
  // surround: visual S
  ["|hello world", "veS)", "(hello) world"],
  ["|hello world", "veScemph<CR>", "\\emph{hello} world"],
  ["|a\nb", "VjSeproof<CR>", "\\begin{proof}\na\nb\n\\end{proof}"],
  ["|ab\ncd", "<C-v>jS\"", "\"a\"b\n\"c\"d"],
  // sneak
  ["|the cat sat on the mat", "sat", "the cat sat on the mat", [0, 5]],
  ["|the cat sat on the mat", "sat;", "the cat sat on the mat", [0, 9]],
  ["|the cat sat on the mat", "sat;;,", "the cat sat on the mat", [0, 9]],
  ["the cat sat on the |mat", "Sat", "the cat sat on the mat", [0, 9]],
  ["|the cat sat\non the mat", "2sat", "the cat sat\non the mat", [0, 9]],
  ["|the cat sat\non the mat", "sma", "the cat sat\non the mat", [1, 7]],
  ["|the cat sat", "dzsa", "sat"],
  ["|the cat sat", "vsatd", "t sat"],
  ["|a.b.c", "s.<CR>", "a.b.c", [0, 1]],
  ["|a,b,c", "f,;", "a,b,c", [0, 3]],
  ["|abcab", "sab", "abcab", [0, 3]],
  ["|xab ab", "sab;", "xab ab", [0, 4]],
  ["|one two", "x", "ne two"],
  // LaTeX text objects
  ["\\begin{itemize}\n  \\item |a\n\\end{itemize}\nafter", "die", "\\begin{itemize}\n\\end{itemize}\nafter"],
  ["\\begin{itemize}\n  \\item |a\n\\end{itemize}\nafter", "dae", "after"],
  ["x \\begin{em}a|b\\end{em} y", "die", "x \\begin{em}\\end{em} y"],
  ["x \\begin{em}a|b\\end{em} y", "dae", "x  y"],
  ["\\begin{a}\n\\begin{b}\n|x\n\\end{b}\n\\end{a}", "d2ae", ""],
  ["\\begin{figure}[ht]\n|x\n\\end{figure}", "die", "\\begin{figure}[ht]\n\\end{figure}"],
  ["see \\textbf{bo|ld} here", "dic", "see \\textbf{} here"],
  ["see \\textbf{bo|ld} here", "dac", "see  here"],
  ["see \\tex|tbf{bold} here", "cicX<Esc>", "see \\textbf{X} here"],
  ["see \\section[s]{lo|ng} x", "dac", "see  x"],
  ["a $x^|2 + 1$ b", "di$", "a $$ b"],
  ["a $x^|2 + 1$ b", "da$", "a  b"],
  ["a \\(x|+y\\) b", "di$", "a \\(\\) b"],
  ["a $1$ b $x|y$", "ci$z<Esc>", "a $1$ b $z$"],
  ["% \\begin{x}\n\\begin{y}\n|z\n\\end{y}", "dae", "% \\begin{x}"],
];

describe("plugins", () => {
  for (const [text, keys, want, cur] of T) {
    it(`${text.replace(/\n/g, "⏎")} :: ${keys}`, () => {
      const r = run(text, keys);
      expect(r.text).toBe(want);
      if (cur) expect(r.cursor).toEqual(cur);
    });
  }
});

describe("easymotion", () => {
  it("labels nearest targets with single keys first", () => {
    expect(makeLabels(3)).toEqual(["a", "s", "d"]);
    const many = makeLabels(40);
    expect(new Set(many).size).toBe(40);
    expect(many.filter((l) => l.length === 1).length).toBeGreaterThan(20);
    // no single label is a prefix of a two-key label
    const singles = many.filter((l) => l.length === 1);
    expect(many.filter((l) => l.length === 2).some((l) => singles.includes(l[0]))).toBe(false);
  });

  it("jumps to a word by label", () => {
    // targets from "a": b(dist 2)=a, c(4)=s, d(6)=d
    expect(run("|a b c d", "\\\\wd").cursor).toEqual([0, 6]);
    expect(run("|a b c d", "\\\\ws").cursor).toEqual([0, 4]);
  });

  it("shows and clears labels", () => {
    const r = runEngine(makeCase("|a b c", "\\\\w"), true);
    expect(r.engine.labels.map((l) => l.label)).toEqual(["a", "s"]);
    r.engine.feed("<Esc>");
    expect(r.engine.labels.length).toBe(0);
    expect(r.engine.cursor).toEqual({ line: 0, ch: 0 });
  });

  it("works after an operator", () => {
    expect(run("|a b c d", "d\\\\ws").text).toBe("c d");
  });

  it("finds characters with f", () => {
    expect(run("|xaxbxc", "\\\\fxs").cursor).toEqual([0, 4]);
    expect(run("|one\ntwo\nthree", "\\\\js").cursor).toEqual([2, 0]);
  });

  it("uses the leader from :let mapleader before plugins install", () => {
    expect(run("|a b c d", "\\\\wa").cursor).toEqual([0, 2]);
  });
});
