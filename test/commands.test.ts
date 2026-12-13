import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COMMANDS, keyTable } from "../src/shared/commands";

describe("command table", () => {
  it("has unique ids, ex names, ␣ keys per pane and ⌘ keys", () => {
    const seen = (xs: string[]) => xs.filter((x, i) => xs.indexOf(x) !== i);
    expect(seen(COMMANDS.map((c) => c.id))).toEqual([]);
    expect(seen(COMMANDS.flatMap((c) => c.ex ?? []))).toEqual([]);
    expect(seen(COMMANDS.flatMap((c) => (c.accel ? [c.accel] : [])))).toEqual([]);
    for (const pane of ["source", "pdf", "agent", "empty"])
      expect(seen(COMMANDS.filter((c) => c.leader && (!c.panes || c.panes.includes(pane as never))).map((c) => c.leader!))).toEqual([]);
  });

  it("gives app ex names a capital (vim's own are lowercase) unless they are vim spellings", () => {
    const vim = new Set(["w", "write", "up", "update", "wa", "wall", "x", "wq", "make", "pull", "e", "edit", "cn", "cnext", "cp", "cprevious", "copen", "q", "quit", "clo", "close", "bd", "bdelete", "tabn", "tabnext", "tabp", "tabprevious", "tabN", "hardcopy", "ha"]);
    for (const n of COMMANDS.flatMap((c) => c.ex ?? [])) if (!vim.has(n)) expect(n[0], n).toMatch(/[A-Z]/);
  });

  it("matches docs/usage.md (run npm run keys)", () => {
    const readme = readFileSync(new URL("../docs/usage.md", import.meta.url), "utf8");
    expect(readme).toContain(`<!-- keys:start -->\n${keyTable()}\n<!-- keys:end -->`);
  });
});

describe("renderer", () => {
  it("handles every command in the table", () => {
    const src = readFileSync(new URL("../src/renderer/app.ts", import.meta.url), "utf8");
    const run = src.slice(src.indexOf("const RUN:"), src.indexOf("/** Runs a command from the table"));
    for (const c of COMMANDS) expect(run, c.id).toMatch(new RegExp(`(^|\\s)"?${c.id}"?: `, "m"));
  });
});
