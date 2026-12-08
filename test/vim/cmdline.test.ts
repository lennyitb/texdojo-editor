import { describe, expect, it } from "vitest";
import { VimEngine } from "../../src/vim/engine";
import { MemoryHost } from "../../src/vim/memhost";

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
