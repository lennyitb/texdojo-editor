import { describe, expect, it } from "vitest";
import { wordAt } from "../src/renderer/editor";

const cls = (c: string) => (c === " " ? 0 : /\w/.test(c) ? 2 : 1);

describe("wordAt: the word a double-click drag grows by", () => {
  it("finds the run of one class around a column", () => {
    expect(wordAt("see \\textbf{bold} here", 6, cls)).toEqual({ from: 5, to: 10 });
    expect(wordAt("see \\textbf{bold} here", 4, cls)).toEqual({ from: 4, to: 4 });
    expect(wordAt("a  b", 2, cls)).toEqual({ from: 1, to: 2 });
  });
  it("clamps past the end of the line", () => {
    expect(wordAt("word", 9, cls)).toEqual({ from: 0, to: 3 });
    expect(wordAt("", 3, cls)).toEqual({ from: 0, to: 0 });
  });
});
