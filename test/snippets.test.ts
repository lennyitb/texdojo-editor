import { describe, expect, it } from "vitest";
import { newSnippet, parseSnippets, snippetAtLine, snippetBody } from "../src/shared/snippets.js";

const SRC = "% setup\n\\newcommand\\x{1}\n\n\\snippet{Euler}\n\\[ e^{i\\pi} \\]\n\n\\snippet[3in]{A {nested} title}\nfoo\n\\snippets{not one}\n  \\snippet{}\nbar\n";

describe("snippets", () => {
  it("finds snippet lines like the server", () => {
    expect(parseSnippets(SRC)).toEqual([
      { line: 4, end: 6, title: "Euler" },
      { line: 7, end: 9, title: "A {nested} title" },
      { line: 10, end: 11, title: "" },
    ]);
  });
  it("finds the snippet at a line and its body", () => {
    const s = parseSnippets(SRC);
    expect(snippetAtLine(s, 2)).toBeNull();
    expect(snippetAtLine(s, 5)?.title).toBe("Euler");
    expect(snippetBody(SRC, s[0])).toBe("\\[ e^{i\\pi} \\]");
  });
  it("puts a new snippet after the current one", () => {
    const r = newSnippet(SRC, 5, "New");
    const lines = SRC.split("\n");
    lines.splice(r.at, 0, ...r.insert.split("\n").slice(0, -1));
    const out = lines.join("\n");
    expect(out).toContain("\\[ e^{i\\pi} \\]\n\n\\snippet{New}\n\n\n\\snippet[3in]");
    expect(out.split("\n")[r.body]).toBe("");
    expect(out.split("\n")[r.body - 1]).toBe("\\snippet{New}");
  });
});
