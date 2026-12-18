import { describe, expect, it } from "vitest";
import { VimEngine } from "../../src/vim/engine";
import { MemoryHost } from "../../src/vim/memhost";
import type { Pos } from "../../src/vim/types";

/** A host that wraps every line at 10 columns, like a narrow editor. */
class WrapHost extends MemoryHost {
  moveDisplayLine(p: Pos, dir: 1 | -1): Pos | null {
    const row = Math.floor(p.ch / 10);
    const rows = Math.max(1, Math.ceil(this.getLine(p.line).length / 10));
    if (dir > 0 && row + 1 < rows) return { line: p.line, ch: p.ch + 10 };
    if (dir < 0 && row > 0) return { line: p.line, ch: p.ch - 10 };
    const l = p.line + dir;
    if (l < 0 || l >= this.lineCount()) return null;
    const len = this.getLine(l).length;
    const lastRow = Math.max(0, Math.ceil(len / 10) - 1);
    return { line: l, ch: Math.min(len, (dir > 0 ? 0 : lastRow * 10) + (p.ch % 10)) };
  }
}

const TEXT = ["a".repeat(25), "short", "b".repeat(25)].join("\n");

function engine(displayJk: boolean) {
  const host = new WrapHost(TEXT);
  const e = new VimEngine(host, { leader: " " });
  e.displayJk = displayJk;
  return { e, host };
}

describe("displayJk: j/k by screen lines, gj/gk by file lines", () => {
  it("off: j moves a file line, gj a screen line", () => {
    const { e } = engine(false);
    e.feed("j");
    expect(e.cursor.line).toBe(1);
    e.feed("gg0gj");
    expect(e.cursor).toEqual({ line: 0, ch: 10 });
  });

  it("on: j and k move by screen lines", () => {
    const { e } = engine(true);
    e.feed("j");
    expect(e.cursor).toEqual({ line: 0, ch: 10 });
    e.feed("jj");
    expect(e.cursor.line).toBe(1);
    e.feed("k");
    expect(e.cursor).toEqual({ line: 0, ch: 20 });
  });

  it("on: gj and gk move by file lines", () => {
    const { e } = engine(true);
    e.feed("gj");
    expect(e.cursor.line).toBe(1);
    e.feed("gk");
    expect(e.cursor.line).toBe(0);
  });

  it("on: a count or an operator keeps j on file lines", () => {
    const { e, host } = engine(true);
    e.feed("2j");
    expect(e.cursor.line).toBe(2);
    e.feed("ggdj");
    expect(host.text).toBe("b".repeat(25));
  });

  it("on: the arrow keys move by screen lines, in normal and insert mode", () => {
    const { e } = engine(true);
    e.feed("<Down>");
    expect(e.cursor).toEqual({ line: 0, ch: 10 });
    e.feed("<Up>");
    expect(e.cursor).toEqual({ line: 0, ch: 0 });
    e.feed("i<Down><Down>");
    expect(e.cursor).toEqual({ line: 0, ch: 20 });
    e.feed("<Up><Esc>");
    expect(e.cursor.line).toBe(0);
  });

  it("off: the arrow keys move by file lines", () => {
    const { e } = engine(false);
    e.feed("<Down>");
    expect(e.cursor.line).toBe(1);
    e.feed("i<Down>");
    expect(e.cursor.line).toBe(2);
  });
});
