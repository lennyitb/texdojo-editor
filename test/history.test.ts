import { describe, expect, it } from "vitest";
import { boardsIn, foldHistory } from "../src/shared/history.js";
import type { Version } from "../src/shared/types.js";

const v = (commit: string, boards = false, message = "edit", tags: string[] = []): Version => ({ commit, parents: [], author: "Lenny", agent: null, session: null, message, time: "", tags, build: null, boards_only: boards });

describe("history folding", () => {
  it("folds runs of board-only commits", () => {
    const rows = foldHistory([v("a"), v("b", true, "New snippet board sweep"), v("c", true, "Save board sweep"), v("d"), v("e", true)]);
    expect(rows.map((r) => r.kind)).toEqual(["commit", "boards", "commit", "commit"]);
    const f = rows[1];
    expect(f.kind === "boards" && f.list.map((x) => x.commit)).toEqual(["b", "c"]);
    expect(f.kind === "boards" && boardsIn(f.list)).toEqual(["sweep"]);
  });
  it("never folds a tagged commit", () => {
    const rows = foldHistory([v("a", true), v("b", true, "x", ["v1"]), v("c", true)]);
    expect(rows.map((r) => r.kind)).toEqual(["commit", "commit", "commit"]);
  });
});
