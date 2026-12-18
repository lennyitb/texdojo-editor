// ␣ (leader) actions defined for normal and visual mode, as the app defines its ␣ keys.
import { describe, expect, it } from "vitest";
import { VimEngine } from "../../src/vim/engine.js";
import { MemoryHost } from "../../src/vim/memhost.js";
import { installPlugins } from "../../src/vim/plugins/index.js";
import { firstLine, splitSelection, withSelection } from "../../src/renderer/chat.js";

function engine() {
  const host = new MemoryHost("one two\nthree four\nfive six");
  const e = new VimEngine(host, { leader: " " });
  installPlugins(e);
  const seen: { mode: string; text: string; from: number; to: number }[] = [];
  e.defineAction("<leader>c", (eng) => {
    const r = eng.visualRange();
    seen.push({ mode: eng.mode, text: eng.mode.startsWith("visual") ? eng.rangeText(r).text : "", from: Math.min(eng.anchor.line, eng.cursor.line), to: Math.max(eng.anchor.line, eng.cursor.line) });
    eng.feed("<Esc>");
  }, { modes: ["n", "v"] });
  return { e, host, seen };
}

describe("leader keys in visual mode", () => {
  for (const [start, mode, text] of [
    ["vjl", "visual", "one two\nth"],
    ["Vj", "visual-line", "one two\nthree four\n"],
    ["<C-v>jl", "visual-block", "on\nth"],
  ] as const) {
    it(`${start} then ␣c runs the action with the selection, then leaves ${mode}`, () => {
      const { e, host, seen } = engine();
      e.feed(start + " c");
      expect(seen).toEqual([{ mode, text, from: 0, to: 1 }]);
      expect(e.mode).toBe("normal");
      expect(host.lines.join("\n")).toBe("one two\nthree four\nfive six"); // ␣ didn't move, c didn't change
    });
  }
  it("still runs in normal mode", () => {
    const { e, seen } = engine();
    e.feed(" c");
    expect(seen.map((s) => s.mode)).toEqual(["normal"]);
  });
});

describe("editor selection in chat messages", () => {
  const sel = { file: "chapters/intro.tex", from: 3, to: 5, text: "a\nb\nc\n" };
  it("puts the selection ahead of the message, and splits it back off for the chat", () => {
    const m = withSelection("Tighten this", sel);
    expect(m).toBe('<editor_selection file="chapters/intro.tex" lines="3-5">\na\nb\nc\n</editor_selection>\n\nTighten this');
    expect(splitSelection(m)).toEqual({ sel: { ...sel, text: "a\nb\nc", unsaved: false }, text: "Tighten this" });
    expect(firstLine(m)).toBe("Tighten this");
  });
  it("marks unsaved edits and escapes odd file names", () => {
    const m = withSelection("x", { file: 'a"b.tex', from: 1, to: 1, text: "", unsaved: true });
    expect(m.startsWith('<editor_selection file="a&#34;b.tex" lines="1-1" unsaved="true">')).toBe(true);
    expect(splitSelection(m)).toEqual({ sel: { file: 'a"b.tex', from: 1, to: 1, text: "", unsaved: true }, text: "x" });
  });
  it("marks an approximate range from the PDF and sends the PDF's text after it", () => {
    const m = withSelection("Why?", { file: "main.tex", from: 2, to: 2, text: "$x$", approximate: true, pdfText: "x squared\n" });
    expect(m).toBe('<editor_selection file="main.tex" lines="2-2" approximate="true">\n$x$\n</editor_selection>\n\n<preview_text>\nx squared\n</preview_text>\n\nWhy?');
    expect(splitSelection(m)).toEqual({ sel: { file: "main.tex", from: 2, to: 2, text: "$x$", unsaved: false, approximate: true, pdfText: "x squared" }, text: "Why?" });
    expect(firstLine(m)).toBe("Why?");
    // an exact range keeps the PDF text to itself
    expect(withSelection("x", { file: "a.tex", from: 1, to: 1, text: "y", pdfText: "y" })).not.toContain("preview_text");
  });
  it("leaves plain messages alone", () => {
    expect(withSelection("hi", null)).toBe("hi");
    expect(splitSelection("<editor_selection> hi")).toEqual({ sel: null, text: "<editor_selection> hi" });
  });
});
