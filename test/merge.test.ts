import { describe, expect, it } from "vitest";
import { diffLines, firstConflict, mapLine, merge3, MARK_OURS, MARK_SEP, MARK_THEIRS } from "../src/shared/merge.js";

const L = (...xs: string[]) => xs.join("\n");

function apply(a: string[], b: string[]) {
  // rebuilding b from a and the hunks proves the hunks are right
  const out: string[] = [];
  let pos = 0;
  for (const h of diffLines(a, b)) {
    out.push(...a.slice(pos, h.a0), ...b.slice(h.b0, h.b1));
    pos = h.a1;
  }
  out.push(...a.slice(pos));
  return out;
}

describe("diffLines", () => {
  it("finds nothing in equal texts", () => {
    expect(diffLines(["a", "b"], ["a", "b"])).toEqual([]);
  });
  it("keeps hunks small", () => {
    const a = ["a", "b", "c", "d", "e"];
    const b = ["a", "B", "c", "d", "e", "f"];
    expect(diffLines(a, b)).toEqual([
      { a0: 1, a1: 2, b0: 1, b1: 2 },
      { a0: 5, a1: 5, b0: 5, b1: 6 },
    ]);
  });
  it("rebuilds the new text", () => {
    const rnd = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed / 2 ** 31);
    const r = rnd(7);
    for (let n = 0; n < 200; n++) {
      const a = Array.from({ length: Math.floor(r() * 12) }, () => "xyz"[Math.floor(r() * 3)]);
      const b = Array.from({ length: Math.floor(r() * 12) }, () => "xyz"[Math.floor(r() * 3)]);
      expect(apply(a, b)).toEqual(b);
    }
  });
});

describe("merge3", () => {
  const base = L("\\section{A}", "one", "two", "three", "four", "five", "");
  it("takes theirs when we changed nothing, ours when they changed nothing", () => {
    expect(merge3(base, base, "x").text).toBe("x");
    expect(merge3(base, "y", base).text).toBe("y");
  });
  it("merges edits to different lines", () => {
    const ours = L("\\section{A}", "ONE", "two", "three", "four", "five", "");
    const theirs = L("\\section{A}", "one", "two", "three", "four", "FIVE", "six", "");
    expect(merge3(base, ours, theirs)).toEqual({ text: L("\\section{A}", "ONE", "two", "three", "four", "FIVE", "six", ""), conflicts: 0 });
  });
  it("merges the same edit made on both sides", () => {
    const both = L("\\section{A}", "one", "TWO", "three", "four", "five", "");
    expect(merge3(base, both, both).conflicts).toBe(0);
  });
  it("keeps both versions of a clash between markers", () => {
    const ours = L("\\section{A}", "one", "two (mine)", "three", "four", "five", "");
    const theirs = L("\\section{A}", "one", "two (Claude)", "three", "four", "FIVE", "");
    const m = merge3(base, ours, theirs);
    expect(m.conflicts).toBe(1);
    expect(m.text).toBe(L("\\section{A}", "one", MARK_OURS, "two (mine)", MARK_SEP, "two (Claude)", MARK_THEIRS, "three", "four", "FIVE", ""));
    expect(firstConflict(m.text)).toBe(2);
  });
  it("handles inserts at the start and end and deletes", () => {
    const ours = L("% top", "\\section{A}", "one", "two", "three", "four", "five", "");
    const theirs = L("\\section{A}", "one", "three", "four", "five", "", "% end");
    expect(merge3(base, ours, theirs)).toEqual({ text: L("% top", "\\section{A}", "one", "three", "four", "five", "", "% end"), conflicts: 0 });
  });
});

describe("mapLine", () => {
  it("follows the cursor's line through edits above, below and on it", () => {
    const a = ["a", "b", "c", "d", "e"];
    const b = ["new", "a", "b", "C", "d"];
    const hs = diffLines(a, b);
    expect(mapLine(hs, 0)).toBe(1); // a moved down by the insert
    expect(mapLine(hs, 1)).toBe(2);
    expect(mapLine(hs, 2)).toBe(3); // c replaced by C: stays on it
    expect(mapLine(hs, 3)).toBe(4);
    expect(mapLine(hs, 4)).toBe(5); // e deleted: the line after it (the editor clips past the end)
  });
});

describe("picking a side of a conflict", () => {
  const text = L("a", MARK_OURS, "mine", MARK_SEP, "theirs 1", "theirs 2", MARK_THEIRS, "b", MARK_OURS, "x", MARK_SEP, "y", MARK_THEIRS, "c");
  it("finds the block under the cursor, or the next one", async () => {
    const { conflictAt } = await import("../src/shared/merge.js");
    expect(conflictAt(text, 2)).toMatchObject({ start: 1, end: 6, ours: ["mine"], theirs: ["theirs 1", "theirs 2"] });
    expect(conflictAt(text, 0)?.start).toBe(1);
    expect(conflictAt(text, 7)?.start).toBe(8);
    expect(conflictAt(text, 13)).toBeNull();
  });
  it("keeps yours, theirs or both", async () => {
    const { conflictAt, pickSide } = await import("../src/shared/merge.js");
    const b = conflictAt(text, 3)!;
    expect(pickSide(text, b, "ours").split("\n").slice(0, 3)).toEqual(["a", "mine", "b"]);
    expect(pickSide(text, b, "theirs").split("\n").slice(0, 4)).toEqual(["a", "theirs 1", "theirs 2", "b"]);
    expect(pickSide(text, b, "both").split("\n").slice(0, 5)).toEqual(["a", "mine", "theirs 1", "theirs 2", "b"]);
  });
});
