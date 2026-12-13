import { describe, expect, it } from "vitest";
import { boardName, deleteSnippet, duplicateSnippet, findSnippet, freeTitle, isBoardPath, keepOnly } from "../src/shared/boards.js";
import { parseSnippets } from "../src/shared/snippets.js";

const board = [
  "% texdojo-board: file=main.tex label=fig:sweep env=figure line=11 hash=f77a1522",
  "% Variants of fig:sweep.",
  "\\usepackage{xcolor}",
  "",
  "\\snippet{Original}",
  "\\begin{tikzpicture}",
  "  \\draw (0,0) -- (1,1);",
  "\\end{tikzpicture}",
  "",
  "\\snippet{Red}",
  "\\begin{tikzpicture}",
  "  \\draw[red] (0,0) -- (1,1);",
  "\\end{tikzpicture}",
  "",
].join("\n");

describe("boards", () => {
  it("knows board paths", () => {
    expect(isBoardPath(".snippets/sweep.tex")).toBe(true);
    expect(isBoardPath(".snippets/a/b.tex")).toBe(false);
    expect(isBoardPath("main.tex")).toBe(false);
    expect(boardName(".snippets/sweep.tex")).toBe("sweep");
  });

  it("picks free titles", () => {
    expect(freeTitle(["Red"], "Blue")).toBe("Blue");
    expect(freeTitle(["Red", "red 2"], "Red")).toBe("Red 3");
  });

  it("duplicates a variant after itself", () => {
    const s = parseSnippets(board)[0];
    const r = duplicateSnippet(board, s, "Original copy");
    const spans = parseSnippets(r.text);
    expect(spans.map((x) => x.title)).toEqual(["Original", "Original copy", "Red"]);
    expect(r.line).toBe(spans[1].line);
    expect(r.text.split("\n")[r.line]).toBe("\\begin{tikzpicture}");
  });

  it("deletes and keeps only", () => {
    const [o, red] = parseSnippets(board);
    expect(parseSnippets(deleteSnippet(board, o)).map((x) => x.title)).toEqual(["Red"]);
    const k = keepOnly(board, red);
    expect(parseSnippets(k).map((x) => x.title)).toEqual(["Red"]);
    expect(k.startsWith("% texdojo-board:")).toBe(true);
    expect(k).toContain("\\usepackage{xcolor}");
    expect(k).not.toContain("Original");
  });

  it("finds variants by title or number", () => {
    expect(findSnippet(board, "red")?.title).toBe("Red");
    expect(findSnippet(board, "1")?.title).toBe("Original");
    expect(findSnippet(board, "nope")).toBeNull();
  });
});
