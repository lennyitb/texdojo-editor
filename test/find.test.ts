import { describe, expect, it } from "vitest";
import { FindSession, type Searchable } from "../src/renderer/search.js";
import { VimEngine } from "../src/vim/engine.js";
import { MemoryHost } from "../src/vim/memhost.js";

// The search under both apps' find panels: the Electron form and the native Mac one.
const setup = (text: string) => {
  const host = new MemoryHost(text);
  const vim = new VimEngine(host);
  const ed: Searchable = { vim, render: () => {}, focus: () => {} };
  const said: string[] = [];
  const s = new FindSession((t) => said.push(t));
  return { s, ed, vim, said, text: () => host.lines.join("\n") };
};

describe("find session", () => {
  it("searches as you type from where it began, and Esc puts the cursor back", () => {
    const { s, ed, vim } = setup("alpha beta\ngamma beta\nbeta");
    vim.cursor = { line: 0, ch: 7 };
    s.begin(ed, true);
    expect(s.setQuery("beta")).toEqual({ count: "2 of 3", bad: false });
    expect(vim.cursor).toEqual({ line: 1, ch: 6 });
    expect(s.setQuery("zeta")).toEqual({ count: "No results", bad: true });
    s.end(false);
    expect(vim.cursor).toEqual({ line: 0, ch: 7 });
    expect(vim.lastSearch).toBe(null);
  });

  it("commits like /pat<CR>, so n carries on", () => {
    const { s, ed, vim } = setup("one two one two");
    s.begin(ed, true);
    s.setQuery("two");
    s.end(true);
    expect(vim.cursor).toEqual({ line: 0, ch: 4 });
    expect(vim.searchHistory.at(-1)).toBe("\\ctwo");
    vim.feed("n");
    expect(vim.cursor).toEqual({ line: 0, ch: 12 });
  });

  it("steps both ways and wraps", () => {
    const { s, ed } = setup("x a x a x");
    s.begin(ed, false);
    expect(s.setQuery("x").count).toBe("3 of 3");
    expect(s.step(true).count).toBe("1 of 3");
    expect(s.step(false).count).toBe("3 of 3");
  });

  it("follows the case and regex options", () => {
    const { s, ed } = setup("Foo foo f.o");
    s.begin(ed, true);
    expect(s.setQuery("foo").count).toMatch(/of 2$/);
    expect(s.setOptions({ matchCase: true }).count).toBe("1 of 1");
    expect(s.setQuery("f.o").count).toMatch(/of 2$/);
    expect(s.setOptions({ useRegex: false }).count).toBe("1 of 1");
  });

  it("replaces one at a time and all at once, as one undo", () => {
    const { s, ed, vim, said, text } = setup("cat cat\ncat");
    s.begin(ed, true);
    s.setQuery("cat");
    s.step(false);
    expect(vim.cursor).toEqual({ line: 0, ch: 0 });
    expect(s.replaceOne("dog").count).toBe("1 of 2");
    expect(text()).toBe("dog cat\ncat");
    expect(s.replaceAll("\\u&")).toEqual({ count: "No results", bad: false });
    expect(text()).toBe("dog Cat\nCat");
    expect(said.at(-1)).toMatch(/^Replaced 2 matches on 2 lines/);
    s.end(false);
    vim.feed("u");
    expect(text()).toBe("dog cat\ncat");
  });

  it("walks the search history", () => {
    const { s, ed, vim } = setup("a b c");
    vim.searchHistory.push("\\ca", "\\cb");
    s.begin(ed, true);
    expect(s.history(true)).toBe("b");
    expect(s.history(true)).toBe("a");
    expect(s.history(false)).toBe("b");
    expect(s.history(false)).toBe("");
  });
});
