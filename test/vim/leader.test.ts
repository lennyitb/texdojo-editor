// ␣ (leader) actions defined for normal and visual mode, as the app defines its ␣ keys.
import { describe, expect, it } from "vitest";
import { VimEngine } from "../../src/vim/engine.js";
import { MemoryHost } from "../../src/vim/memhost.js";
import { installPlugins } from "../../src/vim/plugins/index.js";
import { selectionQuote } from "../../src/renderer/chat.js";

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

describe("selectionQuote", () => {
  it("names the file and lines and fences the text", () => {
    expect(selectionQuote("main.tex", 3, 5, "a\nb\n")).toBe("main.tex, lines 3–5:\n```latex\na\nb\n```\n");
    expect(selectionQuote("notes.txt", 2, 2, "x")).toBe("notes.txt, line 2:\n```\nx\n```\n");
  });
  it("uses a longer fence when the text has backticks", () => {
    expect(selectionQuote("a.md", 1, 1, "```x```")).toBe("a.md, line 1:\n````\n```x```\n````\n");
  });
});
