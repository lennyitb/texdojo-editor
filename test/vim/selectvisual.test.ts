import { describe, expect, it } from "vitest";
import { VimEngine } from "../../src/vim/engine";
import { MemoryHost } from "../../src/vim/memhost";

// A selection made in the PDF arrives as anchor + cursor (both inclusive) and a visual mode.
describe("selectVisual (a selection from the PDF)", () => {
  const text = "The bridge is balanced\nwhen the detector reads zero.\nNext.";

  it("selects charwise across lines; y yanks exactly that, gv brings it back", () => {
    const host = new MemoryHost(text);
    const e = new VimEngine(host, { leader: " " });
    e.selectVisual({ line: 0, ch: 4 }, { line: 1, ch: 7 });
    expect(e.mode).toBe("visual");
    e.feed("y");
    expect(e.registers.get('"')?.text).toBe("bridge is balanced\nwhen the");
    expect(e.mode).toBe("normal");
    e.feed("gv");
    expect(e.mode).toBe("visual");
    expect(e.anchor).toEqual({ line: 0, ch: 4 });
    expect(e.cursor).toEqual({ line: 1, ch: 7 });
  });

  it("selects whole lines in visual-line mode, and ends an earlier visual selection first", () => {
    const host = new MemoryHost(text);
    const e = new VimEngine(host, { leader: " " });
    e.feed("vl");
    e.selectVisual({ line: 1, ch: 0 }, { line: 2, ch: 0 }, "visual-line");
    expect(e.mode).toBe("visual-line");
    e.feed("d");
    expect(host.getLine(0)).toBe("The bridge is balanced");
    expect(host.lineCount()).toBe(1);
  });
});
