// Differential test cases: each runs in neovim (scripts/nvim-oracle.lua) and in our engine,
// and the text, cursor, mode and unnamed register must agree.
// "|" in the text marks the cursor (it is removed). Every case starts with
// `set sw=2 et ts=8 noic noscs tw=0`, plus its own setup.

export type Case = [text: string, keys: string, setup?: string];

const prose = "The |quick brown fox jumps over the lazy dog.";
const two = "|first line here\nsecond line there";
const code = "\\begin{itemize}\n  \\item |one (two [three] four) five\n  \\item \"quoted text\" here\n\\end{itemize}";
const para = "alpha beta\ngamma |delta\n\nepsilon zeta\neta theta\n\niota";

export const CASES: Case[] = [
  // ---- motions
  [prose, "w"], [prose, "3w"], [prose, "b"], [prose, "2b"], [prose, "e"], [prose, "3e"], [prose, "ge"], [prose, "$"], [prose, "0"], [prose, "^"],
  [prose, "W"], [prose, "B"], [prose, "E"], [prose, "gE"], [prose, "fo"], [prose, "2fo"], [prose, "Fe"], [prose, "to"], [prose, "To"], [prose, "fo;"],
  [prose, "fo;,"], [prose, "to;"], [prose, "to;;"], [prose, "Te,"], [prose, "10l"], [prose, "100l"], [prose, "4h"], [prose, "|"], [prose, "12|"], [prose, "g_"],
  ["foo.bar(baz) |qux", "b"], ["foo.bar(baz) |qux", "3b"], ["foo.bar(baz) |qux", "B"], ["|foo.bar(baz) qux", "w"], ["|foo.bar(baz) qux", "4w"], ["|foo.bar(baz) qux", "e"], ["|foo.bar(baz) qux", "3e"],
  ["word |  \n\nnext", "w"], ["word |  \n\nnext", "2w"], ["|end\n  next line", "w"], ["|a\n\n\nb", "w"], ["a\n\n|\nb", "w"], ["a\n\n|\nb", "b"], ["one tw|o\nthree", "e"], ["one\n|two", "ge"], ["one\n\n|two", "ge"],
  [two, "j"], [two, "2j"], ["short\nmuch longer li|ne\nmid", "k"], ["short\nmuch longer li|ne\nmid", "kj"], ["short\nmuch longer li|ne\nmid", "kjj"], ["a|bc\nd", "$jk"], [two, "G"], ["a\nb\n|c\nd", "gg"], ["a\nb\nc\n|d", "2G"], ["  a\n  b\n|c", "-"],
  ["|a\n  b\nc", "+"], ["|a\n  b\nc", "<CR>"], ["  |a b", "_"], ["x (a [b] {c}) |y", "F(%"], ["x (a [b] {c}) y", "0%"], ["|f(a, g(b), c)", "%"], ["f(a, g(b), c|)", "%"], ["if (x) {\n  y;\n|}", "%"],
  [para, "}"], [para, "2}"], [para, "{"], [para, "}}"], [para, "G{"], ["One. Two |three. Four.", ")"], ["One. Two three. |Four.", "("],
  // ---- operators with motions
  [prose, "dw"], [prose, "d2w"], [prose, "2dw"], [prose, "de"], [prose, "db"], [prose, "d$"], [prose, "d0"], [prose, "d^"], [prose, "dfo"], [prose, "dto"],
  [prose, "dFq"], [prose, "dTq"], [prose, "cwXX<Esc>"], [prose, "c2wXX<Esc>"], [prose, "ceYY<Esc>"], [prose, "cbZ<Esc>"], [prose, "yw"], [prose, "y$"], [prose, "yiw"], [prose, "ye"],
  ["one tw|o\nthree four", "dw"], ["one tw|o  \nthree four", "dw"], ["one |two\n  three", "d2w"], ["|one\ntwo", "dw"], ["a b |c\nd e", "cwX<Esc>"], ["a |  b", "cwX<Esc>"], ["a | b", "dw"], ["a| b c", "cwX<Esc>"],
  [two, "dj"], [two, "dk"], ["a\n|b\nc", "dk"], ["a\nb\n|c", "dj"], ["a\n|b\nc\nd", "d2j"], [two, "dG"], ["a\nb\n|c\nd", "dgg"], ["|a\n\nb c\nd\n\ne", "d}"], ["a\n\n|b c\nd", "d}"], ["x\n\n|b c\nd", "d{"],
  ["|abc def", "dl"], ["abc de|f", "dl"], ["abc de|f", "dh"], ["abc |def", "d3l"], ["|a b c", "d/c<CR>"], ["|a b c\nd c", "d/c<CR>"], ["one |two three two", "d*"], ["(a |b c)", "d%"], ["(a b c|)", "d%"],
  // ---- doubled operators
  [two, "dd"], ["a\n|b\nc", "dd"], ["a\nb\n|c", "dd"], ["|only", "dd"], ["a\n|b\nc\nd", "2dd"], ["a\n|b\nc", "5dd"], [two, "yy"], [two, "Y"], ["a\n|b\nc", "yyp"], ["a\n|b\nc", "yyP"],
  ["  in|dented\nx", "cchey<Esc>"], ["  in|dented\nx", "S<Esc>"], ["|a\nb\nc", "2cc<Esc>"], ["  |a\n  b", ">>"], ["  |a\n  b", "<lt><lt>"], ["  |a\n  b", "3>>"], ["|a\nb\nc", ">j"], ["  |a\n    b\nc", "<lt>2j"],
  ["|Hello World", "g~~"], ["|Hello World", "guu"], ["|Hello World", "gUU"], ["|Hello World", "gUiw"], ["|Hello World", "g~w"], ["Hello |World", "gue"], ["|abc", "g??"],
  // ---- simple edits
  [prose, "x"], [prose, "3x"], [prose, "X"], [prose, "3X"], ["|abc", "10x"], [prose, "D"], [prose, "C!<Esc>"], [prose, "s!<Esc>"], [prose, "3s!<Esc>"], [prose, "S!<Esc>"],
  [prose, "rX"], [prose, "3rX"], ["a|bc", "r<CR>"], ["|abc", "5rX"], [prose, "~"], [prose, "4~"], ["a|\nb", "J"], ["|a\n  b", "J"], ["|a \nb", "J"], ["|a\n)b", "J"],
  ["|a\nb\nc\nd", "3J"], ["|a\n\nb", "J"], ["|a\n  b", "gJ"], ["|x = 5", "<C-a>"], ["|x = 5", "3<C-x>"], ["|x = -5", "10<C-a>"], ["|0x0f", "<C-a>"], ["|a9b", "<C-a>"],
  // ---- put
  ["|abc", "ylp"], ["|abc", "ylP"], ["|abc", "yl3p"], ["a|bc", "yiwP"], ["abc |def", "dwP"], ["a\n|b", "yyjp"], ["|a\nb", "yy2p"], ["a\n|b\nc", "ddp"], ["a\n|b\nc", "ddP"], ["|one two", "dwwP"],
  ["|abc", "ylgp"], ["|a\nb", "yygp"], ["|a b", "\"ayiwW\"ap"], ["|a b", "\"ayiw\"Ayiw\"ap"], ["|a\nb", "\"ayyj\"ap"],
  // ---- text objects
  [code, "diw"], [code, "daw"], [code, "di("], [code, "da("], [code, "dib"], [code, "ci(X<Esc>"], [code, "di["], [code, "da["], [code, "yi("], [code, "jdi\""],
  [code, "jda\""], [code, "jci\"X<Esc>"], ["x = \"a\" + \"|b\"", "di\""], ["x = |\"a\" + \"b\"", "di\""], ["say 'hi' |now", "di'"], ["f(a, (b|), c)", "2di("], ["f(\n  a,\n  |b\n)", "di("], ["f(\n  a,\n  |b\n)", "da("],
  ["{\n  |x\n}", "diB"], ["{\n  |x\n}", "ci{y<Esc>"], ["a <b|> c", "di<lt>"], ["<a>|text</a>", "dit"], ["<a>|text</a>", "dat"], ["one tw|o three", "diW"], ["one tw|o three", "daW"], ["one tw|o three", "d2aw"], ["one tw|o three four", "d3iw"], ["one |  two", "daw"],
  ["end tw|o", "daw"], ["a.b|.c d", "diw"], ["a.b|.c d", "diW"], [para, "dap"], [para, "dip"], [para, "yap"], ["a\n\n|b\nc\n\nd", "d2ap"], ["a\n|b", "dap"],
  // ---- insert mode
  [prose, "ihey <Esc>"], [prose, "ahey<Esc>"], [prose, "A!<Esc>"], [prose, "I> <Esc>"], ["  |x", "I> <Esc>"], ["  |x", "gI> <Esc>"], [two, "onew<Esc>"], [two, "Onew<Esc>"], ["  |a", "ob<Esc>"], ["  |a", "o<Esc>"],
  ["  |a", "o<CR>b<Esc>"], [prose, "3ia<Esc>"], [two, "3onew<Esc>"], [prose, "ia<CR>b<Esc>"], [prose, "ia<BS>b<Esc>"], ["ab|c", "i<BS><BS><Esc>"], ["a\n|b", "i<BS><Esc>"], [prose, "aone two<C-w><Esc>"], [prose, "ione two<C-w><C-w><Esc>"], [prose, "aabc<C-u><Esc>"],
  ["|x", "ia<Tab>b<Esc>"], [prose, "Rabc<Esc>"], [prose, "Rabc<BS><BS><Esc>"], ["a|b", "R123<Esc>"], ["|x", "ia<C-t><Esc>"], ["    |x", "i<C-d><Esc>"], ["|ab", "ix<C-o>$y<Esc>"], ["|abc", "yiwA <C-r>\"<Esc>"], ["  |abc", "A<CR><Esc>"], ["|abc", "ea<Left>X<Esc>"],
  // ---- dot repeat
  [prose, "dw."], [prose, "dw2."], [prose, "2dw."], [prose, "x.."], ["a\nb\nc\n|d\ne", "dd."], ["a\nb\nc\nd\ne", "2dd."], [prose, "ciwX<Esc>w."], [prose, "ihey<Esc>."], [prose, "Aend<Esc>j."], [two, "A;<Esc>j."],
  [prose, "rXl."], [prose, "~."], [prose, "3x2."], [two, ">>j."], [prose, "cwnew<Esc>ww."], ["a b c d", "dwx."], [two, "onew<Esc>."], [prose, "2ia<Esc>."], [prose, "2ia<Esc>3."], ["x1 x2 x3", "<C-a>w."],
  // ---- undo/redo
  [prose, "dwu"], [prose, "dwdwu"], [prose, "dwdwuu"], [prose, "dwu<C-r>"], [prose, "ciwX<Esc>u"], [two, "ddu"], [two, "jddu"], [prose, "ihey<Esc>u"], [prose, "xxxuu"], [prose, "3xu"],
  ["a\nb\n|c", "ddu"], [two, "onew<Esc>u"], [prose, "dwu."],
  // ---- visual
  [prose, "vd"], [prose, "vwd"], [prose, "vey"], [prose, "vwwc!<Esc>"], [prose, "veU"], [prose, "vEu"], [prose, "v3l~"], [prose, "vtyrX"], [prose, "vbd"], [prose, "vwoed"],
  [prose, "viwd"], [prose, "vawd"], [prose, "vawawd"], [code, "vi(d"], [code, "va(y"], [two, "Vd"], [two, "Vjd"], [two, "Vy"], [two, "Vjy"], ["a\n|b\nc", "Vkd"],
  ["a\n|b\nc", "V>"], ["a\n|b\nc", "Vj>"], ["a\n|b\nc", "VjJ"], ["a\n|b\nc", "vjJ"], [prose, "veyP"], [prose, "yiwwviwp"], [prose, "yiwwviwP"], ["|a\nb\nc", "yyjVp"], ["|a b", "yiwjVp"], ["|ab\ncd\nef", "<C-v>jjd"],
  ["|abc\ndef\nghi", "<C-v>jlx"], ["|abc\ndef\nghi", "<C-v>jjIX<Esc>"], ["|abc\ndef\nghi", "l<C-v>jjAX<Esc>"], ["|abc\nde\nghij", "<C-v>jj$AX<Esc>"], ["|abc\ndef\nghi", "<C-v>jjcZ<Esc>"], ["|abc\ndef", "<C-v>jlrX"], ["|abc\ndef", "<C-v>jly"], ["|abc\ndef", "<C-v>jlyGp"], ["|abc\ndef", "<C-v>jU"], ["|abc\ndef\nghi", "<C-v>j$d"],
  ["|a b c", "vegvd"], ["|a b c", "ve<Esc>gvd"], [prose, "vwo<Esc>"], ["|aa\nbb\ncc", "VjD"], ["|abc def", "vlX"], ["|abc\ndef", "vjC!<Esc>"], ["|abc\ndef", "vjS!<Esc>"], ["|abc\ndef", "vjY"], ["|a\nb\nc\nd\ne", "Vjdj."], [prose, "vlld."],
  // ---- search
  ["|foo bar foo baz", "/foo<CR>"], ["|foo bar foo baz", "/ba<CR>n"], ["foo bar foo |baz", "?foo<CR>"], ["foo bar foo |baz", "?foo<CR>n"], ["|foo bar foo baz", "/foo<CR>N"], ["|a\nfoo\nb\nfoo", "/foo<CR>n"], ["|a\nfoo\nb\nfoo", "2/foo<CR>"], ["|word words word", "*"], ["word words |word", "#"], ["|word words word", "g*"],
  ["|a.b axb", "/a.b<CR>n"], ["|ab abab", "/\\(ab\\)\\+<CR>"], ["|foo Foo", "/\\cFOO<CR>"], ["|one two", "/two/e<CR>"], ["|aa bb cc", "/bb<CR>/<CR>"], ["|x foo y", "/\\<foo\\><CR>"], ["|abc abd", "/ab[d]<CR>"], ["|x\ny\nz", "/z/-1<CR>"], ["|a b c", "/c<CR>gg/<CR>"], ["|bar foo", "/\\vf(o)+<CR>"],
  // ---- ex
  ["|a\nb\na", ":s/a/X/<CR>"], ["|aa aa", ":s/a/X/g<CR>"], ["|a\nb\na", ":%s/a/X/<CR>"], ["|a\nb\na", ":%s/a/X/g<CR>"], ["|one two", ":s/\\(\\w\\+\\) \\(\\w\\+\\)/\\2 \\1/<CR>"], ["|abc", ":s/b/[&]/<CR>"], ["|abc", ":s/b/\\U&x/<CR>"], ["|a,b,c", ":s/,/\\r/g<CR>"], ["|a\nb\nc\nd", ":2,3d<CR>"], ["|a\nb\nc\nd", ":2,3s/$/!/<CR>"],
  ["|a\nb\nc", ":2<CR>"], ["|a\nb\nc", ":$<CR>"], ["|a\nb\nc\nd", ":g/[bd]/d<CR>"], ["|a\nb\nc\nd", ":v/[bd]/d<CR>"], ["|a1\nb\na2", ":g/a/s/a/X/<CR>"], ["|x\ny", ":g/./normal Ahi<CR>"], ["|a\nb\nc", ":2m0<CR>"], ["|a\nb\nc", ":1m$<CR>"], ["|a\nb\nc", ":1t.<CR>"], ["|a\nb\nc", ":1,2j<CR>"],
  ["|c\na\nb", ":%sort<CR>"], ["|10\n9\n100", ":%sort n<CR>"], ["|b\na\nb", ":%sort u<CR>"], ["|a\nb\nc", ":2,3><CR>"], ["|a\nb\nc", "jma:1<CR>:'a d<CR>"], ["|a\nb\nc", "Vj:s/$/;/<CR>"], ["|a b", ":s/a/X/<CR>:s/b/Y/<CR>u"], ["|a a a", ":s/a/X/<CR>&"], ["|a\na", ":s/a/X/<CR>j:&&<CR>"], ["|a\nb", ":%norm A.<CR>"],
  ["|a\nb", ":2y<CR>P"], ["|a\nb\nc", ":2,3y<CR>Gp"], ["|abc", ":s/b//<CR>"], ["|a b", ":s/ /\\t/<CR>"], ["|aaa", ":s/a*/-/<CR>"],
  // ---- marks and jumps
  ["|a\nb\nc", "majjd'a"], ["|abc\ndef", "lmajd`a"], ["|a\nb\nc", "jmaggy'aP"], ["|a\nb\nc\nd", "G''"], ["|a\nb\nc\nd", "G``x"], ["|a\nb\nc", "Gkmaggd`a"],
  // ---- registers and macros
  ["|a b c", "qadwq@a"], ["|a b c d", "qadwq2@a"], ["|1\n2\n3", "qaA.<Esc>jq@a@@"], ["|a b", "\"_dwP"], ["|a b c", "dw\"0P"], ["|a b c", "yiwwdw\"0P"], ["|a\nb\nc", "dddd\"1p"], ["|a\nb\nc", "dddd\"2p"], ["|a\nb\nc", "dd\"1p\"2p"], ["|ab cd", "dw\"-P"],
  ["|a b", "\"qyiw@q"], ["|one", "yiw:s/one/<C-r>\"<C-r>\"/<CR>"], ["|ab", "qqxq:normal @q<CR>"],
  // ---- counts on insert-like and misc
  ["|abc", "5~"], ["|a", "3p"], ["|a\nb", "yyjp."], ["|x", "2ox<Esc>"], ["|abcdef", "3|D"], ["a\n|b\nc", "2Y"], ["a b |c d", "d2b"], ["|aXbXc", "dtXdfX"], ["a |b", "i<C-o>x<Esc>"],
];
