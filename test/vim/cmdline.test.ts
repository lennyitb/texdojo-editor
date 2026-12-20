import { describe, expect, it } from "vitest";
import { VimEngine } from "../../src/vim/engine";
import { MemoryHost } from "../../src/vim/memhost";
import { byEx } from "../../src/shared/commands";

function engine() {
  const e = new VimEngine(new MemoryHost("one\ntwo"), { leader: " " });
  e.completer = (t) => ["Theme", "Tabs", "tabnew"].filter((n) => n.startsWith(t) && n !== t);
  return e;
}

describe(": command line", () => {
  it("Tab and S-Tab cycle completions, ending on what was typed", () => {
    const e = engine();
    e.feed(":T");
    e.handleKey("<Tab>");
    expect(e.cmdline!.text).toBe("Theme");
    e.handleKey("<Tab>");
    expect(e.cmdline!.text).toBe("Tabs");
    e.handleKey("<Tab>");
    expect(e.cmdline!.text).toBe("T");
    e.handleKey("<S-Tab>");
    expect(e.cmdline!.text).toBe("Tabs");
    e.feed("x");
    expect(e.cmdline!.text).toBe("Tabsx");
    expect(e.cmdline!.comp).toBeUndefined();
  });

  it("↑ and ↓ only walk history entries starting with what was typed", () => {
    const e = engine();
    e.cmdHistory.push("set ic", "Theme dark", "set noic", "Theme light");
    e.feed(":se");
    e.handleKey("<Up>");
    expect(e.cmdline!.text).toBe("set noic");
    e.handleKey("<Up>");
    expect(e.cmdline!.text).toBe("set ic");
    e.handleKey("<Up>");
    expect(e.cmdline!.text).toBe("set ic");
    e.handleKey("<Down>");
    e.handleKey("<Down>");
    expect(e.cmdline!.text).toBe("se");
  });
});

describe("easymotion label letters", () => {
  it("uses the engine's letters and drops targets beyond what they can label", async () => {
    const { makeLabels } = await import("../../src/vim/plugins/easymotion");
    expect(makeLabels(3, "aoeu")).toEqual(["a", "o", "e"]);
    expect(makeLabels(40, "hjkl").length).toBe(16);
    const e = new VimEngine(new MemoryHost(Array.from({ length: 30 }, (_, i) => `w${i}`).join(" ")), { leader: " " });
    const { installPlugins } = await import("../../src/vim/plugins/index");
    installPlugins(e);
    e.labelKeys = "hjkl";
    e.feed("  w");
    e.feed("hj"); // 29 targets but 16 labels, all two-letter: hh, hj, …
    expect(e.cursor).toEqual({ line: 0, ch: 6 }); // the second-nearest word
  });
});

describe(":spell and other app commands that look like :s with flags", () => {
  it("goes to the app, not to :substitute (no E35)", () => {
    const host = new MemoryHost("one\ntwo");
    const e = new VimEngine(host, { leader: " " });
    e.isAppEx = (n) => byEx(n) !== undefined;
    e.feed(":spell<CR>");
    expect(host.exCalls.map((c) => c.cmd)).toEqual(["spell"]);
    expect(host.messages.join(" ")).not.toContain("E35");
  });

  it("still reads :sg as :s with the g flag", () => {
    const host = new MemoryHost("a a\nb");
    const e = new VimEngine(host, { leader: " " });
    e.isAppEx = (n) => byEx(n) !== undefined;
    e.feed(":s/a/x/<CR>");
    e.feed(":sg<CR>");
    expect(host.text.split("\n")[0]).toBe("x x");
  });

  it("finds a table command by its lower-case ex name", () => {
    expect(byEx("spell")?.id).toBe("spell");
    expect(byEx("Spell")?.id).toBe("spell");
  });
});
