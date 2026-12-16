// What both apps share around the text: autosave, comment threads, completion and specimens.
import { EditorState } from "@codemirror/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Autosave, CAP_MS, PAUSE_MS, TYPING_MS } from "../src/renderer/autosave";
import { Comments, COMMENTS_PATH } from "../src/renderer/comments";
import { completeEx } from "../src/shared/excomplete";
import { withSpecimens } from "../src/shared/specimens";

describe("autosave", () => {
  const host = { on: () => true, unsaved: () => true, typing: () => false, save: vi.fn(async () => true), settled: async () => {} };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    host.save.mockClear();
  });

  it("saves once after a pause, longer while typing", () => {
    const a = new Autosave(host);
    a.schedule();
    vi.advanceTimersByTime(PAUSE_MS - 1);
    a.schedule();
    vi.advanceTimersByTime(PAUSE_MS - 1);
    expect(host.save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(host.save).toHaveBeenCalledTimes(1);
    const b = new Autosave({ ...host, typing: () => true });
    b.schedule();
    vi.advanceTimersByTime(TYPING_MS - 1);
    expect(host.save).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(host.save).toHaveBeenCalledTimes(2);
  });

  it("does not wait for ever on someone who never pauses", () => {
    const a = new Autosave(host);
    for (let t = 0; t <= CAP_MS; t += 500) {
      a.schedule();
      vi.advanceTimersByTime(500);
    }
    expect(host.save).toHaveBeenCalled();
  });

  it("does nothing when off or with nothing to save", async () => {
    await new Autosave({ ...host, on: () => false }).flush();
    await new Autosave({ ...host, unsaved: () => false }).flush();
    expect(host.save).not.toHaveBeenCalled();
  });

  it("tries again later and later", () => {
    const a = new Autosave(host);
    a.retry();
    vi.advanceTimersByTime(2000);
    expect(host.save).toHaveBeenCalledTimes(1);
    a.retry();
    vi.advanceTimersByTime(2000);
    expect(host.save).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2000);
    expect(host.save).toHaveBeenCalledTimes(2);
  });
});

describe("comments", () => {
  it("move with the text above them", () => {
    const c = new Comments(), doc = EditorState.create({ doc: "one\ntwo\nthree\n" });
    const t = c.add("main.tex", 2, 3, "two", "Me", "hm");
    c.edited("main.tex", doc.changes({ from: 0, insert: "zero\n" }), doc.doc);
    expect([t.from, t.to]).toEqual([3, 4]);
  });

  it("go round in order, skipping resolved ones", () => {
    const c = new Comments(), has = () => true;
    const a = c.add("a.tex", 5, 5, "", "Me", "a"), b = c.add("b.tex", 1, 1, "", "Me", "b");
    expect(c.next({ file: "a.tex", line: 1 }, 1, has)).toBe(a);
    expect(c.next({ file: "a.tex", line: 5 }, 1, has)).toBe(b);
    expect(c.next({ file: "b.tex", line: 1 }, 1, has)).toBe(a);
    b.status = "resolved";
    expect(c.next({ file: "a.tex", line: 1 }, -1, has)).toBe(a);
  });

  it("no longer hold back saves once a server refused them", () => {
    const c = new Comments();
    c.add("a.tex", 1, 1, "", "Me", "a");
    expect(c.refusedBy("a.tex: invalid path")).toBe(false);
    expect(c.unsent).toBe(true);
    expect(c.refusedBy(`${COMMENTS_PATH}: invalid path`)).toBe(true);
    expect([c.unsent, c.dirty]).toEqual([false, true]); // still unsaved, as quitting says
  });
});

describe("the ex line", () => {
  it("completes commands, and files after :e", () => {
    expect(completeEx("Expo", [])).toContain("Export");
    expect(completeEx("e ch", ["main.tex", "chapters/one.tex"])).toEqual(["e chapters/one.tex"]);
  });
});

describe("specimens in texdojo.toml", () => {
  it("are added, or take the place of the list", () => {
    expect(withSpecimens("", ["a", "b"])).toMatch(/specimens = \["a", "b"\]/);
    const toml = withSpecimens('[class]\nname = "x"\nspecimens = ["a"]\n\n[deps]\ntlmgr = []\n', ["a", "b"]);
    expect(toml.match(/specimens/g)).toHaveLength(1);
    expect(toml).toContain("[deps]");
    expect(toml).toMatch(/specimens = \["a", "b"\]/);
  });
});
