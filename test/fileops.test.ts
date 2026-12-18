import { describe, expect, it } from "vitest";
import { cleanPath, describe as describeOps, folderOf, moveArgs, renameKeys, renameTarget, splitArgs, undoOps } from "../src/renderer/fileops";
import type { FileOpsResult } from "../src/shared/types";

const result = (r: Partial<FileOpsResult>): FileOpsResult => ({ commit: "c1", committed: true, renamed: [], deleted: [], created: [], main: "main.tex", refs: [], ...r });

describe("file operations", () => {
  it("reads ex arguments, quotes included", () => {
    expect(splitArgs(`a.tex "my notes.tex"`)).toEqual(["a.tex", "my notes.tex"]);
    expect(cleanPath("./figs//a.png")).toBe("figs/a.png");
    expect(cleanPath("/sec\\x.tex")).toBe("sec/x.tex");
    expect(moveArgs("b.tex", "sec/a.tex")).toEqual({ from: "sec/a.tex", to: "b.tex" });
    expect(moveArgs("sec/a.tex sec/b.tex", null)).toEqual({ from: "sec/a.tex", to: "sec/b.tex" });
    expect(moveArgs("b.tex", null)).toMatch(/No file open/);
    expect(moveArgs("", "a.tex")).toMatch(/Usage/);
  });

  it("keeps a bare new name in the same folder", () => {
    expect(renameTarget("sec/a.tex", "b.tex")).toBe("sec/b.tex");
    expect(renameTarget("sec/a.tex", "other/b.tex")).toBe("other/b.tex");
    expect(renameTarget("figs/", "figures")).toBe("figures/");
    expect(renameTarget("a/figs/", "pics")).toBe("a/pics/");
    expect(folderOf("sec/a.tex")).toBe("sec/");
    expect(folderOf("sec/")).toBe("sec/");
    expect(folderOf("main.tex")).toBe("");
    expect(folderOf(null)).toBe("");
  });

  it("undoes renames, deletes and new files", () => {
    const r = result({ renamed: [["a.tex", "b.tex"], ["b.tex", "c.tex"]], deleted: ["x.tex"], created: ["n.tex"] });
    expect(undoOps(r)).toEqual([
      { op: "delete", path: "n.tex" },
      { op: "move", from: "c.tex", to: "b.tex" },
      { op: "move", from: "b.tex", to: "a.tex" },
      { op: "restore", path: "x.tex", rev: "c1~1" },
    ]);
  });

  it("says what happened", () => {
    expect(describeOps(result({ renamed: [["a.tex", "b.tex"]], refs: [{ file: "main.tex", count: 2 }] }))).toBe("Renamed a.tex to b.tex; updated 2 references in main.tex");
    expect(describeOps(result({ deleted: ["a", "b", "c"] }))).toBe("Deleted a, b and 1 more");
    expect(describeOps(result({ committed: false }))).toBe("Nothing changed");
  });

  it("renames map keys in place", () => {
    const m = new Map([["a", 1], ["b", 2], ["c", 3]]);
    expect([...renameKeys(m, [["b", "z"]])]).toEqual([["a", 1], ["z", 2], ["c", 3]]);
  });
});
