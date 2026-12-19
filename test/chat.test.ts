import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyEvent, firstLine, toolSummary, type Chat } from "../src/renderer/chat.js";
import { FolderServer, scan, skipped, volumeName } from "../src/main/volumes.js";

const chat = (): Chat => ({ session: "s1", runs: [], items: [], seq: new Map(), turnsSeen: new Map(), busy: false, model: "", effort: "", accept: "auto", resolving: null, touched: new Set() });

describe("applyEvent", () => {
  it("folds a turn: text, a tool call with its result, the commit, build and merge", () => {
    const c = chat();
    const ev = (seq: number, type: string, rest: Record<string, unknown> = {}) => applyEvent(c, "r1", { seq, type, ...rest });
    ev(1, "user", { text: "Fix it" });
    expect(c.busy).toBe(true);
    ev(2, "sdk", { message: { type: "assistant", message: { content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "On it." }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "sed -i s/a/b/ /work/main.tex\nmore" } }] } } });
    ev(3, "sdk", { message: { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "ok" }], is_error: false }] } } });
    ev(4, "turn_end", { interrupted: false });
    ev(5, "commit", { commit: "abc", branch: "session/s1" });
    ev(6, "build", { status: "started", commit: "abc" });
    expect(ev(7, "merge", { status: "merged", main: "abc", turns: [1] })).toBe("merged");
    ev(8, "build", { status: "ok", commit: "abc" });
    expect(ev(9, "done", { status: "done" })).toBe("done");
    expect(c.items.map((i) => i.kind)).toEqual(["user", "text", "tool", "turn"]);
    const tool = c.items[2] as Extract<Chat["items"][number], { kind: "tool" }>;
    expect(tool.summary).toBe("sed -i s/a/b/ /work/main.tex");
    expect(tool.result).toBe("ok");
    expect(c.items[3]).toMatchObject({ turn: 1, commit: "abc", status: "merged", build: "ok" });
    expect(c.busy).toBe(false);
  });

  it("marks conflicts and reverts on the right turn", () => {
    const c = chat();
    applyEvent(c, "r1", { seq: 1, type: "commit", commit: "a" });
    applyEvent(c, "r1", { seq: 2, type: "merge", status: "merged", turns: [1] });
    applyEvent(c, "r1", { seq: 3, type: "commit", commit: "b" });
    applyEvent(c, "r1", { seq: 4, type: "merge", status: "conflict", paths: ["main.tex"] });
    expect(applyEvent(c, "r1", { seq: 5, type: "revert", turn: 1, main: "m" })).toBe("reverted");
    expect(c.items).toMatchObject([{ turn: 1, status: "reverted" }, { turn: 2, status: "conflict", paths: ["main.tex"] }]);
  });
});

describe("toolSummary", () => {
  it("names what a call touches", () => {
    expect(toolSummary("Edit", { file_path: "/work/sections/intro.tex" })).toBe("sections/intro.tex");
    expect(toolSummary("Grep", { pattern: "\\\\label", path: "/work" })).toBe("\\\\label in /work");
    expect(toolSummary("WebSearch", { query: "siunitx" })).toBe("siunitx");
    expect(firstLine("\n  Tighten the abstract\nand more")).toBe("Tighten the abstract");
  });
});

describe("volumes", () => {
  it("names folders safely and skips hidden files", () => {
    expect(volumeName("/Users/me/Lab Data (raw)", [])).toBe("Lab-Data-raw-");
    expect(volumeName("/x/.secret", [])).toBe("secret");
    expect(volumeName("/x/data", ["data"])).toBe("data-2");
    expect(skipped("a/.git/HEAD")).toBe(true);
    expect(skipped("node_modules/x.js")).toBe(true);
    expect(skipped("plots/a.csv")).toBe(false);
  });

  it("answers the server from the folder, and nothing outside it", async () => {
    const d = mkdtempSync(join(tmpdir(), "vol-"));
    const outside = mkdtempSync(join(tmpdir(), "out-"));
    writeFileSync(join(outside, "secret"), "no");
    mkdirSync(join(d, "sub"));
    writeFileSync(join(d, "a.csv"), "hello world");
    writeFileSync(join(d, "sub/b.csv"), "2");
    writeFileSync(join(d, ".DS_Store"), "x");
    symlinkSync(join(outside, "secret"), join(d, "leak"));
    symlinkSync(join(d, "a.csv"), join(d, "alias.csv"));
    const f = new FolderServer(d);
    expect(await f.answer({ op: "stat", id: 1, path: "" })).toMatchObject({ json: { kind: "dir" } });
    expect(await f.answer({ op: "stat", id: 1, path: "a.csv" })).toMatchObject({ json: { kind: "file", size: 11 } });
    const list = (await f.answer({ op: "list", id: 1, path: "" })) as { json: { entries: { name: string }[] } };
    expect(list.json.entries.map((e) => e.name)).toEqual(["a.csv", "alias.csv", "sub"]);
    expect(await f.answer({ op: "read", id: 1, path: "a.csv", offset: 6, length: 100 })).toEqual({ bytes: Buffer.from("world") });
    expect(await f.answer({ op: "read", id: 1, path: "alias.csv", offset: 0, length: 5 })).toEqual({ bytes: Buffer.from("hello") });
    for (const path of ["leak", "../" + outside, "sub/../a.csv", ".DS_Store", "nope"]) expect(await f.answer({ op: "stat", id: 1, path })).toEqual({ error: "ENOENT" });
    expect(await f.top()).toEqual(["a.csv", "alias.csv", "sub/"]);
    expect([...scan(d).keys()].sort()).toEqual(["a.csv", "alias.csv", "leak", "sub/b.csv"]);
  });
});
