import { describe, expect, it } from "vitest";
import { leaderEntries, shortLabel } from "../src/renderer/leader.js";
import { COMMANDS } from "../src/shared/commands.js";

describe("leader overlay", () => {
  it("lists the editor's ␣ keys by group, with the jump keys last", () => {
    const e = leaderEntries("", "source");
    const keys = e.map((x) => x.key);
    expect(keys).toContain("e");
    expect(keys).toContain("b");
    expect(keys).toContain("m");
    expect(e[e.length - 1]).toMatchObject({ key: "␣", group: "Jump" });
    expect(e[0].group).toBe("Panes");
  });
  it("only lists what works in the pane", () => {
    const pdf = leaderEntries("", "pdf").map((x) => x.key);
    expect(pdf).toContain("[");
    expect(pdf).not.toContain("m");
    expect(pdf).not.toContain("␣");
    expect(leaderEntries("", "source").map((x) => x.key)).not.toContain("[");
  });
  it("shows selection commands in visual mode", () => {
    const keys = leaderEntries("", "source", true).map((x) => x.key);
    expect(keys).toEqual(expect.arrayContaining(["m", "c", "n", "S"]));
    expect(keys).not.toContain("b");
  });
  it("narrows ␣␣ to the jump keys", () => {
    expect(leaderEntries(" ", "source").map((x) => x.key)).toContain("␣w");
    expect(leaderEntries(" g", "source").map((x) => x.key)).toEqual(["e", "E"]);
    expect(leaderEntries(" ", "pdf")).toEqual([]);
  });
  it("keeps labels short", () => {
    for (const c of COMMANDS.filter((x) => x.leader)) expect(shortLabel(c).length, c.id).toBeLessThanOrEqual(40);
  });
});
