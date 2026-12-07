import { describe, expect, it } from "vitest";
import { VimEngine } from "../src/vim/engine.js";
import { MemoryHost as MemHost } from "../src/vim/memhost.js";
import { installMacKeys } from "../src/vim/mac.js";
import { keyFromEvent } from "../src/vim/keys.js";

const setup = (text: string, line = 0, ch = 0) => {
  const host = new MemHost(text);
  const e = new VimEngine(host);
  installMacKeys(e);
  e.cursor = { line, ch };
  return { e, host, text: () => host.lines.join("\n") };
};

describe("mac navigation keys", () => {
  it("names ⌥ and ⌘ with arrows and delete", () => {
    const k = (o: Partial<KeyboardEvent>) => keyFromEvent({ key: "", ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...o } as KeyboardEvent);
    expect(k({ key: "ArrowLeft", altKey: true })).toBe("<M-Left>");
    expect(k({ key: "ArrowRight", metaKey: true, shiftKey: true })).toBe("<S-D-Right>");
    expect(k({ key: "Backspace", altKey: true })).toBe("<M-BS>");
    expect(k({ key: "Backspace", metaKey: true })).toBe("<D-BS>");
    expect(k({ key: "s", metaKey: true })).toBe(null);
  });
  it("moves by word and line in insert mode", () => {
    const { e } = setup("hello, big world\nnext line");
    e.feed("A");
    e.feed("<M-Left>");
    expect(e.cursor).toEqual({ line: 0, ch: 11 });
    e.feed("<M-Left><M-Left>");
    expect(e.cursor).toEqual({ line: 0, ch: 0 });
    e.feed("<M-Right>");
    expect(e.cursor).toEqual({ line: 0, ch: 5 });
    e.feed("<D-Right>");
    expect(e.cursor).toEqual({ line: 0, ch: 16 });
    e.feed("<D-Down>");
    expect(e.cursor).toEqual({ line: 1, ch: 9 });
    e.feed("<D-Up>");
    expect(e.cursor).toEqual({ line: 0, ch: 0 });
  });
  it("deletes by word and to the line start in insert mode, undoable", () => {
    const { e, text } = setup("hello, big world");
    e.feed("A<M-BS>");
    expect(text()).toBe("hello, big ");
    e.feed("<D-BS><Esc>");
    expect(text()).toBe("");
    e.feed("u");
    expect(text()).toBe("hello, big world");
  });
  it("maps onto vim motions in normal and visual mode", () => {
    const { e, text } = setup("one two three", 0, 8);
    e.feed("<M-Left>");
    expect(e.cursor.ch).toBe(4);
    e.feed("<M-BS>");
    expect(text()).toBe("two three");
    e.feed("<S-D-Right>");
    expect(e.mode).toBe("visual");
    e.feed("d");
    expect(text()).toBe("");
  });
  it("selects from insert mode with shift", () => {
    const { e } = setup("alpha beta gamma");
    e.feed("A<S-M-Left>");
    expect(e.mode).toBe("visual");
    const r = e.visualRange();
    expect([r.from.ch, r.to.ch]).toEqual([11, 16]); // "gamma"
  });
  it("selects rightward from the insert cursor", () => {
    const { e } = setup("alpha beta gamma");
    e.feed("7|i<S-M-Right>");
    const r = e.visualRange();
    expect([r.from.ch, r.to.ch]).toEqual([6, 10]); // "beta"
  });
});
