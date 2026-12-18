import { describe, expect, it } from "vitest";
import { canMirror, chatSelection, markOf, rangeText, stillMirrored } from "../src/renderer/mirror.js";
import type { SourceSelection } from "../src/renderer/pdf.js";
import { VimEngine } from "../src/vim/engine.js";
import { MemoryHost } from "../src/vim/memhost.js";
import { installPlugins } from "../src/vim/plugins/index.js";

const SRC = "\\section{A}\nThe bridge is balanced\nwhen the detector reads zero.";
const sel = (o: Partial<SourceSelection> = {}): SourceSelection => ({
  file: "main.tex",
  from: { line: 2, col: 4 },
  to: { line: 3, col: 7 },
  mode: "visual",
  approximate: false,
  note: "",
  pdfText: "bridge is balanced when the",
  ...o,
});

function engine() {
  const e = new VimEngine(new MemoryHost(SRC), { leader: " " });
  installPlugins(e);
  return e;
}

describe("a PDF selection in the editor", () => {
  it("is shown only in normal or visual mode with nothing half typed", () => {
    const e = engine();
    expect(canMirror(e)).toBe(true);
    e.feed("i");
    expect(canMirror(e)).toBe(false);
    e.feed("<Esc>d");
    expect(canMirror(e)).toBe(false);
    e.feed("<Esc>:");
    expect(canMirror(e)).toBe(false);
    e.feed("<Esc>v");
    expect(canMirror(e)).toBe(true);
  });

  it("stays the PDF's until the editor moves it", () => {
    const e = engine();
    e.selectVisual({ line: 1, ch: 4 }, { line: 2, ch: 7 });
    const m = markOf("main.tex", e, sel());
    expect(stillMirrored(m, "main.tex", e)).toBe(true);
    expect(stillMirrored(m, "other.tex", e)).toBe(false);
    e.feed("l");
    expect(stillMirrored(m, "main.tex", e)).toBe(false);
    e.feed("<Esc>");
    expect(stillMirrored(m, "main.tex", e)).toBe(false);
    expect(stillMirrored(null, "main.tex", e)).toBe(false);
  });

  it("gives the chat the source of the range, and the PDF text only when approximate", () => {
    expect(rangeText(SRC, sel())).toBe("bridge is balanced\nwhen the");
    expect(rangeText(SRC, sel({ mode: "visual-line" }))).toBe("The bridge is balanced\nwhen the detector reads zero.");
    expect(chatSelection(sel(), SRC, false)).toEqual({ file: "main.tex", from: 2, to: 3, text: "bridge is balanced\nwhen the", unsaved: false, approximate: undefined, pdfText: undefined });
    expect(chatSelection(sel({ approximate: true }), SRC, true)).toMatchObject({ approximate: true, pdfText: "bridge is balanced when the", unsaved: true });
    expect(chatSelection(sel(), null, false).text).toBe("");
  });
});
